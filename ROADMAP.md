# Milestones
Run sequentially; each ends at a tested usable checkpoint. M1 is a gate for live auth, not for mock-based development. Do not spend unlimited retries on blocked external setup. User wants minimal manual involvement, not a guaranteed two-hour delivery.

## M1 — Foundation and provider
Read S1/S8, A1/A2/A3/A6, T1/T6. Initialize plugin, manifest/build, domain/storage, mock, chat view with streaming/cancel/persistence. Verify official subscription integration eligibility and supported methods with primary documentation; implement supported adapter (prefer direct chat if available, otherwise Codex App Server). Real auth smoke test only with user approval; mock success not evidence of real auth. Acceptance: build artifacts manifest.json/main.js/styles.css, install instructions, reload restores chat, tests for stream/error/cancel/store; document real integration status and blocker. No paid fallback by default.

## M2 — Branches and book/graph UI
Read S2/S3, U1–U3, A1/A5, T2/T3. Implement nested branches, quote anchors, edit/regenerate, explicit merge, branch isolation path resolver, stack with at most two mounted transcripts, persisted scroll/drafts/layout, graph navigation and .canvas export. Acceptance: 100 nested branches in automated test, no cycles, no sibling context, 2 mounted chat views max, correct restore/stream while collapsed, graph and chat consistent. Manual scenario A→B→C→D→A.

## M3 — Memory and context
Read S4/S5, U4, A4, T4. Global/project memory, knowledge graph, concept selection and learning branches, mark known/undo, Markdown links and provenance, scoped local retrieval, Context Inspector, context budget/modes/pins/summary. Acceptance: unknown concepts generate branches without automatic calls; known status persists; exact tested context for fork/merge/isolated; inspector matches assembled controllable request; no whole-vault read; budget enforcement and recovery. Add .base examples if supported; no external vector DB.

## M4 — Usage and prompt tools
Read S6/S7, U5, T5. Implement usage log, quota capability mapping, minimal donut + area chart + hover/focus details, prompt rewrite modal, cancellation and approval. Acceptance: mock quota windows and unknown states, actual usage vs estimate distinguished, no double counting/retry mistakes, rewrite does not send main prompt, cancel restores original, dashboard doesn't generate LLM requests.

## M5 — Release stabilization
Read TEST_PLAN.md fully; review security boundaries, migrations, concurrency, cleanup, responsive/theme/accessibility. Regression tests and build; fix proven bugs only. Provide installable release ZIP and README, versioned schema, troubleshooting, explicit known issues and provider limitations. Acceptance: all automated checks pass; manual Obsidian smoke checklist provided, actually executed checks distinguished from unexecuted checks. No claim of zero bugs. Do not add new features.
