# Dendrite - Branching AI Chat

Branch AI conversations, connect documents and notes as context, and build Markdown project memory in Obsidian.

**Desktop Obsidian 1.11.4+** · [Download](https://github.com/4ashk1n/Dendrite/releases/latest) · [Русский](#русский) · [MIT](LICENSE)

![Dendrite canvas with a branching conversation and linked notes](docs/screenshots/canvas.png)

| Markdown chat | Project memory |
| --- | --- |
| ![Conversation with a formatted Markdown table](docs/screenshots/chat.png) | ![Project memory showing tagged Markdown entries](docs/screenshots/memory.png) |

## What you can do

- **Branch and reconnect.** Continue from an answer in a new branch, connect context across branches, and open a chat beside the canvas. Export the graph as JSON Canvas.
- **See what enters the request.** The canvas highlights included messages and sources while you compose. Smart context can combine recent turns, linked sources, and relevant memory. When older turns exceed the budget, the canvas marks where they were omitted.
- **Attach and summarize documents.** Drag Markdown or another supported file onto the canvas. Link Markdown, text, DOCX, or text-based PDF to a branch. A linked Markdown summary can replace the full document in context.
- **Keep reusable knowledge.** Tag Markdown memory entries and link them to their source replies. Codex can suggest project memory entries when enabled. Its working notes live separately in the Agent folder.
- **Separate projects.** Switch chats, canvas, and memory from the project menu. Global preferences are shared across projects in a vault.

## Install or update

1. Download `manifest.json`, `main.js`, and `styles.css` from the [latest GitHub release](https://github.com/4ashk1n/Dendrite/releases/latest).
2. Place the three files in `.obsidian/plugins/dendrite-chat/` inside your vault, then enable **Dendrite - Branching AI Chat** under **Settings → Community plugins**.
3. Open **Dendrite** from the command palette. Choose **Mock** to try chat and branching offline.

For a manual install, replace the same three files and reload the plugin to update. Once Dendrite is listed in the Obsidian Community directory, use **Settings → Community plugins → Check for updates → Update**. The plugin follows Obsidian’s language, with Russian for Russian and English for other locales.

### Upgrade from Dendrite 0.6.0

Disable your existing copy of Dendrite from `4ashk1n/Dendrite` and close the vault. Create the new `.obsidian/plugins/dendrite-chat/` folder, copy `data.json` from `.obsidian/plugins/dendrite/` if present, then put the three release files in the new folder. Reopen the vault and enable **Dendrite - Branching AI Chat**. Keep your existing vault data folder (normally `Dendrite/`) in place. It contains your chats, project notes, and sources.

If you installed 0.6.0 through BRAT, remove its old tracking entry and add `4ashk1n/Dendrite` again after transferring the settings.

## Providers, privacy, and permissions

Dendrite and its offline Mock provider are free and require no account. Live services may require an account, subscription, credits, or an API key under the provider’s own terms. Dendrite sends composed prompts and the context selected for the request to the active provider when you ask it to answer, rewrite a draft, or summarize a file.

| Provider | Network and access |
| --- | --- |
| **Codex** | Runs your locally installed OpenAI Codex CLI and uses its existing sign-in. The CLI connects to OpenAI for model requests, account status, and quota. It runs with the file access you select: read-only, write in the Agent folder, or write in the current vault. |
| **ChatGPT** | Uses OpenAI’s separate [Sign in with ChatGPT preview](https://developers.openai.com/siwc/token-sharing-open-source), subject to account eligibility and limits. Connects to `auth.openai.com` for consent and token refresh with a temporary loopback callback, and to `api.openai.com` for model discovery and text generation. The usage link opens `chatgpt.com`. |
| **Compatible API** | Sends requests to the Chat Completions URL you configure, which may be local or remote. The optional API key is sent to that endpoint. The provider determines availability, retention, and charges. |
| **Mock** | Runs locally for demos and tests without an account or network connection. The screenshots use sample data. |

Chat history and usage statistics are saved in the vault. The default data folder is `Dendrite/`, with project notes in `Memory/`, imported documents in `Sources/`, and additional projects in `Spaces/`. Dendrite does not send telemetry.

**Access outside the vault.** Dendrite can launch your chosen Codex executable outside the vault and locate installed copies in the Windows user profile. Codex reads its own local configuration and sign-in. Automatic Codex memory uses a temporary schema file. Windows uses PowerShell and DPAPI to encrypt the optional ChatGPT session in your user profile at `~/.dendrite/sessions/`. On other platforms the session is kept in memory until Obsidian closes. Extracting text from PDFs can run an already installed `pdftotext` or Python with `pypdf`. Dendrite does not install those tools.

## Build from source

Use Node.js 22.13 or newer.

```sh
npm ci
npm run typecheck
npm run lint
npm test
npm run build
```

Created by [4ashk1n](https://github.com/4ashk1n) and distributed under the [MIT License](LICENSE).

---

## Русский

Dendrite — ветвящиеся диалоги, документы в контексте и Markdown-память проекта в Obsidian. Создавайте ветки от ответов, связывайте их на канвасе и открывайте чат рядом с графом.

- Граф показывает, какие сообщения и источники войдут в текущий запрос. Если история превышает бюджет, граф отмечает границу.
- Подключайте Markdown, текст, DOCX и PDF с текстовым слоем. Конспект файла хранится отдельной Markdown-заметкой и может заменить исходник в контексте.
- Храните объяснения с тегами и ссылками на исходные ответы. При включённой автопамяти Codex может предложить запись. Его рабочие заметки хранятся в папке `Agent/`.
- Переключайтесь между проектами через меню с названием проекта. У каждого проекта свои чаты, канвас и память. Глобальные предпочтения общие для хранилища.

### Установка и обновление

Нужен настольный Obsidian 1.11.4 или новее. Скачайте `manifest.json`, `main.js` и `styles.css` из [последнего релиза](https://github.com/4ashk1n/Dendrite/releases/latest), скопируйте их в `.obsidian/plugins/dendrite-chat/` и включите **Dendrite - Branching AI Chat** в разделе сторонних плагинов. Откройте **Dendrite** через палитру команд и выберите **Mock**, чтобы проверить чат и граф без подключения к модели.

Для обновления ручной установки замените эти три файла и перезагрузите плагин. После публикации в каталоге проверять и устанавливать обновления можно в разделе **Настройки → Сторонние плагины**. Язык интерфейса следует языку Obsidian: русский для русского, английский для остальных.

### Переход с Dendrite 0.6.0

Отключите старую установку из `4ashk1n/Dendrite` и закройте хранилище. Создайте папку `.obsidian/plugins/dendrite-chat/`, скопируйте в неё `data.json` из `.obsidian/plugins/dendrite/`, если он есть, и добавьте три файла нового релиза. Откройте хранилище и включите **Dendrite - Branching AI Chat**. Оставьте папку данных (обычно `Dendrite/`) на месте, в ней находятся чаты, заметки и источники.

Если вы ставили 0.6.0 через BRAT, уберите старую запись из списка отслеживания и добавьте `4ashk1n/Dendrite` снова после переноса настроек.

### Провайдеры, данные и доступ к файлам

Dendrite и локальный Mock бесплатны. Для сетевых провайдеров могут требоваться аккаунт, подписка, кредиты или ключ API. При ответе, улучшении промпта и создании конспекта Dendrite передаёт текст запроса и выбранный контекст активному провайдеру.

- **Codex** запускает установленный CLI и использует его сохранённый вход. CLI обращается к OpenAI за ответами, статусом аккаунта и квотой. Доступ к файлам выбирает пользователь: чтение, запись в папку Agent или запись в текущее хранилище.
- **ChatGPT** использует отдельный [вход через ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source) для подходящих аккаунтов. Вход и обновление токена идут через `auth.openai.com` с временным локальным обратным вызовом. Список моделей и ответы запрашиваются у `api.openai.com`. Ссылка на данные об использовании открывает `chatgpt.com`.
- **Совместимый API** использует указанный пользователем адрес Chat Completions. На этот адрес передаётся и необязательный ключ. Условия хранения данных и стоимость определяет провайдер.
- **Mock** работает локально без аккаунта и сетевых обращений. На скриншотах использованы тестовые данные.

История и статистика хранятся в хранилище. Стандартная папка данных — `Dendrite/`. В ней `Memory/` хранит заметки, `Sources/` — документы, `Spaces/` — дополнительные проекты. Плагин не отправляет телеметрию.

**Доступ вне хранилища.** Плагин может находить и запускать установленный Codex, который читает собственные настройки и авторизацию. Для автопамяти Codex создаётся временный файл схемы. На Windows PowerShell и DPAPI шифруют сессию ChatGPT в профиле пользователя, в `~/.dendrite/sessions/`. На других ОС сессия хранится в памяти до закрытия Obsidian. Для извлечения текста из PDF плагин может запустить уже установленные `pdftotext` или Python с `pypdf`.

Автор проекта — [4ashk1n](https://github.com/4ashk1n). Лицензия — [MIT](LICENSE).
