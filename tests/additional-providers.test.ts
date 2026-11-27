import { responsesPayload } from "../src/chatgpt.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { codexArgs, codexInput, codexQuota, codexStructuredReply, codexWorkspaceScope, ExternalProvider, externalConnection, externalPayload } from "../src/additional-providers.ts";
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

test("Codex maps the main account bucket to remaining percentages and holds absent windows unknown", () => {
  const primary = { usedPercent: 25, windowDurationMins: 300, resetsAt: 1_796_000_000 };
  const secondary = { usedPercent: 115, windowDurationMins: 10_080, resetsAt: 1_796_100_000 };
  const result = codexQuota({ rateLimits: { primary: {} }, rateLimitsByLimitId: { codex: { primary, secondary },
    other: { primary } } }, 1_795_900_000_000);
  assert.deepEqual(result, { state: "available", source: "reported", updatedAt: 1_795_900_000_000, windows: [
    { id: "primary", remaining: 75, total: 100, unit: "percent", durationMs: 18_000_000, resetsAt: 1_796_000_000_000 },
    { id: "secondary", remaining: 0, total: 100, unit: "percent", durationMs: 604_800_000, resetsAt: 1_796_100_000_000 },
  ] });
  assert.deepEqual(codexQuota({ rateLimits: { primary: { ...primary, resetsAt: null } } }), { state: "unsupported" });
});

test("Codex reserves structured memory for writable chat and separates it from the displayed answer", () => {
  const enabled = { ...request, autoProjectMemory: true, permission: "workspace-write" } as const;
  assert.equal(codexArgs(enabled, "schema.json").includes("--output-schema"), true);
  assert.equal(codexArgs({ ...enabled, permission: "read-only" }, "schema.json").includes("--output-schema"), false);
  assert.equal(codexArgs({ ...enabled, purpose: "summary" }, "schema.json").includes("--output-schema"), false);
  const catalog = ["Formatting", "Architecture"];
  const body = "Use two-space indentation.";
  const input = codexInput({ ...enabled, projectTags: catalog, agentMemory: true });
  assert.match(input, /lasting project decision/u);
  assert.match(input, /project_tags.*Formatting/u);
  assert.match(input, /MEMORY\.md/u);
  assert.doesNotMatch(codexInput({ ...enabled, agentMemory: true, purpose: "summary" }), /MEMORY\.md|project_tags/u);
  assert.deepEqual(codexStructuredReply(JSON.stringify({ answer: "Done",
    project_memory: { title: "Indentation", body, tags: ["formatting", "Formatting", "Invented"] } }), catalog),
    { answer: "Done", memory: { title: "Indentation", body, tags: ["Formatting"] } });
  assert.deepEqual(codexStructuredReply(JSON.stringify({ answer: "Done",
    project_memory: { title: "Private content", body: "![[Private note]]", tags: [] } })), { answer: "Done", memory: undefined });
  assert.deepEqual(codexStructuredReply(JSON.stringify({ answer: "Done", project_memory: null })),
    { answer: "Done", memory: undefined });
  assert.equal(codexStructuredReply("ordinary progress"), undefined);
});

test("Codex project writing uses the workspace sandbox and retains the Agent memory path", () => {
  const project = { ...request, permission: "project-write", agentMemory: true,
    agentMemoryPath: "Custom/Agent/MEMORY.md", autoProjectMemory: true } as const;
  assert.equal(codexWorkspaceScope(project), "project");
  assert.equal(codexArgs(project)[codexArgs(project).indexOf("--sandbox") + 1], "workspace-write");
  assert.match(codexInput(project), /Custom\/Agent\/MEMORY\.md/u);
  assert.match(codexInput(project), /current directory is the Obsidian vault/u);
  assert.ok(codexArgs(project, "schema.json").includes("--output-schema"));
  const rewrite = { ...project, purpose: "rewrite" } as const;
  assert.equal(codexWorkspaceScope(rewrite), "agent");
  assert.equal(codexArgs(rewrite)[codexArgs(rewrite).indexOf("--sandbox") + 1], "read-only");
  assert.doesNotMatch(codexInput(rewrite), /Custom\/Agent/u);
});
