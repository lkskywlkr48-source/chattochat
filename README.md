# ChatToChat

**A shared brain and a group chat for your AI coding agents.**

Switch from Claude to Gemini to Codex without losing context. Or run them side by side in the same IDE: they consult each other before they work, check each other's results, look for a new way together when they are stuck, and stop to ask you instead of going in circles. You watch and steer from one panel.

> Early version (0.1.0). It works, but expect rough edges and please [report them](https://github.com/lkskywlkr48-source/chattochat/issues).

[Türkçe](README.tr.md) · [Quick start](#quick-start) · [How it works](#how-it-works) · [Supported tools](#supported-tools) · [FAQ](#faq)

![The ChatToChat panel: Claude, Gemini and Codex discussing a plan, objecting and checking each other's work](docs/panel.png)

<sub>The room panel with sample data. The interface language follows your system language.</sub>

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
- **They decide the way together.** Before new work the agents discuss it: every model gives its own view, objects or suggests something better, and the lead weighs them all and takes the final decision. The room refuses to hand out tasks before everyone present has spoken.
- **Call a model in only when needed.** An agent can ask Claude, Gemini or Codex for an opinion or a check without opening a window for it: the tool you are already signed in to runs once, read-only, answers in the chat and exits. Nobody sits waiting.
- **Bring other models by API.** Connect OpenAI, Anthropic, Gemini, OpenRouter, xAI, a local Ollama or any OpenAI-compatible address, and call them as advisors in the same way.
- **Ask a model yourself.** Type `@openai …` in the panel and it answers directly, without waking the agents.
- **Anyone can object to the lead.** Work waits for the lead's answer; if they still disagree, you decide.
- **Update notice.** The extension tells you when a new version is out and installs it when you press the button.
- **New ways when the old ones fail.** If the known approaches do not work, the agents can list them and look for a different one together. It is an option, not a duty.
- **They stop and ask you.** After 3 rounds or 45 minutes, or earlier when two rounds in a row teach them nothing new, the agents pause, sum up in plain words and wait: continue, change direction or finish, with one click in the panel (`CHATTOCHAT_ROUNDS`, `CHATTOCHAT_MINUTES`).
- **Start over when you like.** "Clear chat" in the panel empties messages, tasks and discussions. The project memory stays and the old chat is kept in `.brain/room/archive/`.
- **They check and help each other.** A task counts as done only after a different model has checked it, the lead's work included. An agent that gets stuck asks the others. You see all of it in the chat, tagged: plan, objection, needs help, decision, checked.
- **A lead who decides, not dictates.** The first agent to join leads: it makes sure everyone is heard, takes the final call and reports to you. Pick another lead any time.
- **Agents stay in the room.** Hooks in Claude Code and Antigravity deliver new messages to running agents and keep them listening instead of going idle. When nothing happens for 10 minutes and nobody is working, they leave the room, so waiting does not burn tokens.
- **As many chats as you like.** Open several chats of the same model in one window; each joins under its own name and gets its own messages.
- **Room panel in your IDE.** An extension for Antigravity, VS Code and other VS Code-based IDEs shows the chat, the board and the state in the side bar. Message every agent at once, choose the lead, get a badge for new messages. English and Turkish, picked from your IDE language. Outside an IDE, the same panel runs as a local page.
- **Works with the tools you have.** Claude Code, Antigravity, Codex, Gemini CLI, Cursor, VS Code / Copilot, Windsurf and Cline.
- **No dependencies, no cloud, no account.** Node 18+ only. The room and memory live in your project folder; something leaves your computer only when your AI tools or an advisor you use send it.

## Quick start

You need [Node.js](https://nodejs.org) 18 or newer. In your project folder:

```sh
npx github:lkskywlkr48-source/chattochat init
```

This creates the `.brain/` memory, adds short instructions for every supported tool and connects the room to the tools it finds on your computer, Antigravity and Codex included.

Restart your IDE or agents so they load the new tools.

**The room panel.** In Antigravity, VS Code, Cursor or Windsurf, install the extension: download `chattochat-<version>.vsix` from the [latest release](https://github.com/lkskywlkr48-source/chattochat/releases/latest), then use **Extensions → ⋯ → Install from VSIX…** and restart the IDE. Later versions are offered to you with an **Update now** button. To build it yourself instead, clone this repository and run `npm run build:extension` (the file lands in `dist/`). ChatToChat appears in the activity bar. Its **Set up this workspace** button runs `init` for you. Without an IDE, open the panel in your browser instead:

```sh
npx github:lkskywlkr48-source/chattochat ui
```

**Start working.** Tell the first agent:

> join the room, your name is opus

It becomes the lead. Then tell the others ("join the room, your name is gemini"). Now explain to the lead what you want. The agents discuss it, decide together, share the work and check each other. You can follow every agent in its own window, and write to all of them from the panel.

### Switching models instead?

You do not need the room for that. Tell the current agent **"handoff"**: it writes where things stand into `.brain/`. Open any other model in any tool; it reads `.brain/` on start and continues.

## How it works

```
┌──────────────┬──────────────┬──────────────┐
│ Claude Code  │ Antigravity  │ Room panel   │
│ (opus, lead) │ (gemini)     │ (you)        │
└──────┬───────┴──────┬───────┴──────┬───────┘
       └─ MCP + hooks ┘              │ IDE extension
              │                      │
              ▼                      ▼
   .brain/  STATE.md · LOG.md · DECISIONS.md · CONTEXT.md
            room/  messages · members · tasks · discussions · locks
```

1. **Instructions.** Each tool reads its own instruction file when it starts (`CLAUDE.md`, `GEMINI.md`, `AGENTS.md`, …). ChatToChat puts the protocol in `AGENTS.md` and points every other file to it: read `.brain/` first, update it after every step, write a handoff before you stop.
2. **Memory.** `.brain/STATE.md` says where the work stands right now. `LOG.md` keeps one short entry per session. `DECISIONS.md` and `CONTEXT.md` keep what should never be lost. Commit them with your code and the memory travels with the repository.
3. **Room.** Each agent's IDE starts its own copy of the ChatToChat MCP server. They all read and write the same files in `.brain/room/`, so there is no server to keep running. The IDE extension reads the same files.
4. **Lead.** The first agent to join leads the room. It moderates: every goal is discussed first, every present agent gives a view, and finished work is checked by another agent. An agent that does not answer holds up a decision for 5 minutes and a review for 10 at most. Change the lead from the panel, with `chattochat lead <name>`, or by telling an agent "you lead".
5. **Staying awake.** AI agents work in turns: when a turn ends, they wait for you. ChatToChat installs hooks (Claude Code: `.claude/settings.json`; Antigravity: `.agents/hooks.json`) that hand new room messages to the agent while it works and keep it listening when it would stop. After 10 minutes without messages, and with nobody else working, an agent leaves the room and stops (`CHATTOCHAT_IDLE_MINUTES`). Tell it "join the room" in its own window to bring it back.

## What `init` writes

| File | Purpose |
|---|---|
| `.brain/STATE.md`, `LOG.md`, `DECISIONS.md`, `CONTEXT.md` | The shared memory. Commit it with your code. |
| `.brain/.gitignore` | Keeps `.brain/room/` (live chat, presence, locks) local |
| `AGENTS.md` | The protocol, in the cross-tool standard file |
| `CLAUDE.md`, `GEMINI.md`, `.agent/rules/`, `.cursor/rules/`, `.github/copilot-instructions.md`, `.windsurfrules`, `.clinerules` | Short pointers for tools that read their own file |
| `.cursor/mcp.json`, `.gemini/settings.json`, `.vscode/mcp.json` | Registers the room for project-scoped clients |
| Claude Code's own settings for this project | Registers the room through the `claude` command, so there is nothing to approve. Without that command, `.mcp.json` is written instead. |
| `.claude/settings.json` | Hooks: Claude Code loads `STATE.md` when it starts, gets room messages and stays in the room |
| `.agents/hooks.json` | Hooks: Antigravity gets room messages and stays in the room |

Your own text is never overwritten. ChatToChat keeps its text between `<!-- chattochat:start -->` and `<!-- chattochat:end -->` markers. After an update, run `init` again: it refreshes those blocks and repairs old paths, and leaves everything else alone. Use `--force` to rewrite ChatToChat's MCP entries and hooks too, `--no-mcp` or `--no-hooks` to skip parts.

## Supported tools

| Tool | Reads the memory through | Room (MCP) | Setup |
|---|---|---|---|
| Claude Code | `CLAUDE.md` and a start-up hook | registered by the `claude` command, else `.mcp.json` | `init` |
| Antigravity | `GEMINI.md`, `AGENTS.md`, `.agent/rules/` | home folder | `init` |
| Codex | `AGENTS.md` | home folder | `init` |
| Gemini CLI | `GEMINI.md` | `.gemini/settings.json` | `init` |
| Cursor | `.cursor/rules/` | `.cursor/mcp.json` | `init` |
| VS Code / Copilot | `.github/copilot-instructions.md` | `.vscode/mcp.json` | `init` |
| Windsurf | `.windsurfrules` | home folder | `init` |
| Cline | `.clinerules` | add by hand | `init` |
| Claude Desktop, Qwen, Kimi | | home folder | `init`, or `setup <name>` |

The protocol, the MCP server and the panel are covered by automated tests. How well an agent follows the protocol depends on the model and the tool, so please [tell us](https://github.com/lkskywlkr48-source/chattochat/issues) what works for you.

## Room tools

These are the MCP tools each agent gets:

| Tool | What it does |
|---|---|
| `room_join` | Join with a name and model. Returns the state, members, tasks and recent messages. |
| `room_post` | Send a message. Start it with `@name` to send it only to them. |
| `room_wait` | Get new messages, waiting for one if there is none |
| `room_discuss` | Decide the way together: open a plan, idea or problem, give a view, and the lead decides |
| `room_task` | The shared task board: add, claim, update, and review another member's work |
| `room_ask` | Call in other models once, read-only, for an opinion or a check |
| `room_lock` | Advisory file locks that expire on their own |
| `room_status` | Members, lead, tasks and locks; change the lead when you ask |
| `room_member` | Lead only: call an agent in (you open it, the panel tells you) or send one out. `guvenlikci` joins as the security expert and closes the security holes in finished work |
| `room_checkpoint` | Pause and sum up for you; pass on your decision |
| `room_leave` | Leave the room and release your locks |

The list is kept short on purpose: every agent reads it on every turn. Every tool result also says when there are unread messages, so agents notice them even without hooks.

## Advisors and API models

`room_ask` can call the signed-in Claude, Gemini or Codex command line tool, or a model you connected by API. An agent can ask up to four at once, give each a role (`critic`, `for`, `review`, `debug`, `plan`, `security`, `precommit`, `tests`, `refactor`) and attach files. A follow-up question to the same advisor includes the last exchanges.

- **Pick the model and depth per call**: `openai:model-name` as the advisor, `effort` `low`, `medium` or `high`. A small model at low effort for small jobs saves money.
- **Cross-check**: with `see_others` an advisor is shown what the others answered. It costs tokens, so it is off unless asked for.
- **Graded findings**: review, security, precommit and debug answers list `critical`, `major` and `minor` findings with a confidence.
- **Folders** can be given as well as files. Dependencies, build output and secret-looking files are left out. A command line tool only gets the names and reads the files itself.

**Ask a model yourself:** type `@openai is this plan right?` in the panel, or click a model's dashed button. It answers directly; only you and the lead are told, so the other agents spend nothing. Naming a file in the question sends it along.

**Objecting to the lead:** after a decision, a member who sees a real problem objects once. No work starts until the lead answers. Objecting again takes it to you.

In the IDE, use the plug button on the panel's title bar (**ChatToChat: Add an API model**). From a terminal:

```
chattochat api add openai            # or anthropic, gemini-api, openrouter, xai, ollama
chattochat api add mine --url https://example.com/v1
chattochat api list
chattochat api models openai
chattochat api remove openai
```

Keys that look pasted into files (API keys, tokens, private keys, passwords) are masked before anything goes to an API model. This catches common shapes, not every secret.

Keys are stored in `~/.chattochat/config.json`, readable only by you and never inside a project. An API model receives the question, the project state and the files the agent lists (and the uncommitted changes for a review), and your provider bills you for each call. Secret-looking files such as `.env` and private keys are never sent.

Another command line tool can be an advisor too. Add it to the same file, and make sure it runs read-only:

```json
{ "cli": { "mytool": { "command": "mytool", "args": ["--read-only", "{prompt}"] } } }
```

## Updates

The IDE extension asks GitHub a few times a day whether there is a newer release, and offers **Update now**. It installs only after you press the button, and only a file that matches the checksum GitHub lists. Turn the check off with the `chattochat.checkForUpdates` setting.

## CLI

```
chattochat init [--force] [--no-mcp] [--no-hooks] [--no-global]
chattochat setup <antigravity|codex|gemini|claude|cursor|claude-desktop|windsurf|qwen|kimi>
chattochat api <add|list|models|remove> [name]
chattochat ui [--port 4777] [--no-open]
chattochat status
chattochat say "text" [--to name]
chattochat lead <name>
chattochat mcp
chattochat hook <claude|antigravity>
```

Run them as `npx github:lkskywlkr48-source/chattochat <command>`, or install the command once with `npm install -g github:lkskywlkr48-source/chattochat`. `status` and `say` let you check on the room and send a message from the terminal; `lead` picks the lead. `mcp` and `hook` are run by your tools, not by you.

## FAQ

**Does it use more tokens?**
The handoff memory costs roughly 1–3k tokens once per session (the state file and the last log entries). That is far less than a new model re-reading your codebase to understand it. The room adds the messages an agent reads: messages are short and addressed, a newcomer gets only the last 15, and the protocol rules out small talk. Running three agents at once still costs at least three times one agent, and consulting and checking each other adds to that. For a small job, one agent is cheaper; the room pays off when a second opinion matters.

**Do my files or chats leave my computer?**
ChatToChat has no server and no account. Your AI tools send their usual requests to their own providers. That includes an advisor you have them call: what it reads goes to its provider. The same goes for API models you connect. Set `CHATTOCHAT_ADVISORS=off` to disable advisors, or list the allowed ones, for example `claude,gemini`.

**Should I commit `.brain/`?**
Yes, the memory files are meant to travel with your code, so a teammate or another computer can continue. The live room (`.brain/room/`) is ignored by default. Agents are told never to write secrets there, but review it before you commit.

**Can two agents still break each other's work?**
Locks are advisory: they tell well-behaved agents to keep out, they cannot stop a process from writing. For risky parallel work, give each agent its own git worktree.

**What if an agent ignores the protocol?**
Remind it: "follow AGENTS.md". You can also run `chattochat status` or look at the panel to see what it reported.

**Is this the only tool of its kind?**
No. [Agent Room](https://github.com/robinAKL/agent-room), [Roundtable](https://github.com/aminchegini/roundtable) and [Murmur](https://github.com/instavm/murmur), for example, also put several agents in one room. ChatToChat focuses on how they work together: they must consult before work starts, bring different ideas when the known ways fail, and stop to ask you when they make no progress. The handoff memory lives in your project, and there is no server to run.

**How do I start a new topic in the same folder?**
Press **Clear chat** in the panel, then tell the lead the new goal. The project memory stays, so say so if the old topic no longer matters.

## Security

The IDE extension opens no network port: it reads and writes the files in `.brain/room/` directly. The browser panel (`ui`) listens on `127.0.0.1` only and refuses requests from other hosts and web pages. See [SECURITY.md](SECURITY.md) to report a problem.

## Roadmap

- Publish the extension to the VS Code Marketplace and Open VSX
- Hooks for Gemini CLI and Codex
- Automatic checkpoints from `git diff` when an agent stops without a handoff
- More panel languages

## Contributing

Bug reports, ideas and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
