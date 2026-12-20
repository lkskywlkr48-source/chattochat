# Changelog

All notable changes to this project are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [semantic versioning](https://semver.org/).

## [0.1.0] - Unreleased

First version.

### Added

- `.brain/` handoff memory (`STATE.md`, `LOG.md`, `DECISIONS.md`, `CONTEXT.md`) and a protocol that tells agents to read it first, keep it current and write a handoff before they stop.
- `init`: writes the memory files, the protocol in `AGENTS.md`, pointers for Claude Code, Antigravity, Gemini CLI, Cursor, Copilot, Windsurf and Cline, project-level MCP settings and a Claude Code start-up hook. Never overwrites existing files; safe to run again.
- `setup`: registers the room in the home-folder MCP settings of Antigravity, Codex, Gemini CLI, Claude Code and Cursor.
- MCP server with room tools: join, post, inbox, wait, status, task board and advisory file locks.
- Local room panel (`ui`) with chat, task board and project state, in English and Turkish.
- `status` and `say` commands for the terminal.
