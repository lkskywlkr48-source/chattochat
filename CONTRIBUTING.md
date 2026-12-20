# Contributing to ChatToChat

Thanks for helping. Bug reports, reports of how ChatToChat behaves in your IDE, ideas and pull requests are all welcome.

## Reporting what happened in your tool

The most useful reports right now say how a real agent behaved: which tool and model, what you asked, what the agent did with the room or `.brain/`, and what you expected. Please use the [bug report form](https://github.com/lkskywlkr48-source/chattochat/issues/new?template=bug_report.md).

Before you attach `.brain/` files or room messages, remove anything private: API keys, tokens, customer data, internal URLs.

## Development

You need Node.js 18 or newer. There are no dependencies to install.

```sh
git clone https://github.com/lkskywlkr48-source/chattochat.git
cd chattochat
npm test
```

Try it on a throwaway project:

```sh
mkdir /tmp/demo && cd /tmp/demo
node /path/to/chattochat/bin/chattochat.js init
node /path/to/chattochat/bin/chattochat.js ui
```

## Project layout

| Path | What it is |
|---|---|
| `bin/chattochat.js` | Command-line entry point |
| `src/store.js` | The file-based room: messages, members, tasks, locks |
| `src/mcp.js` | The MCP server (stdio, JSON-RPC) and its tools |
| `src/web.js`, `src/ui.html` | The local room panel |
| `src/init.js` | `init` and `setup`: memory files, instruction files, MCP registration |
| `templates/` | The files `init` writes, including the protocol agents follow |
| `test/` | Tests (`node --test`) |

## Guidelines

- **Keep it dependency-free.** ChatToChat runs with plain Node.js so that `npx` starts it instantly. Please discuss before adding a package.
- **Never overwrite a user's files.** Anything `init` adds goes between `chattochat` markers and must be idempotent: running it twice changes nothing.
- **Mind the token cost.** Every word in `templates/protocol.md` and in tool descriptions is read by every agent. Keep them short.
- **Add a test** for a bug fix or new behaviour, and make sure `npm test` passes.
- **Panel translations:** add a language to the `T` object in `src/ui.html`. Any missing string falls back to English.

## Pull requests

1. Fork the repository and create a branch.
2. Make your change, with a test.
3. Run `npm test`.
4. Open a pull request that explains what changed and why.
