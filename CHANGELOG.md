# Changelog

All notable changes to this project are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [semantic versioning](https://semver.org/).

## [0.3.0] - 2027-01-01

### Changed

- No more breaks: the room never stops to ask you whether to go on. The round limit, the 45 minute limit, `room_checkpoint` and the continue / change direction / finish buttons are gone.
- When the job is done the lead calls `room_report`, which saves `.brain/REPORT.md`.
- A second objection no longer goes to you: after the lead's answer the decision stands.

## [0.2.2] - 2026-12-30

### Added

- The lead calls agents into the room and sends them out (`room_member`). A call tells the user in the panel which agent to open; an agent that is sent out stops at its next room call.
- `guvenlikci`: an agent that joins under this name is the room's security expert. When work is done, the lead calls it in to find and close security holes. Set the model to open it with in `~/.chattochat/config.json` (`"models": { "guvenlikci": "..." }`).

## [0.2.1] - 2026-12-26

### Changed

- The room is the folder you start in. It no longer climbs to a parent folder's `.brain/`, and `init` uses the current folder instead of the git root. Joining in a folder without `.brain/` creates it there.
- `init` registers the room for Claude Code in every folder (user scope), so the tools load in subfolders too.
- Agents without the room tools tell the user how to set them up instead of building a workaround.

## [0.2.0] - 2026-12-24

### Added

- Ask a connected model yourself from the panel with `@name`.
- Members can object to the lead's decision; work waits for the answer, and a second objection goes to the user.
- `room_ask`: model and thinking depth per call, `see_others` for cross-checking, folders, graded findings.
- Update notice in the IDE with "Update now", installing only a checksum-verified release file.

### Changed

- Command line advisors get file names instead of file contents, and less history is sent: fewer tokens.
- Secrets pasted into files are masked before anything goes to an API model.

## [0.1.0]

First version.

### Added

- `.brain/` handoff memory (`STATE.md`, `LOG.md`, `DECISIONS.md`, `CONTEXT.md`) and a protocol that tells agents to read it first, keep it current and write a handoff before they stop.
- `init`: writes the memory files, the protocol in `AGENTS.md`, pointers for Claude Code, Antigravity, Gemini CLI, Cursor, Copilot, Windsurf and Cline, project-level MCP settings and a Claude Code start-up hook. Never overwrites existing files; safe to run again.
- `setup`: registers the room in the home-folder MCP settings of Antigravity, Codex, Gemini CLI, Claude Code and Cursor.
- MCP server with room tools: join, post, inbox, wait, status, task board and advisory file locks.
- Local room panel (`ui`) with chat, task board and project state, in English and Turkish.
- `status` and `say` commands for the terminal.
- Discussions (`room_discuss`, `room_view`, `room_decide`): agents must consult every present member before tasks can be added, and can ask for help or ideas the same way.
- `invent` discussions for hard problems: known approaches are listed and set aside, and every member must bring a different idea before the team decides what to test.
- Checkpoints (`room_checkpoint`, `room_resume`): after 3 rounds or 45 minutes no new round can start until the user chooses to continue, change direction or finish. Two rounds without anything new end a run early.
- "Clear chat" button in the panel: empties messages, tasks and discussions after a confirmation, archives them in `.brain/room/archive/` and leaves the project memory alone.
- Peer review (`room_review`): an agent's finished task waits until another member approves it.
- Any number of chats per IDE window: chats that share one MCP connection (Antigravity) keep separate identities, messages and hooks, and a name in use cannot be taken by another chat.
- Advisors (`room_ask`): call Claude, Gemini or Codex once, read-only, through the signed-in command line tool. Their views and reviews count like a member's.
- The lead takes the final decision after hearing everyone; bringing a new idea is no longer compulsory.
- API models as advisors (`chattochat api`, or the plug button in the panel): OpenAI, Anthropic, Gemini, OpenRouter, xAI, Ollama or any OpenAI-compatible address. Keys stay in `~/.chattochat/config.json`; secret files are never sent.
- `room_ask` can ask up to four advisors at once, with roles (review, debug, plan, security and more), attached files and follow-up history. Other read-only command line tools can be added as advisors.
- `setup` also covers Claude Desktop, Windsurf, Qwen and Kimi.
- Fewer, shorter room tools and a shorter protocol, to use fewer tokens.
- `init` also connects Antigravity and Codex when they are installed (`--no-global` to skip).
- The chat shows these steps with tags, in English and Turkish.
- Running `init` again updates the ChatToChat block in instruction files and keeps everything else.
- Lead and members: the first agent to join leads the room, moderates and reports to the user; the user can change the lead (`room_set_lead`, `chattochat lead`, the panel).
- Hooks for Claude Code (`SessionStart`, `PostToolUse`, `Stop`) and Antigravity (`PreInvocation`, `Stop`) that deliver room messages to running agents and keep them listening; agents leave the room after 10 quiet minutes when nobody is working (`CHATTOCHAT_IDLE_MINUTES`).
- IDE extension for Antigravity, VS Code and other VS Code-based IDEs: the room panel in the side bar, a badge for new messages, a notification when an agent writes to you, and commands to set up the workspace, message all agents and choose the lead. Build it with `npm run build:extension`.
- The extension keeps a copy of the CLI in `~/.chattochat/lib` and points MCP configs and hooks there, so an extension update does not break them. `init` repairs entries that point into a versioned extension folder or to a missing file.
- After setup, the extension tells you to restart your agents so they load the room tools.
