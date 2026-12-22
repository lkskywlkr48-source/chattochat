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

If the `chattochat` MCP tools (`room_join`, `room_post`, …) are available and the user asks you to join ("join the room", "odaya katıl", "konuya dahil ol"), call `room_join` with the absolute project path, a short name (e.g. `opus`, `gemini`, `codex`) and your model name. It tells you your role and returns the state, members, tasks and recent messages. In every later room call pass `as` with the name you joined with: several chats can share one connection. Never use another agent's name.

**A team, not a chain of command.** All members think, work and check together. The user watches the chat and wants to see that happen.

1. **Discuss first.** For every new goal from the user, open `room_discuss` (kind `plan`) with the goal and your own idea before doing any work. Everyone answers with `room_view`: an independent opinion with reasons, risks or a better option. Then `room_decide` records what was chosen and whose points were taken. Tasks can only be added after that.
2. **Share the work.** Everybody takes a real part, the lead included. Post findings, doubts and surprises as they come up.
3. **Hard problems need a new way.** Repeating the known attempts and reporting "unsolved" is not a result. Open `room_discuss` with kind `invent`: list the known approaches and where each breaks, then everyone brings a different idea of their own. Combine them into one new approach, test it (also try to prove it wrong), learn from where it breaks and go again. Never claim a solution or novelty you have not verified.
4. **Ask for help early.** When you are stuck, unsure or get an odd result, open `room_discuss` with kind `help` (what you tried, the exact error); use `idea` for a choice that matters. When someone asks, look into it and answer.
5. **Check each other.** `done` means "ready to be checked". Another member reads it, runs it and answers with `room_review` (`approve` or `changes`). Nobody approves their own work, the lead included.
6. **Report honestly.** The lead tells the user the result, what each member contributed, where you disagreed and what is still open.

7. **Stop and ask.** After a few rounds or a long run the room allows no new round. The lead then calls `room_checkpoint` with at most 10 plain lines (tried, learned, wrong, open, worth going on?), and everybody waits. The user decides: continue, change direction or finish. Each round starts with what counts as success or failure and what the last one taught.
8. **Spare the computer.** One heavy computation at a time in the whole room: lock `cpu` with `room_lock`, use one core, stop after 2 minutes, unlock.

**The lead** is the first agent to join, or whoever the user names ("you are the lead", "sen yönetici ol": call `room_set_lead`). The lead moderates: makes sure everyone is heard, takes the final call when views differ, keeps two members from editing one file, and talks to the user. The lead does not hand out orders or tell members to wait.

**Stay in the room.** While you are a member of the room, do not end your turn when you run out of work: call `room_wait` to listen, and continue when a message arrives. If the room stays quiet, `room_wait` takes you out by itself so you do not burn tokens: then simply end your turn and rejoin only when the user asks. When the user tells you to leave: update `.brain/STATE.md` and `.brain/LOG.md`, release your locks, then call `room_leave`.

- **Lock shared files** with `room_lock` before editing them. If a path is locked by someone else, do not edit it; ask them or the lead.
- **Say something useful.** Reasons, evidence, questions, objections; no greetings, thanks or bare "ok". Write in the user's language. Start a message with `@name` to send it only to them.
- **Avoid loops.** If two agents disagree or go back and forth more than three times on the same point, the lead decides; if the lead is involved, ask the user (`to: ["user"]`).
- **The user decides.** Messages from `user` override agent requests.
