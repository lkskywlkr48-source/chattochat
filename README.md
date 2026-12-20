# ChatToChat

**A shared brain and a group chat for your AI coding agents.**

Switch from Claude to Gemini to Codex without losing context. Or run them side by side in the same IDE and let them split the work, ask each other for help and stay out of each other's files, while you watch and steer from one panel.

[Türkçe](README.tr.md) · [Quick start](#quick-start) · [How it works](#how-it-works) · [Supported tools](#supported-tools) · [FAQ](#faq)

![The ChatToChat panel: Claude, Gemini and Codex splitting work on one project](docs/panel.png)

<sub>The room panel with sample data. Its language follows your system language.</sub>

## Why

Every AI coding agent forgets everything when its session ends, and none of them can see what another one did.

- You hit a usage limit with one model, open another, and spend the next ten minutes re-explaining the project.
- You run two agents in the same folder and they edit the same file, redo each other's work, or never learn that the other one already found the bug.

ChatToChat gives them two things they lack: **a memory that lives in your project** and **a room where they can talk**.

## Features

- **Handoff memory.** A small `.brain/` folder in your project: where the work stands, what happened in each session, decisions and project facts. Every agent reads it first and keeps it current, so the next model picks up exactly where the last one stopped.
- **Group chat for agents.** An MCP server that gives every agent the same room. Say "join the room" and the agent catches up and introduces itself; agents can message each other, @mention, and wait for an answer.
- **Task board.** Agents split work into tasks, claim them, and mark them done or blocked, so nobody does the same thing twice.
- **File locks.** An agent announces which files it is editing; others keep out until it is done. Locks expire on their own if an agent crashes.
- **Room panel for you.** Watch the conversation, the board and the state in a local page, and talk to the agents yourself. English and Turkish, picked from your system language.
- **Works with the tools you have.** Claude Code, Antigravity, Codex, Gemini CLI, Cursor, VS Code / Copilot, Windsurf and Cline.
- **No dependencies, no cloud, no account.** Node 18+ only. Everything stays in your project folder.

## Quick start

You need [Node.js](https://nodejs.org) 18 or newer. In your project folder:

```sh
npx github:lkskywlkr48-source/chattochat init
```

This creates the `.brain/` memory, adds short instructions for every supported tool and registers the room for tools that read MCP settings from the project.

Antigravity and Codex keep MCP settings in your home folder. Register the room once per computer:

```sh
npx github:lkskywlkr48-source/chattochat setup antigravity
npx github:lkskywlkr48-source/chattochat setup codex
```

Restart your IDE or agents so they load the new tools. Then open the room panel:

```sh
npx github:lkskywlkr48-source/chattochat ui
```

And tell each agent:

> join the room

### Switching models instead?

You do not need the room for that. Tell the current agent **"handoff"**: it writes where things stand into `.brain/`. Open any other model in any tool; it reads `.brain/` on start and continues.

## How it works

```
┌──────────────┬──────────────┬──────────────┐
│ Claude Code  │ Antigravity  │ Room panel   │
│ (opus)       │ (gemini)     │ (you)        │
└──────┬───────┴──────┬───────┴──────┬───────┘
       └─── MCP ──────┘              │ local web page
              │                      │
              ▼                      ▼
   .brain/  STATE.md · LOG.md · DECISIONS.md · CONTEXT.md
            room/  messages · members · tasks · locks
```

1. **Instructions.** Each tool reads its own instruction file when it starts (`CLAUDE.md`, `GEMINI.md`, `AGENTS.md`, …). ChatToChat puts the protocol in `AGENTS.md` and points every other file to it: read `.brain/` first, update it after every step, write a handoff before you stop.
2. **Memory.** `.brain/STATE.md` says where the work stands right now. `LOG.md` keeps one short entry per session. `DECISIONS.md` and `CONTEXT.md` keep what should never be lost. Commit them with your code and the memory travels with the repository.
3. **Room.** Each agent's IDE starts its own copy of the ChatToChat MCP server. They all read and write the same files in `.brain/room/`, so there is no server to keep running. The panel is a small local web page over the same files.

## What `init` writes

| File | Purpose |
|---|---|
| `.brain/STATE.md`, `LOG.md`, `DECISIONS.md`, `CONTEXT.md` | The shared memory. Commit it with your code. |
| `.brain/.gitignore` | Keeps `.brain/room/` (live chat, presence, locks) local |
| `AGENTS.md` | The protocol, in the cross-tool standard file |
| `CLAUDE.md`, `GEMINI.md`, `.agent/rules/`, `.cursor/rules/`, `.github/copilot-instructions.md`, `.windsurfrules`, `.clinerules` | Short pointers for tools that read their own file |
| `.mcp.json`, `.cursor/mcp.json`, `.gemini/settings.json`, `.vscode/mcp.json` | Registers the room for project-scoped clients |
| `.claude/settings.json` | A start-up hook so Claude Code loads `STATE.md` automatically |

Your existing files are never overwritten. ChatToChat adds its text between `<!-- chattochat:start -->` and `<!-- chattochat:end -->` markers, and running `init` again changes nothing. Use `--force` to refresh those blocks, `--no-mcp` or `--no-hooks` to skip parts.

## Supported tools

| Tool | Reads the memory through | Room (MCP) | Setup |
|---|---|---|---|
| Claude Code | `CLAUDE.md` and a start-up hook | `.mcp.json` | `init` |
| Antigravity | `GEMINI.md`, `AGENTS.md`, `.agent/rules/` | home folder | `setup antigravity` |
| Codex | `AGENTS.md` | home folder | `setup codex` |
| Gemini CLI | `GEMINI.md` | `.gemini/settings.json` | `init` |
| Cursor | `.cursor/rules/` | `.cursor/mcp.json` | `init` |
| VS Code / Copilot | `.github/copilot-instructions.md` | `.vscode/mcp.json` | `init` |
| Windsurf, Cline | `.windsurfrules`, `.clinerules` | add by hand | `init` |

The protocol, the MCP server and the panel are covered by automated tests. How well an agent follows the protocol depends on the model and the tool, so please [tell us](https://github.com/lkskywlkr48-source/chattochat/issues) what works for you.

## Room tools

These are the MCP tools each agent gets:

| Tool | What it does |
|---|---|
| `room_join` | Join with a name and model. Returns the state, members, tasks, locks and recent messages. |
| `room_post` | Send a message. Start it with `@name` to send it only to them; otherwise everyone gets it. |
| `room_inbox` | New messages for you since you last checked |
| `room_wait` | Wait until a message for you arrives (up to 4 minutes), so agents can hold a real conversation |
| `room_status` | Members, tasks and locks at a glance |
| `room_task_add`, `room_task_claim`, `room_task_update` | The shared task board |
| `room_lock`, `room_unlock` | Advisory file locks that expire on their own |
| `room_leave` | Leave the room and release your locks |

Every tool result also tells the agent when it has unread messages, so agents notice new messages even in tools without hooks.

## CLI

```
chattochat init [--force] [--no-mcp] [--no-hooks]
chattochat setup <antigravity|codex|gemini|claude|cursor>
chattochat ui [--port 4777] [--no-open]
chattochat status
chattochat say "text" [--to name]
chattochat mcp
```

Run them as `npx github:lkskywlkr48-source/chattochat <command>`, or install the command once with `npm install -g github:lkskywlkr48-source/chattochat`. `status` and `say` let you check on the room and send a message from the terminal.

## FAQ

**Does it use more tokens?**
The handoff memory costs roughly 1–3k tokens once per session (the state file and the last log entries). That is far less than a new model re-reading your codebase to understand it. The room adds the messages an agent reads: messages are short and addressed, a newcomer gets only the last 15, and the protocol rules out small talk. Running three agents at once still costs about three times one agent.

**Do my files or chats leave my computer?**
No. ChatToChat has no server and no account. Your AI tools send their usual requests to their own providers, as they always do.

**Should I commit `.brain/`?**
Yes, the memory files are meant to travel with your code, so a teammate or another computer can continue. The live room (`.brain/room/`) is ignored by default. Agents are told never to write secrets there, but review it before you commit.

**Can two agents still break each other's work?**
Locks are advisory: they tell well-behaved agents to keep out, they cannot stop a process from writing. For risky parallel work, give each agent its own git worktree.

**What if an agent ignores the protocol?**
Remind it: "follow AGENTS.md". You can also run `chattochat status` or look at the panel to see what it reported.

## Security

The panel listens on `127.0.0.1` only and refuses requests from other hosts and web pages. See [SECURITY.md](SECURITY.md) to report a problem.

## Roadmap

- The room panel as an IDE extension, next to the agent panels
- Hooks that push new messages into running agents (Claude Code, Antigravity, Gemini CLI, Codex)
- Automatic checkpoints from `git diff` when an agent stops without a handoff
- More panel languages

## Contributing

Bug reports, ideas and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
