<p align="center">
  <img src="docs/logo.png" alt="Marionette" width="160" />
</p>

<h1 align="center">Marionette</h1>

<h3 align="center">Be as demanding as you like. Leave the rest to the puppets.</h3>

<p align="center">
  Every model runs best in its own environment: Claude in Claude Code, GPT in Codex, Grok in Grok Build, DeepSeek in DeepSeek Harness.<br>
  You don't need one agent that does everything. You need one window where each does what it's best at.
</p>

<p align="center">
  <a href="README.md">中文</a> | <b>English</b> | <a href="https://nt-cubic.github.io/Marionette/site/">Website</a>
</p>

<p align="center">
  <a href="https://github.com/nt-cubic/Marionette/releases/latest"><img alt="release" src="https://img.shields.io/github/v/release/nt-cubic/Marionette?style=for-the-badge&logo=github&color=1B54E8&labelColor=20242D"></a>
  <a href="https://github.com/nt-cubic/Marionette/releases"><img alt="downloads" src="https://img.shields.io/github/downloads/nt-cubic/Marionette/total?style=for-the-badge&logo=github&color=34D399&labelColor=20242D"></a>
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/github/license/nt-cubic/Marionette?style=for-the-badge&logo=opensourceinitiative&logoColor=white&color=5319E7&labelColor=20242D"></a>
  <img alt="platform" src="https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0078D4?style=for-the-badge&logo=windows&labelColor=20242D">
</p>

<p align="center">
  <img src="docs/screenshots/hero.webp" alt="Marionette main window" width="100%" />
</p>

```powershell
irm https://github.com/nt-cubic/Marionette/releases/latest/download/install.ps1 | iex
```

<p align="center"><sub>One Windows executable, under 6 MB (~5.7 MB), no admin rights. If it helps you, a ⭐ in the top right is appreciated.</sub></p>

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

Drag a session tab to the edge of the centre area to split it, up to four panes. Claude Code edits on the left, Codex writes tests on the right, OpenCode reads the docs below; each pane has its own tabs, conversation and composer, so answers sit side by side.

<p align="center">
  <img src="docs/screenshots/split.webp" alt="Three panes" width="100%" />
</p>

### Swap the AI, keep the thinking

Out of quota, or curious what another model makes of it? Pick a different agent from the composer's agent menu and keep the same conversation going. Marionette condenses the conversation so far into a summary and hands it over, together with the files changed along the way, with the next message you send: nothing to paste, nothing to explain twice. The handoff is a plain `.marionette/handoff.md` in your project that you can read or edit.

<p align="center">
  <img src="docs/screenshots/handoff.webp" alt="Switching agents inside the same conversation" width="100%" />
</p>

### Hire a staff member and hand work off

With an ordinary session you watch the agent work. A **staff member** is the one you brief and then walk away from.

- **Brief it in a sentence.** Staff sit at the top of the sidebar, and the first time you open Marionette there is already an example assistant called Mari, with nothing to set up. Tell it "see what changed in this project lately and fill in the missing tests": it splits the work, sends workers into the right project, and comes back with a conclusion.
- **Only decisions in the chat.** A staff chat has no wall of tool logs, just your messages, its replies and **work cards**. Every task it sends out gets a card that follows it from "accepted" through "working / waiting for you / delivered / failed", with confirm, resume, stop and open-result buttons right on the card.
- **Staff don't touch your code themselves.** A staff member is read-only and must send a worker to change a project; you decide per project whether it may send workers to write and whether it may use Computer Use. Permissions come from what you grant, and the model cannot widen them.
- **See who needs you.** Each staff row ends with "waiting · N"; the right rail sorts tasks into needs you, in progress and recently delivered, and opening one shows its timeline, where it is stuck and why it failed.
- **It remembers.** Each staff member keeps its own memory and commitments: finished work goes into its journal, and a promise like "check again tomorrow" wakes it up when it falls due.
- **Stop everything at once.** One button pauses all staff, cancelling running tasks and taking back their browser tabs and computer control; resuming is always your own click.

<p align="center">
  <img src="docs/screenshots/staff.webp" alt="Mari's chat: work cards and the staff workbench" width="100%" />
</p>

### Let agents delegate to each other

In any ordinary conversation you can say "hand this research to Codex on a cheap model", and the current agent sends the sub-task to another agent and model itself.

- **Delegated work stays visible.** A delegation card appears in the parent conversation with the sub-task's live output; the sub-task itself is a normal session in the sidebar that you can open, question or take over.
- **Delegate, sleep, get woken.** The parent agent doesn't keep asking "done yet?"; when the sub-task ends, Marionette delivers the result back to the parent. If the parent isn't open, the result waits until you open it, so nothing spends money behind your back.
- **No permission escalation.** A sub-task runs at the parent's permission level: a read-only parent gets a read-only child, and a parent that skips approvals has a child that doesn't stop at every step either.
- **The model you name is the model you get.** If the target agent doesn't know that model, the task fails at once and returns the list it does support; it never quietly falls back to the expensive default.
- **Overnight-safe, and reversible.** Hitting a quota limit queues the task and resumes it after 5, 15 and 30 minutes; 20 minutes of silence counts as stuck, never as done. In a git project a checkpoint is taken before work starts, and the result card can roll the task's changes back in one click. You can also attach a JSON template the result has to follow.
- **Isolate it on a branch.** With worktree isolation the sub-task works on its own branch, and merging is up to you.

<p align="center">
  <img src="docs/screenshots/delegate.webp" alt="A conversation hands two side tasks to OpenCode and DeepSeek" width="100%" />
</p>

### Roundtable: talk first, then act

Don't want an important change to rest on one model's opinion? Open a **Roundtable** and seat several:

1. each states a plan, then they review each other and pick holes;
2. the lead model merges it into one plan, and **nothing runs until you approve it**;
3. parallel tasks each run in their own git worktree and merge in dependency order; conflicts are reported, never silently overwritten;
4. if verification hits a dangerous command such as `git push` or `rm -rf`, the whole run pauses for your ruling.

<p align="center">
  <img src="docs/screenshots/council.webp" alt="Roundtable: the rebuttal round" width="100%" />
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
| **Shared models** | An in-process Rust engine routes keys and subscriptions; sharing a subscription is off by default and warns about account risk before you turn it on |
| **Plugins and memory** | Install MCP servers, skills and plugins once and every agent gets them; long-term memory follows you across agents |
| **Token usage** | Fresh input, cache reads and writes, and output are booked separately, priced by day and model; every number says whether it is measured, estimated or list-priced; history from each CLI's own session store can be backfilled |
| **Built-in browser** | The browser is a pane tab; agents read the page's accessibility tree and act on elements; you can pick elements on the page, annotate them and send them to the chat |
| **Computer Use** | Work outside the browser too: every control step goes through a permission card and keys go through an allow-list |
| **Telegram** | Pair a bot and finished turns, approvals and errors are sent to it, with permission and question buttons you can tap there; reply to send a message into that session |
| **Settings** | Notifications, network proxy, text generation, sub-agents, plugins and skills, and memory in one searchable settings window |
| **Self-healing UI** | If the interface freezes or crashes it reloads itself; the backend and running sessions carry on |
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

## Community

- [LINUX DO](https://linux.do/)
