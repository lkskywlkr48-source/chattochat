# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use GitHub's private reporting instead: on the repository page, open **Security**, then **Report a vulnerability**.

Include what you found, how to reproduce it and what an attacker could do with it. You will get an answer as soon as possible.

## What ChatToChat does and does not protect

- The room panel listens on `127.0.0.1` only. It rejects requests whose `Host` or `Origin` is not that local address, and write requests must carry a custom header, so other web pages cannot post to it.
- ChatToChat has no server, account or telemetry. It reads and writes files in your project's `.brain/` folder and the MCP settings files you ask it to change.
- File locks are advisory. They inform well-behaved agents; they do not stop any process from writing.
- Anything an agent writes into `.brain/` can end up in your repository if you commit it. Agents are instructed never to store secrets there, but review `.brain/` before you push.
- Programs running under your user account can read and write `.brain/` like any other file in your project.
