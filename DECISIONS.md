# Decisions (initial proposals; verify at M1)
- D01: One canonical conversation graph; book and Canvas are projections, not separate histories.
- D02: Max two mounted chat views; collapsed stack stores titles only in UI; stream independent.
- D03: Local-first, versioned JSON history plus Markdown knowledge/exports, no secret storage in vault.
- D04: Official subscription integration first, mock for tests; paid API opt-in only. Actual eligibility, supported methods and quotas pending verification.
- D05: Public Obsidian APIs preferred; own graph view + .canvas export if native integration unstable.
- D06: Knowledge is user-confirmed; no automatic background LLM calls for indexing, title, concepts or summaries.
- D07: Quota and token counts distinct; unknown stays unknown.
- D08: Working name Dendrite; desktop-first; activation stack uses least-recently-active ordering; default narrow layout one page. These are proposed implementation defaults, not fixed user requirements.
Append concise dated decisions with rationale and consequences; never rewrite history silently.

- 2026-11-25, M1: choose the documented Sign in with ChatGPT Responses adapter for plain chat. It sends the completed local context with `store: false` and uses account model discovery. Mock stays the default. No Codex agent process is needed for this mode. [OpenAI models and inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)
- 2026-11-25, M1: keep OAuth credentials in process memory. Obsidian's public SecretStorage is backed by local storage, and the OAuth guide excludes browser storage for credentials. Persist only the opaque host ID and last registration metadata outside the vault files. [Obsidian secret storage](https://docs.obsidian.md/plugins/guides/secret-storage) · [OpenAI credential security](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions#credential-security)
- 2026-11-25, M1: use the desktop filesystem adapter's vault root and a synced temporary file followed by atomic rename. This preserves the previous complete file if a write stops before replacement. Recover an in-flight message as interrupted on load.
- 2026-11-25, M2: version 2 keeps the parent tree and message snapshots in one canonical JSON file. Fork anchors cut the inherited path at an immutable message. Merge edges record provenance for snapshots inserted at a turn boundary, so findings can return to an ancestor without introducing a context traversal cycle. Back up v1 before migration.
- 2026-11-25, M2: use a separate graph ItemView over the same store. The published Obsidian types expose no Canvas editing API. Export a detached JSON Canvas 1.0 projection with titles, positions, groups and provenance edges. [JSON Canvas spec](https://jsoncanvas.org/spec/1.0/)
- 2026-11-25, M3: keep memory and knowledge authoritative in managed Markdown with stable IDs and provenance. Use Obsidian metadata to identify candidates inside approved folders, then read only bounded selected files. Conversation schema 2 gains optional project/context/summary/learning fields and keeps the previous JSON readable.
- 2026-11-25, M3: use a stateless, budgeted context plan and the same request object for inspection and dispatch. The reserve limits the assembled client input. Summaries cover a verified history prefix and need explicit approval before use.
