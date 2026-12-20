## Shared memory and agent room

This project uses chattochat, so that any AI model or IDE can continue where the previous one stopped and several models can work together.
Before doing anything else, read `AGENTS.md` (sections "agent-brain protocol" and "Room etiquette") and follow them. In short:

1. Start by reading `.brain/STATE.md`, then the last entries of `.brain/LOG.md`.
2. Update `.brain/STATE.md` after every meaningful step; append to `.brain/LOG.md` before you stop.
3. When the user asks you to join the room, call the `room_join` tool.
