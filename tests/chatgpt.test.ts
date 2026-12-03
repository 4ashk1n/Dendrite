import { strict as assert } from "node:assert";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { ChatGptProvider, resource } from "../src/chatgpt.ts";
import { ChatGptAuth } from "../src/oauth.ts";
import type { Http } from "../src/openai-http.ts";
import type { Request, StreamEvent } from "../src/provider.ts";

const signal = () => new AbortController().signal;
const request: Request = {
  requestId: "test", model: "demo", mode: "chat", messages: [{ role: "user", content: "hello" }],
};

async function collect(provider: ChatGptProvider) {
  const events: StreamEvent[] = [];
  for await (const event of provider.stream(request, signal())) events.push(event);
  return events;
}

test("uses account model catalog and official Responses streaming without tools or remote history", async () => {
  const http: Http = async (url, init) => {
    assert.equal(init.headers?.Authorization, "Bearer synthetic");
    if (url === resource + "/models") return Response.json({ models: [
      { visibility: "list", slug: "demo", display_name: "Demo" },
      { visibility: "hidden", slug: "hidden", display_name: "Hidden" },
    ] });
    assert.equal(url, resource + "/responses");
    assert.deepEqual(JSON.parse(init.body ?? ""), { model: "demo", input: request.messages, store: false, stream: true });
    const encoder = new TextEncoder();
    const bytes = encoder.encode([
      ': heartbeat\r\n\r\n',
      'data: {"type":"response.output_text.delta",\r\ndata: "delta":"Привет"}\r\n\r\n',
      'data: {"type":"response.completed","response":{"usage":{"input_tokens":4,"output_tokens":6}}}\n\n',
    ].join(""));
    return new Response(new ReadableStream({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    }));
  };
  const provider = new ChatGptProvider(async () => "synthetic", http);
  assert.deepEqual(await provider.getModels(signal()), [{ id: "demo", label: "Demo" }]);
  assert.deepEqual(await collect(provider), [
    { type: "delta", text: "Привет" },
    { type: "usage", usage: { input: 4, output: 6, source: "reported" } },
    { type: "complete" },
  ]);
});

test("premature EOF is an error, and HTTP failures expose only normalized error codes", async () => {
  const eof = new ChatGptProvider(async () => "synthetic",
    async () => new Response('data: {"type":"response.output_text.delta","delta":"partial"}\n\n'));
  assert.deepEqual(await collect(eof), [{ type: "delta", text: "partial" }, { type: "error", code: "provider" }]);
  const limited = new ChatGptProvider(async () => "synthetic", async () => new Response("secret", { status: 429 }));
  await assert.rejects(collect(limited), { message: "quota" });
});

test("OAuth binds loopback state and PKCE, validates signed identity, rotates credentials and revokes", async () => {
  const issuer = "https://auth.openai.com";
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const registration = new Map<string, unknown>();
  let query!: URL;
  let callback!: Promise<void>;
  let granted = false;
  let authorized = false;
  let refreshes = 0;
  let revoked = false;
  const testToken = (claims: object) => {
    const base64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const id = base64({ alg: "RS256", kid: "test" }) + "." + base64(claims);
    return id + "." + sign("RSA-SHA256", Buffer.from(id), privateKey).toString("base64url");
  };
  const http: Http = async (url, init) => {
    const fields = new URLSearchParams(init.body);
    if (url === issuer + "/api/accounts/oauth/token") {
      assert.equal(fields.get("resource"), resource);
      assert.equal(fields.get("client_id"), "oaiapp_test");
      if (fields.get("grant_type") === "refresh_token") {
        assert.equal(fields.get("refresh_token"), "refresh-synthetic");
        assert.equal(fields.has("scope"), false);
        refreshes++;
        return Response.json({ token_type: "Bearer", scope: "chatgpt.tokens.use.direct",
          access_token: "replacement-synthetic", refresh_token: "rotated-synthetic", expires_in: 3600 });
      }
      assert.equal(fields.get("code"), "synthetic-code");
      assert.equal(fields.get("redirect_uri"), query.searchParams.get("redirect_uri"));
      assert.equal(createHash("sha256").update(fields.get("code_verifier") ?? "").digest("base64url"),
        query.searchParams.get("code_challenge"));
      authorized = true;
      return Response.json({ token_type: "Bearer", scope: granted ? "chatgpt.tokens.use.direct" : "openid",
        access_token: "access-synthetic", refresh_token: "refresh-synthetic", expires_in: 1,
        id_token: testToken({ iss: issuer, aud: "oaiapp_test", nonce: query.searchParams.get("nonce"),
          sub: "synthetic-subject", exp: Date.now() / 1000 + 600 }) });
    }
    if (url === issuer + "/.well-known/jwks.json") {
      return Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "test" }] });
    }
    if (url === issuer + "/.well-known/openid-configuration") {
      return Response.json({ revocation_endpoint: issuer + "/revoke" });
    }
    assert.equal(url, issuer + "/revoke");
    assert.equal(fields.get("token"), "rotated-synthetic");
    revoked = true;
    return new Response(null, { status: 200 });
  };

  const registrations = {
    get: (key: string) => registration.get(key),
    set: (key: string, value: unknown) => { registration.set(key, value); },
  };
  const disk = new Map<string, unknown>();
  const sessions: import("../src/oauth.ts").SessionStore = {
    read: async key => disk.get(key),
    write: async (key, session) => { disk.set(key, structuredClone(session)); },
    remove: async key => { disk.delete(key); },
  };
  const auth = new ChatGptAuth(registrations, url => {
    query = new URL(url);
    callback = (async () => {
      const redirect = new URL(query.searchParams.get("redirect_uri") ?? "");
      assert.equal(redirect.hostname, "127.0.0.1");
      assert.equal(query.searchParams.get("client_id"), "dynamic_agent_client");
      assert.equal(query.searchParams.get("code_challenge_method"), "S256");
      redirect.searchParams.set("state", "wrong");
      const wrong = await fetch(redirect);
      assert.equal(wrong.status, 400);
      await wrong.text();
      redirect.searchParams.set("state", query.searchParams.get("state") ?? "");
      redirect.searchParams.set("code", "synthetic-code");
      redirect.searchParams.set("client_id", "oaiapp_test");
      const correct = await fetch(redirect);
      assert.equal(correct.status, 200);
      await correct.text();
    })();
  }, http, sessions);
  const restart = () => new ChatGptAuth(registrations, () => assert.fail("Unexpected browser login"), http, sessions);
  const restored = restart();
  const rotated = restart();
  try {
    await assert.rejects(auth.signIn(signal()), { message: "consent" });
    await callback;
    assert.equal(auth.account, undefined);
    assert.equal(authorized, true);
    granted = true;
    await auth.signIn(signal());
    await callback;
    assert.equal(auth.account, "oaiapp_test");
    assert.equal(auth.saved, "oaiapp_test");
    assert.doesNotMatch(JSON.stringify([...registration]), /access-synthetic|refresh-synthetic|id_token/u);
    await auth.dispose();
    assert.equal(await restored.restore(), true);
    assert.deepEqual(await Promise.all([restored.accessToken(signal()), restored.accessToken(signal())]),
      ["replacement-synthetic", "replacement-synthetic"]);
    assert.equal(refreshes, 1);
    await restored.dispose();
    assert.equal(await rotated.restore(), true);
    assert.equal(await rotated.accessToken(signal()), "replacement-synthetic");
    assert.equal(refreshes, 1);
    await rotated.signOut(signal());
    assert.equal(revoked, true);
    assert.equal(rotated.account, undefined);
    assert.equal(disk.size, 0);
  } finally {
    await Promise.all([auth.dispose(), restored.dispose(), rotated.dispose()]);
  }
});
