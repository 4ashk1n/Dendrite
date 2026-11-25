# Progress

Current milestone: M3 implemented. M4 pending.

- M1 chat and M2 branch book, context ancestry, revisions, merge snapshots, archive and JSON Canvas remain available.
- M3 adds managed Markdown global/project memory and knowledge, a searchable editor, imports, wiki links, provenance, a knowledge graph and a native Bases example.
- User-reviewed concepts create draft-only learning branches. Mark-known/undo survive reload. Alias choices and links do not cascade status.
- Five context modes, approved-folder metadata retrieval, pins/exclusions, fingerprinted editable summaries, estimated budget/reserve, and exact client payload inspection before dispatch. Detailed instructions in [README.md](README.md).

Checks on 2026-11-25: `npm run typecheck`, `npm run lint`, `npm test` (25 passed), `npm run build`. Tests include five context modes, budget/recovery, summary invalidation, exact payload, scoped ranking, pins/rename and knowledge/undo.

Host check: Obsidian Desktop 1.12.7, isolated profile and disposable vault, Mock only. Verified memory editing, explicit model proposals, learning without automatic generation, knowledge graph links, approved vs unapproved file reads, pin rename, exact inspected dispatch, budget recovery, summary, native Bases and known/undo after reload.

Live integration gate from M1: real OAuth, account plan access, live cancellation and usage await an approved smoke test. Tokens are session-only. Offline Mock remains available.
