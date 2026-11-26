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
- 2026-11-25, M4: project the local usage log by request ID from chat turn metadata and auxiliary attempt records. Preserve reported, estimated, mock and missing counters separately. Cached and reasoning tokens are subtotals. Local statistics never stand in for account quota.
- 2026-11-25, M4: read quota through a provider capability and expose unsupported account quota for the Sign in with ChatGPT adapter. Use an account-management link and two explicitly synthetic Mock windows. Rewrite uses only the original draft, a bounded client-side output and explicit replacement. [OpenAI usage guidance](https://developers.openai.com/siwc/ui-ux-guidelines) · [Preview request limits](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)
- 2026-11-25, M5: close plugin-owned dialogs at unload and wait for in-flight requests and vault writes before the next plugin instance loads the same vault. Obsidian re-evaluates the plugin module on enable, so the pending shutdown is attached to the current vault instance. [Obsidian lifecycle](https://docs.obsidian.md/plugins/guides/lifecycle-management)
- 2026-11-25, UI redesign: mount the usage and quota widget only in the active Chat or Graph leaf. The widget reuses the same plugin-level usage log and quota monitor when focus moves.

- 2026-11-26, ThoughtDAG-inspired canvas: project stable message nodes over schema 2. Store optional attachment and path mode fields to control context independently of stored messages. Use a lane index and bounded DOM overlay over one Canvas 2D surface.
- 2026-11-26, Codex/API: use official CLI authentication and ephemeral turns so the selected context stays under Dendrite's control. Apply the provider workspace sandbox in the configured Agent directory. A compatible API requires an explicitly configured endpoint. [Codex non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode)
- 2026-11-26, canvas interactions: store message coordinates separately from existing chat layout and use archive/restore for the remove action. Keep the root available to the book and hide it only on the canvas. Render sections and edge previews on the existing surface and cache the minimap dot layer until graph geometry changes.
- 2026-11-26, document context: point canvas nodes at managed Sources paths and keep attachments on the target branch. Extract bounded UTF-8 text at context assembly time and pass it through the existing untrusted reference wrapper and budget. Pair styling follows graph geometry and requires no extra DOM.
- 2026-11-26, conversation refinements: normalize legacy message positions into pairs, render canvas merges against the next turn, and fetch Codex model capabilities using local App Server metadata. DOCX extraction reads bounded document.xml only. PDF extraction uses a bounded local text helper.
- 2026-11-26, canvas readability: generate section ribbons and arrows from the same curve. Keep the expanded preview anchored outside the spatial index and open the full chat in a native side split. Generation clocks update only while a visible response is active.
- 2026-11-26, document budget: fit linked document excerpts by their serialized token estimate, reserve room for conversation history, and expose partial inclusion in the inspector.

- 2026-11-26, project memory: route explicit composer commands through the managed Markdown store so agent workspace files cannot be mistaken for project memory.

- 2026-11-26, chat attachments: reuse Sources ingestion and canonical graph document links from both chat composers. Detach removes the branch link and preserves the node for reuse.
- 2026-11-26, automatic project memory: an opt-in writable Codex turn uses an output schema for at most one proposal. Dendrite writes a bounded plain-text entry to managed memory only after the answer is persisted, with its message ID as provenance. No extra inference is needed. [Codex non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode)
- 2026-11-26, account quota: use the official Codex App Server's `account/rateLimits/read` and show percentages for valid windows of the main Codex bucket. Keep synthetic attempts in storage for tests and exclude them from the dashboard. [Codex App Server](https://learn.chatgpt.com/docs/app-server#6-rate-limits-chatgpt)

- 2026-11-26, tagged project memory: project Markdown holds the user's tag catalog. Individual knowledge entries refer to their project and originating reply. The existing Codex turn proposes a title, short explanation and existing tags. The provider and store validate against the dispatched and current catalogs. Agent working notes live separately in `Agent/MEMORY.md`.

- 2026-11-26, reliable explanation capture: default to automatic memory only for eligible selected projects, preserving explicit opt-out. A direct explanation can contribute a bounded local extract when Codex omits a structured suggestion. Manual saving uses the originating reply and does not dispatch a model request.

- 2026-11-26, branch source visibility: display persistent document links outside the message draft. Keep request-specific inclusion and budget status in the context inspector.

- 2026-11-26, generation deadline: persist a local timeout per vault. Zero disables it; positive values bound new generation requests. Provider and login deadlines are independent.

- 2026-11-27, public distribution: publish Dendrite under the MIT license. Use screenshots from a disposable vault with mock data for the public README.
