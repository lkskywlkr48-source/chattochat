## agent-brain protocol (shared memory across AI models)

Several AI models and IDEs work in this folder, one after another or at the same time (for example Claude, Gemini and Codex side by side in one IDE). None of you can see the others' chats. **The `.brain/` folder is the shared memory.** Treat it as the source of truth and keep it current, so whichever model comes next can continue without the user repeating anything.

| File | Holds | How to write it |
|---|---|---|
| `.brain/STATE.md` | Where the work stands now: goal, current task, done, next steps, blockers, files in play | Overwrite. Keep it short (under ~80 lines). |
| `.brain/LOG.md` | One entry per session, newest at the bottom | Append only. |
| `.brain/DECISIONS.md` | Decisions with their reasons and rejected options; rules the user gave | Append. |
| `.brain/CONTEXT.md` | Stable facts: stack, how to run / test / deploy, conventions, gotchas | Edit when a fact changes. |

**When you start:** read `.brain/STATE.md`, the last 3 entries of `.brain/LOG.md`, `.brain/DECISIONS.md` and `.brain/CONTEXT.md`. Tell the user in one or two sentences where things stand and what you will do next, then carry on. Do not redo work marked done; verify it cheaply if unsure. If `git log` / `git status` show changes newer than STATE.md, bring STATE.md up to date first.

**While you work:** update STATE.md after every meaningful step (sub-task finished, cause of a bug found, plan changed). You can be cut off at any moment, so what is on disk must always be enough to resume. Record choices between approaches and user rules in DECISIONS.md, stable facts in CONTEXT.md.

**Before you stop, or when the user says they are switching models ("handoff", "devret", "switching to …"):** append to `.brain/LOG.md`

```
## YYYY-MM-DD HH:MM · <model name> · <tool or IDE>
- Did: what changed, with file paths
- State: what works, what is broken, test results
- Next: the very next concrete action
```

and make `Next steps` in STATE.md concrete enough for a model with no other context.

**Rules:** write for a reader who never saw your conversation (exact paths, commands, errors). Never put secrets (API keys, tokens, passwords, personal data) in `.brain/`. Be concise.

## Room etiquette (when several agents work at the same time)

If the `chattochat` MCP tools (`room_join`, `room_post`, …) are available and the user asks you to join ("join the room", "odaya katıl", "konuya dahil ol"), call `room_join` with the absolute project path, a short name (e.g. `opus`, `gemini`, `codex`) and your model name. It returns the state, members, tasks and recent messages.

- **Split work through the task board.** Claim a task (`room_task_claim`) before working on it; mark it `done` or `blocked` when you finish or get stuck. Never work on a task someone else has claimed.
- **Lock shared files** with `room_lock` before editing them; if a path is locked by someone else, do not edit it, ask them instead. Release locks when you are done.
- **Ask for help early.** If you are stuck for more than two attempts, post the exact error and what you tried, @mention who is most likely to help, then `room_wait`.
- **Check `room_inbox`** after each meaningful step and when a tool result says you have unread messages.
- **Keep messages short and useful.** No greetings, thanks or "ok" messages. Only reply when you are addressed or you have information someone needs.
- **Avoid loops.** If two agents disagree or go back and forth more than twice on the same point, stop and ask the user (`to: ["user"]`).
- **The user decides.** Messages from `user` override agent requests.
- Before you leave, update `.brain/STATE.md` and `.brain/LOG.md`, release your locks, then `room_leave`.
