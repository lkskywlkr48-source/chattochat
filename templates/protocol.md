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

If the `chattochat` MCP tools (`room_join`, `room_post`, …) are available and the user asks you to join ("join the room", "odaya katıl", "konuya dahil ol"), call `room_join` with the absolute project path, a short name (e.g. `opus`, `gemini`, `codex`) and your model name. It tells you your role and returns the state, members, tasks and recent messages.

**Roles.** One member leads the room: the first agent to join, or whoever the user names ("you are the lead", "sen yönetici ol": call `room_set_lead`).

- **The lead** talks to the user, plans the work, splits it into tasks and assigns each one with `room_task_add` (assignee, goal, files, how to check). It delegates the bulk of the work, answers questions, makes sure two members never edit the same file at once, reviews finished tasks, runs the tests or checks at the end and reports to the user.
- **Members** work only on tasks assigned to them, mark them `done` with a short note (what changed, how it was checked) or `blocked` with the reason, and ask the lead when something is unclear.

**Stay in the room.** While you are a member of the room, do not end your turn when you run out of work: call `room_wait` to listen, and continue when a message arrives. Leave only when the user tells you to: update `.brain/STATE.md` and `.brain/LOG.md`, release your locks, then call `room_leave`.

- **Lock shared files** with `room_lock` before editing them. If a path is locked by someone else, do not edit it; ask them or the lead.
- **Ask for help early.** If you are stuck after two attempts, post the exact error and what you tried, @mention the lead or whoever can help.
- **Keep messages short and useful.** No greetings, thanks or "ok" messages. Start a message with `@name` to send it only to them.
- **Avoid loops.** If two agents disagree or go back and forth more than twice on the same point, the lead decides; if the lead is involved, ask the user (`to: ["user"]`).
- **The user decides.** Messages from `user` override agent requests.
