<p align="center">
  <img src="docs/logo.png" alt="Marionette" width="160" />
</p>

<h1 align="center">Marionette</h1>

<h3 align="center">Every model, in the environment it runs best</h3>

<p align="center">
  Claude belongs in Claude Code, GPT in Codex, Grok in Grok Build, DeepSeek in DeepSeek Harness.<br>
  You don't need one agent that does everything. You need one window where each does what it's best at.
</p>

<p align="center">
  <a href="README.md">中文</a> | <b>English</b>
</p>

<p align="center">
  <a href="https://github.com/nt-cubic/Marionette/releases/latest"><img alt="release" src="https://img.shields.io/github/v/release/nt-cubic/Marionette?style=for-the-badge&logo=github&color=1B54E8&labelColor=20242D"></a>
  <a href="https://github.com/nt-cubic/Marionette/releases"><img alt="downloads" src="https://img.shields.io/github/downloads/nt-cubic/Marionette/total?style=for-the-badge&logo=github&color=34D399&labelColor=20242D"></a>
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/github/license/nt-cubic/Marionette?style=for-the-badge&logo=opensourceinitiative&logoColor=white&color=5319E7&labelColor=20242D"></a>
  <img alt="platform" src="https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0078D4?style=for-the-badge&logo=windows&labelColor=20242D">
</p>

<p align="center">
  <img src="docs/screenshots/main.webp" alt="Marionette main window" width="100%" />
</p>

```powershell
irm https://github.com/nt-cubic/Marionette/releases/latest/download/install.ps1 | iex
```

<p align="center"><sub>One Windows executable, about 6.5 MB, no admin rights. If it helps you, a ⭐ in the top right is appreciated.</sub></p>

> The screenshots show the Chinese interface; every screen is also available in English (Ctrl K → Switch language).

---

## What it is

Every coding agent is strongest on its home ground. Use several at once and the costs show up: terminals and chat windows pile up, sessions scatter across each CLI's own history, keys, subscriptions, MCP servers and skills get configured once per agent, and a long task stalls on one permission prompt the moment you step away.

**Marionette does not implement an agent and does not replace any.** It brings them into one window and handles launching, showing, switching, recording and handing off: who is running, how far along, which files changed and how much quota went where, all in one place. The judgement calls stay with you.

---

## Design: Soft

Marionette's interface is called **Soft**. We didn't want it to look like yet another chat box, or like a dashboard.

- **The conversation is the design system.** Your messages, agent replies, thought and tool traces, and the per-turn change cards are each a kind of card, told apart by the colour of their left edge. The cards are the skeleton of the interface; there is no second component kit.
- **Three panels, one desk.** Staff, projects and sessions on the left; the conversation in the middle; on the right, the environment, tasks, sub-agents, quota and changes right now. Panels sit apart with short, light shadows, and in the relaxed layout the window itself is transparent.
- **Quiet status.** A running session's title carries a slow sweep of light; quota is a ring that only changes colour near the limit; anything waiting on you comes forward, and nothing else interrupts.
- **Relaxed and compact, light and dark.** All four combinations are first-class, not skins added later.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/main-dark.webp" alt="Relaxed, dark" /></td>
    <td width="50%"><img src="docs/screenshots/compact.webp" alt="Compact, light" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Relaxed · dark</sub></td>
    <td align="center"><sub>Compact · light</sub></td>
  </tr>
</table>

---

## How you'll use it

### One task, several agents

Drag a session tab to the edge of the centre area to split it, up to four panes. Claude Code edits on the left, Codex writes tests on the right, OpenCode reads the docs below; each pane has its own tabs, conversation and composer, so answers sit side by side. When you hand work from one agent to another, Marionette writes a plain `handoff.md` and the context comes along.

<p align="center">
  <img src="docs/screenshots/split.webp" alt="Three panes" width="100%" />
</p>

### One account, any agent

Keys for DeepSeek, GLM, Kimi, OpenRouter and OpenCode Go, and subscriptions for Claude, ChatGPT, Grok and Gemini: register them once and they show up in any agent's model menu. The quota rings on the right follow **the provider of the model you are using now**; open one for each window's usage and reset time.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/models.webp" alt="Model menu" /></td>
    <td width="50%"><img src="docs/screenshots/quota.webp" alt="Quota detail" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Shared models in any agent's model menu</sub></td>
    <td align="center"><sub>Quota by model provider, not by agent</sub></td>
  </tr>
</table>

### Collect first, then start

A snippet, a link, a screenshot, a file: drop it into the **Memo Box** and it becomes a card you can tag and pin. Tick a few and start a new conversation; the material list goes straight into the composer.

<p align="center">
  <img src="docs/screenshots/memo.webp" alt="Memo Box" width="100%" />
</p>

---

## Features

| | |
|---|---|
| **Agents** | OpenCode, Claude Code, Codex, Grok Build, ZCode, DeepSeek Harness, Pi and Google Antigravity built in; the ChatGPT and DeepSeek web apps each act as a chat-only agent; add any other ACP agent yourself |
| **Staff** | Long-lived assistants with a name, memory and project access. Give one a sentence and it opens tasks, sends workers to change code and comes back with a conclusion; writes need your approval, and one button stops them all |
| **Delegation** | An agent in any session can hand a sub-task to another agent and model, never with more permission than the one delegating |
| **Roundtable** | Several models state their views, review each other and agree on a plan, which runs only after you approve it; destructive commands always stop and wait for you |
| **Shared models** | An in-process Rust engine routes keys and subscriptions; sharing a subscription is off by default and warns about account risk before you turn it on |
| **Plugins and memory** | Install MCP servers, skills and plugins once and every agent gets them; long-term memory follows you across agents |
| **Token usage** | Fresh input, cache reads and writes, and output are booked separately, priced by day and model; every number says whether it is measured, estimated or list-priced; history from each CLI's own session store can be backfilled |
| **Built-in browser** | The browser is a pane tab; agents read the page's accessibility tree and act on elements; you can pick elements on the page, annotate them and send them to the chat |
| **Computer Use** | Work outside the browser too: every control step goes through a permission card and keys go through an allow-list |
| **Documents** | `.md` / `.txt` open inside the app, side by side with the conversation |
| **Phone** | Link Telegram and finished turns, approvals and errors reach your phone; reply there to send a message into that session |
| **Everyday** | Ctrl K command palette, Ctrl F find in conversation, tabs tear off into their own windows, idle sessions park to save memory, Chinese and English |

---

## Quick start

**One-line install (recommended)**: installs into `%LOCALAPPDATA%\Programs\Marionette`, adds a Start menu entry and a `marionette` command for the terminal; in-app updates replace it in place. No admin rights needed.

```powershell
irm https://github.com/nt-cubic/Marionette/releases/latest/download/install.ps1 | iex
```

> **Requirements**: Windows 10 / 11 x64 with the WebView2 Runtime (built into Windows 11 and updated Windows 10). Install and sign in to each agent yourself; the first-run guide shows which ones are ready.

### Portable build and uninstall

You can also [download](https://github.com/nt-cubic/Marionette/releases/latest) `Marionette.exe` and double-click it (no Start menu entry).

To uninstall (quit the app first):

```powershell
curl.exe -fsSLo install.ps1 https://github.com/nt-cubic/Marionette/releases/latest/download/install.ps1
powershell -ExecutionPolicy Bypass -File install.ps1 -Uninstall
del install.ps1
```

### Run from source

```bash
git clone https://github.com/nt-cubic/Marionette
cd Marionette
npm install && npm run tauri dev
```

### More docs

| To learn about | Read |
|---|---|
| What the product does today, in detail | [docs/CURRENT.md](docs/CURRENT.md) |
| Index of all docs | [docs/README.md](docs/README.md) |
| Interface design rules | [docs/guides/ui-language.md](docs/guides/ui-language.md) |
| Changing interface text (Chinese and English) | [docs/guides/i18n-guide.md](docs/guides/i18n-guide.md) |

The README screenshots come from the browser preview scene via `node scripts/shoot-readme.mjs`; rerun it after the interface changes.

---

## License

Released under the [MIT License](LICENSE).
