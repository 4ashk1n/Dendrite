# Progress

Current milestone: M5 complete. The local 0.5.0 release predates the completed Dendrite UI redesign below.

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

## Dendrite UI redesign

- Chat opens in the central workspace, with branch tabs, Markdown, an anchored composer and native action menus. Graph and Memory have separate views. The context inspector groups modes, request parts, budget, payload and advanced controls. Chat and Graph share one active usage widget.
- Verified on Windows Obsidian Desktop 1.12.7 with Mock in an isolated vault. Checked four nested branches, scroll restoration and repeated switches. Wide and narrow layouts kept 2 and 1 transcript DOMs and selection listeners respectively. Disabling the plugin left zero. Also checked Markdown, send/stop, prompt rewrite, context payload, graph actions, memory creation and filters, and unavailable quota.
- Checks on 2026-11-25: typecheck, lint, all 35 tests, build. Local screenshots are in dist/ui-preview/. Current providers do not expose selectable reasoning effort. The redesign smoke used no live LLM requests.

## ThoughtDAG-inspired canvas and agents

- Studied the local archive's conversation cards, structural wires and reference blocks. Dendrite now renders separate chat, prompt and answer nodes. At low zoom, the viewport-sized Canvas 2D replaces DOM cards with primitives.
- Context links now support anchored full paths, snapshots and reversible detachment. A fixture reduced the inspector's estimated input from 265 to 202 tokens by disconnecting one path. A separate test indexed more than 6,000 nodes.
- Codex reuses the existing official CLI sign-in and uses its Agent subfolder for writes. The compatible API option accepts streaming Chat Completions. Obsidian in the provided plugins-test vault detected the saved Codex sign-in and kept it after reload. No live model request or live agent write was performed.
- Checks on 2026-11-26: typecheck, lint, 39 tests, build. An isolated Obsidian fixture verified graph details, context merge and detach, low-zoom DOM cleanup and opening the selected message. Local screenshots are in dist/dag-preview/.

## Canvas interaction pass

- The canvas now has a single node-anchored composer and supports direct pointer connections, movable prompts and replies, and a lightweight minimap. The default layout flows down, with branches to the right. Sections follow the positions of their cards.
- Message positions and graph visibility are optional schema 2 UI fields. Removing a descendant archives it with undo. Removing the root hides its section while preserving the active book and messages.
- Checks on 2026-11-26: typecheck, lint, build, and all 40 tests. Obsidian with Mock verified real pointer drags, both arrow targets, the inline Markdown reply, undo, minimap navigation, and restored state after reload. Narrow layout and reduced motion were also checked. Screenshots are in dist/canvas-preview/.

## Context documents and paired cards

- Sources is a local subfolder under the history directory. Text files are selectable or droppable as movable nodes. Explicit document edges attach bounded text excerpts to one chat through the existing planner. Removing a node preserves the source file.
- Chat cards share a branch hue, prompts are lighter, and replies share a contour with their prompts. Existing viewport filtering and minimap remain in use.
- Checks on 2026-11-26: typecheck, lint, 42 tests, build. Isolated Obsidian verified drag and drop from the file explorer and file payloads, attach and detach, exact context, reload and both themes. Screenshots are in dist/documents-preview/.

## Workspace refinement

- Message pairs now drag together. Branch headers translate their whole section in the live preview. Graph merges create a next-turn draft and retarget the edge to the saved question. Node previews and branch search render bounded Markdown. Tabs retain chronological order and can be closed. The inspector groups context parts in a collapsed section.
- Model preferences persist per provider. Codex uses its local catalog for models and reasoning options, with read-only and Agent workspace write modes. ChatGPT transmits effort where the model supports it. PDF text extraction uses a local helper. DOCX reads bounded document.xml.
- Checks on 2026-11-26: typecheck, lint, 44 tests, build. Obsidian verified live pair/branch drags, merge, PDF/DOCX payload, Markdown, rename, tabs and inspector. Codex returned its real model catalog without running inference. Mock handled the test response. Screenshots are in dist/refinement-preview/.

## Canvas preview and context clarity

- Section ribbons and arrows now share the same curve, including when a card moves or leaves the viewport. Branch headers are larger and can be renamed in place. Prompt and reply cards use icons, and replies show their model.
- A single anchored preview displays more Markdown for the selected node. The side-chat action opens the native conversation in a split beside the graph. The stopwatch only runs while a reply is streaming.
- The context inspector groups conversation, sources and the new message, shows who gets what, retains exclusion toggles and explains the budget and advanced settings. Menus retain native keyboard actions with updated styling.
- Checks on 2026-11-26: typecheck, lint, 45 tests, build. In isolated Obsidian, Mock verified larger cards, inline rename, selected-node Markdown, side chat, timer progression and cancellation. Checked menu rendering and source-group state after excluding context. Screenshots are in dist/visual-followup/.

## Linked document budget fix

- Large attached documents now contribute bounded excerpts within the request budget instead of being dropped whole. Documents share the available space and history retains an allowance. The inspector labels partial sources explicitly.
- Reproduced the linked PDF case in plugins-test with offline request construction. Its original 11,060-token source was excluded from the 7,168-token allowance. The corrected request contains a 5,952-token excerpt and all seven previously included history parts. No live model request was sent.
- Checks on 2026-11-26: typecheck, lint, 46 tests, build.

## Explicit project memory writes

- A direct save-to-project-memory command in chat appends to managed project Markdown locally. It creates or selects a project when needed and preserves branch provenance. The agent workspace stays separate from the memory index.
- Checks on 2026-11-26: typecheck, lint, 47 tests, build. Isolated Obsidian verified appending and deduplicating, showing the record in Project Memory, and including it in Smart context after reload without provider dispatch.

## Chat documents, Codex project memory and quota

- Attach via the chat composer or drop a file. Dendrite copies supported files to Sources, links a durable document node to the current branch and shows the attachment in chat. Detaching keeps the file and canvas node.
- Optional Codex project memory uses the existing writable chat turn to suggest one short entry. Dendrite saves it to managed project Markdown with answer provenance after a completed reply. Smart context includes the selected project's memory.
- The usage chart, totals and recent requests exclude Mock. Codex shows the remaining percentages and reset times reported by the main account bucket through App Server. The direct ChatGPT adapter still shows quota as unavailable.
- Checks on 2026-11-26: typecheck, lint, 50 tests, build. Isolated Obsidian verified chat import, request context, graph linkage, detach, narrow layout, Mock filtering, quota rendering and project memory with simulated provider data. After plugin reload, isolated Obsidian reused local Codex authorization and rendered two actual account quota windows without inference.

## Tagged user memory and agent memory

- The Memory panel now offers project entries, global preferences and a separate Agent memory view. Removed concept review, learning status actions and the knowledge graph from the interface. Existing notes and branches are preserved.
- A project defines its tag catalog. The regular Codex reply can suggest one standalone entry with a title, explanation and tags. The store validates tags and saves the originating reply. Smart context can retrieve matching notes from the active project.
- Agent working notes use `Agent/MEMORY.md` with the existing Codex workspace permissions. Automatic user-note retrieval excludes the Agent folder.
- Checks on 2026-11-26: typecheck, lint, 52 tests, build. Isolated Obsidian verified tag editing, project and tag filtering, simulated Codex suggestions, provenance, narrow layout, storage after reload and separation from agent notes.

## Saving requested explanations reliably

- Enabled automatic Codex memory by default for selected projects with eligible permissions and context. An explicit opt-out is preserved and the project view shows the active state or blocker.
- For direct explanation requests, the existing reply supplies a short local entry when the provider omits the structured proposal. Finished replies can also be saved manually without a new provider call.
- Checks on 2026-11-26: typecheck, lint, 53 tests, build. In isolated Obsidian verified fallback saving from a plain simulated Codex reply, Russian tag matching, the status toggle, opt-out and manual saving.

## Branch source visibility

- Linked documents now appear under a collapsed “Branch sources” panel outside the draft. The list offers detach and opens the context inspector to see the request’s selected excerpts.
- Checks on 2026-11-26: typecheck, lint, 53 tests, build. Isolated Obsidian verified collapsed and narrow layouts, persistence across messages, exclusion in Minimal context, inclusion in Full, and unlinking.

## Configurable generation timeout

- Dendrite settings now accept 0–60 minutes per generation. The default is 10 minutes. Zero omits the local timer for chat, summaries and prompt rewriting while keeping manual cancellation.
- Checks on 2026-11-26: typecheck, lint, 54 tests, build. Isolated Obsidian verified saving zero, immediate application to new generations and persistence after plugin reload.

## Public repository

- Prepared the public README with current chat, canvas and project-memory screenshots from a disposable Obsidian vault. Added the MIT license and package metadata.
- Checks on 2026-11-27: typecheck, lint, 54 tests and build. Reviewed all three screenshots and checked that local reference files and build output are ignored.
