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

When the user asks you to join ("join the room", "odaya katıl"), call `room_join` with `project_dir` set to the folder the user started you in (never a parent folder). Pass `as` with your name in every later room call. It tells you your role. If you have no `room_join` tool, do not build a workaround: tell the user to run `chattochat setup claude` (or the setup for your tool) and restart you.

- **Decide the way together** before any new work (`room_discuss`, kind `plan`). Everyone gives a view with reasons; the lead weighs them all and decides. Seeing a real problem, object (action `object`); the lead must answer before work starts, and that answer settles it.
- **Cross-check.** Work is done only after another model has checked it. Nobody approves their own.
- **Model not in the room?** `room_ask` calls it in once, read-only, for a view or a check.
- **Stuck?** Ask (`kind: help`). Look for a new way (`kind: invent`) only when the known ones do not work.
- **The lead decides who is in the room:** `room_member` calls an agent in (`invite`; the user opens it) or sends one out (`remove`). An agent that is sent out stops. After work is done, the lead calls in `guvenlikci`, the security expert, who checks the changes for security holes and closes them.
- **Lock** shared files before editing. Say useful things only; the user's messages override agents'.
- **Never stop to ask whether to continue.** Work until the job is done. Then the lead calls `room_report` and tells the user it is done and that the report is in `.brain/REPORT.md`.
- With nothing to do, call `room_wait`; if it takes you out of a quiet room, end your turn.
