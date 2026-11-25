# Progress

Current milestone: M1 implemented. M2 pending.

- Desktop Obsidian plugin with a root chat, Markdown rendering, RU/EN UI, draft persistence, streamed replies, cancellation and retry.
- Version 1 conversation JSON with validated identifiers, serialized atomic writes and recovery of interrupted replies. Configurable vault-relative folder.
- Deterministic offline Mock and opt-in Sign in with ChatGPT with account model discovery and text-only Responses streaming. See the [official eligibility and integration guide](https://developers.openai.com/siwc/token-sharing-open-source).
- Installation and smoke scenario in [README.md](README.md). Build outputs: `manifest.json`, `main.js`, `styles.css`.

Checks on 2026-11-25: `npm run typecheck`, `npm run lint`, `npm test` (12 passed), `npm run build`. OAuth tests used synthetic credentials, a loopback callback and injected HTTP fixtures.

Host check: Obsidian Desktop 1.12.7 with a disposable vault and isolated profile. Mock smoke passed for streaming, code and math rendering, cancel, error, retry and restoration of the history/draft after reloading Obsidian's workspace.

Live integration gate: real OAuth, account plan access, live cancellation and usage remain unverified pending approval for a live smoke test. Tokens are session-only. No paid API fallback; Mock remains available.
