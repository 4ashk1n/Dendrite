# Progress

Current milestone: M4 implemented. M5 pending.

- M1 chat and M2 branch book, context ancestry, revisions, merge snapshots, archive and JSON Canvas remain available.
- M3 adds managed Markdown global/project memory and knowledge, a searchable editor, imports, wiki links, provenance, a knowledge graph and a native Bases example.
- User-reviewed concepts create draft-only learning branches. Mark-known/undo survive reload. Alias choices and links do not cascade status.
- Five context modes, approved-folder metadata retrieval, pins/exclusions, fingerprinted editable summaries, estimated budget/reserve, and exact client payload inspection before dispatch. Detailed instructions in [README.md](README.md).
- M4 adds the local usage log keyed by request ID, a 14-day area chart, and separate quota indicators. It keeps provider-reported counters, estimates, Mock fixtures and missing counters distinct. Cached and reasoning details are shown when available.
- Prompt rewrite works in a separate cancellable dialog. It sends only the original draft, records its own attempt, and replaces the draft only after explicit approval. Opens, errors, cancellations and approvals do not send the chat prompt.

Checks on 2026-11-25: `npm run typecheck`, `npm run lint`, `npm test` (32 passed), `npm run build`. M4 tests include local day boundaries, reported vs estimated/missing usage, quota reset/staleness/unknown, idempotent auxiliary events, rewrite limits, retry and cancellation.

Host checks: Obsidian Desktop 1.12.7, isolated profiles and disposable vaults, Mock only. M3 covered knowledge/undo, scoped reads, exact dispatch, summary and native Bases. M4 covered two Mock windows, the unsupported ChatGPT quota state without connecting, chart/details focus, no generation from the dashboard or modal open, Escape/cancel with focus restoration, error/retry, explicit editable approval, and journal/draft reload.

Live integration gate from M1: real OAuth, account plan access, live cancellation and usage await an approved smoke test. The Sign in with ChatGPT adapter exposes unknown account quota and a link to account usage settings. Offline Mock remains available.
