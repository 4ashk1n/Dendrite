import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { record } from "./domain.ts";
import type { SessionStore } from "./oauth.ts";

const maxBytes = 128 * 1024;

function windowsProtect(value: Buffer, encrypt: boolean): Promise<Buffer> {
  const script = [
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName System.Security",
    "$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd())",
    "$scope=[System.Security.Cryptography.DataProtectionScope]::CurrentUser",
    "$result=[System.Security.Cryptography.ProtectedData]::" + (encrypt ? "Protect" : "Unprotect") + "($bytes,$null,$scope)",
    "[Console]::Out.Write([Convert]::ToBase64String($result))",
  ].join("\n");
  return new Promise((resolve, reject) => {
    const executable = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const child = spawn(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true, stdio: ["pipe", "pipe", "ignore"], signal: AbortSignal.timeout(10_000),
    });
    let output = "";
    child.on("error", () => reject(new Error("OS credential protection failed")));
    child.stdin.on("error", () => reject(new Error("OS credential protection unavailable")));
    child.stdout.setEncoding("ascii").on("data", (chunk: string) => {
      if (output.length + chunk.length > maxBytes * 2) {
        child.kill();
        reject(new Error("Invalid credential envelope"));
      } else output += chunk;
    });
    child.once("close", code => {
      if (code !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(output)) reject(new Error("OS credential protection failed"));
      else resolve(Buffer.from(output, "base64"));
    });
    child.stdin.end(value.toString("base64"));
  });
}

export function localSessionStore(root = join(homedir(), ".dendrite", "sessions")): SessionStore | undefined {
  if (process.platform !== "win32") return;
  const target = (key: string) => {
    if (!/^urn:uuid:[0-9a-f-]{36}$/u.test(key)) throw new Error("Invalid session key");
    return join(root, key.slice(9) + ".dpapi");
  };
  return {
    async read(key) {
      try {
        const file = target(key);
        const info = await lstat(file);
        if (!info.isFile() || info.size > maxBytes) throw new Error("Invalid credential file");
        const data = await windowsProtect(await readFile(file), false);
        return JSON.parse(data.toString("utf8")) as unknown;
      } catch (error) {
        if (record(error).code !== "ENOENT") throw error;
      }
    },
    async write(key, session) {
      const file = target(key);
      const payload = await windowsProtect(Buffer.from(JSON.stringify(session)), true);
      if (payload.length > maxBytes) throw new Error("Credential envelope too large");
      await mkdir(root, { recursive: true, mode: 0o700 });
      const temp = file + "." + randomUUID() + ".tmp";
      try {
        await writeFile(temp, payload, { flag: "wx", mode: 0o600 });
        await rename(temp, file);
      } finally {
        await unlink(temp).catch(() => undefined);
      }
    },
    async remove(key) {
      await unlink(target(key)).catch(error => {
        if (record(error).code !== "ENOENT") throw error;
      });
    },
  };
}
