import { responsesPayload } from "../src/chatgpt.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { codexArgs, codexInput, ExternalProvider, externalConnection, externalPayload } from "../src/additional-providers.ts";
import type { Request, StreamEvent } from "../src/provider.ts";

const request: Request = { requestId: "test", model: "test-agent", mode: "chat", instructions: "system",
  messages: [{ role: "user", content: "selected context" }, { role: "user", content: "current question" }] };

test("compatible endpoints accept selected context and normalize streamed results without exposing the key", async () => {
  assert.throws(() => externalConnection("http://remote.example/v1/chat/completions", "model"));
  assert.throws(() => externalConnection("https://user:password@remote.example/v1/chat/completions", "model"));
  const config = externalConnection("http://localhost:8080/v1/chat/completions", request.model);
  const provider = new ExternalProvider(config, "test-key", async (url, init) => {
    assert.equal(url, config.endpoint);
    assert.equal(init.headers?.Authorization, "Bearer test-key");
    assert.deepEqual(JSON.parse(init.body!), externalPayload(request));
    return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n');
  });
  const result: StreamEvent[] = [];
  for await (const event of provider.stream(request, new AbortController().signal)) result.push(event);
  assert.deepEqual(result, [{ type: "delta", text: "ok" }, { type: "complete" }]);
  assert.equal(JSON.stringify(externalPayload(request)).includes("test-key"), false);
});

test("Codex input contains only selected messages and indicates allowed local writes", () => {
  assert.ok(codexInput(request).includes("selected context"));
  assert.ok(codexInput(request).includes("Agent workspace"));
  assert.ok(codexInput({ ...request, purpose: "rewrite" }).includes("read-only"));
});

test("model, effort and read-only settings are reflected in the provider requests", () => {
  const selected = { ...request, model: "gpt-6.2-sol", effort: "high", permission: "read-only" } as const;
  const args = codexArgs(selected);
  assert.equal(args[args.indexOf("--sandbox") + 1], "read-only");
  assert.equal(args[args.indexOf("--model") + 1], "gpt-6.2-sol");
  assert.ok(args.includes("model_reasoning_effort=high"));
  assert.ok(codexArgs({ ...selected, permission: "workspace-write", purpose: "rewrite" }).includes("read-only"));
  assert.deepEqual(responsesPayload(selected).reasoning, { effort: "high" });
});
