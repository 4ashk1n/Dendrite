# Progress

Current milestone: M2 implemented. M3 pending.

- Nested forks from messages and exact quotes, source navigation, revision branches for edits and regeneration, explicit merge snapshots with provenance, search and recoverable archive.
- Version 2 conversation JSON with a v1 backup before migration. The context resolver walks the parent path up to each fork and adds only selected merge snapshots. Previous replies and archived ancestry are retained.
- One book mounts at most two transcript pages or one at narrow widths. Least-recently-active pages collapse into a lightweight stack. Drafts, scroll anchors and navigation restore independently. Streams are per branch with a configurable global cap, default two.
- Graph ItemView uses the same store and persists node positions, groups and camera. Export writes a native JSON Canvas 1.0 projection. Installation and manual scenarios in [README.md](README.md).

Checks on 2026-11-25: `npm run typecheck`, `npm run lint`, `npm test` (19 passed, including 100 levels, cycle rejection, sibling isolation and v1 migration), `npm run build`. Artifacts: `manifest.json`, `main.js`, `styles.css`.

Host check: Obsidian Desktop 1.12.7, isolated profile and disposable vault, Mock only. Verified migration, quote/source, A→B→C→D→A, wide/narrow transcript counts, cleanup and continuing stream on collapse, draft/scroll, graph drag/group/navigation, native Canvas open, reload, light/dark/reduced motion, merge, archive/search/restore, edit and regenerate.

Live integration gate from M1: real OAuth, account plan access, live cancellation and usage await an approved smoke test. Tokens are session-only. Offline Mock remains available.
