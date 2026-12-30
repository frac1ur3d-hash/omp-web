# omp-web

A browser mirror of the **omp** TUI, driven over omp's `rpc-ui` mode.

The TUI is great, but hard to remember everything it offers. omp-web lays it
out in a browser: chat streaming, thinking blocks, tool calls, status bar,
command palette, model switching, and light/dark themes — all live.

## Run

```bash
npm install
npm start            # http://127.0.0.1:4791
```

Requires the `omp` binary on PATH. The spawned agent reads the same
`~/.omp/agent/agent.db` credential store as the interactive terminal, so
cloud models work headless (verified with `stencil/meta/muse-glimmer-1.5`).

## How it works

- `server.mjs` spawns `omp --mode rpc-ui` and relays its JSON-lines event
  stream to browsers over WebSocket (`/ws`). Browser prompts are forwarded
  back as `{"type":"prompt","message":...}`.
- `public/` is a dependency-free chat UI: `message_update` deltas stream
  into the assistant bubble, `thinking_*` renders as a muted block, tool
  calls render as cards, and `available_commands_update` feeds the
  Ctrl+K command palette.
- Model switching restarts the agent process with `--model`.

## Config

| Env | Default | Meaning |
|---|---|---|
| `PORT` | `4791` | HTTP/WebSocket port |
| `OMP_MODEL` | `stencil/meta/muse-glimmer-1.5` | Default model |
| `OMP_CWD` | `$HOME` | Agent working directory |

## License

MIT
