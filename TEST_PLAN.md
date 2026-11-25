# Test plan
Mock deterministic; no network in automated suite. Each milestone runs typecheck/lint/test/build. Use fake timers for cancellation/debounce; integration harness for stores/provider/UI lifecycle, real Obsidian manual smoke when available. Record actual outcomes.

## T1 — Foundation
Roundtrip persistence/restart, invalid schema, interrupted stream, cancel and late chunks, provider error/timeout, concurrent writes, duplicate IDs, unload process cleanup. Mock fixtures. Real provider: official auth, one short response, cancel, usage if reported; manual, authorized only. Never log credentials.
## T2 — Graph
Fork at middle parent message, exact quote, edit creates alternate path, nested 100 branches iterative, sibling/descendant exclusion, merge snapshots only, duplicate refs, cycle rejection, archive and source preservation, reopen persisted graph, .canvas valid node/edge IDs. Branch names deterministic without LLM.
## T3 — UI
A→B→C→D→A, correct stack/active order, max 2 mounted chat views (1 narrow); collapsed nodes contain no transcript DOM; repeated switch does not grow active listeners/observers; scroll/draft restored; streaming collapsed branch reopens with current text; no duplicate stream; keyboard/tooltip/reduced motion; dark/light. Graph navigation same canonical state, persisted coords.
## T4 — Context and memory
Full/minimal/isolated/manual/smart fixtures; mandatory content and output reserve; impossible budget error; pins, dedupe, summary invalidation, explicit merge, scope boundaries, note rename, prompt injection treated as data. Inspector equals assembled client payload; stateful provider caveat. Concept selection known/unknown/skip; no automatic generation on batch creation; mark known, undo, restart, aliases/duplicates, no cascade learning. No writes before approval where required.
## T5 — Usage and rewrite
Reported vs estimated/missing counters, multiple quota windows, reset/stale data, offline, timezone/date boundary, cancellation/retry, usage events idempotent; no implied account quota from local count. Rewrite preserves original, editable preview, cancel/error/retry, confirm only replaces draft, no automatic send; bounded request. Donut/sparkline accessible by focus, no generation for dashboard.
## T6 — Security and release
No secrets in exports/config/logs; no telemetry or unapproved endpoint; path traversal/symlink tests where relevant; process args not shell interpolation; untrusted Markdown/HTML; permissions, diff/approval, denied operation. Storage migration and recovery. Manual: install in disposable vault, authorize, ask, branch twice, collapse/reopen, restart, mark known, inspect context, rewrite, check quota unknown/live, unload. Document any skipped real-host checks and known bugs. Measure DOM/listener counts, not invented performance numbers.
