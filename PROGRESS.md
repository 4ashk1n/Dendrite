# Progress

Current milestone: M5 complete. Local release 0.5.0.

- M1 chat and M2 branch book, context ancestry, revisions, merge snapshots, archive and JSON Canvas remain available.
- M3 adds managed Markdown global/project memory and knowledge, a searchable editor, imports, wiki links, provenance, a knowledge graph and a native Bases example.
- User-reviewed concepts create draft-only learning branches. Mark-known/undo survive reload. Alias choices and links do not cascade status.
- Five context modes, approved-folder metadata retrieval, pins/exclusions, fingerprinted editable summaries, estimated budget/reserve, and exact client payload inspection before dispatch. Detailed instructions in [README.md](README.md).
- M4 adds the local usage log keyed by request ID, a 14-day area chart, and separate quota indicators. It keeps provider-reported counters, estimates, Mock fixtures and missing counters distinct. Cached and reasoning details are shown when available.
- Prompt rewrite works in a separate cancellable dialog. It sends only the original draft, records its own attempt, and replaces the draft only after explicit approval. Opens, errors, cancellations and approvals do not send the chat prompt.
- M5 closes open dialogs on disable and waits for outstanding vault writes before re-enabling. It also preserves Markdown fences with CRLF. Release ZIP contains the three install files, instructions and a Bases example.

Checks on 2026-11-25: `npm run typecheck`, `npm run lint`, `npm test` (35 passed), `npm run build`. The source review covered official network destinations, path boundaries, absence of credential patterns, rendering of untrusted HTML and recovery. OAuth tests use synthetic credentials and a loopback callback.

Release host check: installed the ZIP in Windows Obsidian Desktop 1.12.7 with an isolated profile and disposable vault. Mock smoke passed for v1 migration, Markdown, page switching, learning and mark-known, request inspection, native Canvas, quota focus, rewrite cancellation, disabling with an open modal and an active stream, and rapid re-enable with a delayed old write. The draft, interrupted status and knowledge survived reload. Repeated page switches measured 2 transcripts and 2 selection listeners on a wide view, 1 and 1 on a narrow view, 0 and 0 after disable. Light/dark themes, reduced motion and Escape were checked on the release build.

Earlier host checks covered knowledge undo, scoped reads, exact dispatch, native Bases, and rewrite retry/approval. The separate live ChatGPT smoke, the minimum supported Obsidian version and other desktop platforms were not tested at release. ChatGPT quota is shown as unknown with a link to the account usage settings.
