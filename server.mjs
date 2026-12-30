// omp-web bridge: spawns `omp --mode rpc-ui`, relays JSON-lines events
// to browsers over WebSocket, forwards prompts back to the agent.
//
// Protocol (probed 2026-12-29):
//   -> omp:  {"type":"prompt","message":"..."}            (one line)
//   <- omp:  ready, response, agent_start, turn_start,
//            message_start / message_update / message_end,
//            turn_end, tool events, extension_ui_request...
//   message_update.assistantMessageEvent.type:
//     text_start | text_delta(delta) | text_end(content)
//     thinking_*  | toolcall_*  (see UI handling)
//   turn_end.message.content[]: text / thinking blocks
//
// Auth: the spawned process reads the same ~/.omp/agent/agent.db
// credential store as the interactive TUI, so cloud models work
// headless (verified with stencil/meta/muse-glimmer-1.5).

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { WebSocketServer } from "ws";

const PORT = process.env.PORT || 4791;
const DEFAULT_MODEL = process.env.OMP_MODEL || "stencil/meta/muse-glimmer-1.5";
const CWD = process.env.OMP_CWD || process.env.HOME || process.cwd();

let child = null;
let buffer = "";
const clients = new Set();
let starting = null;

function broadcast(obj) {
  const raw = JSON.stringify(obj);
  for (const ws of clients) {
    if (ws.readyState === ws.OPEN) ws.send(raw);
  }
}

function startOmp(model) {
  if (child) return Promise.resolve();
  if (starting) return starting;
  starting = new Promise((resolve, reject) => {
    child = spawn("omp", ["--mode", "rpc-ui", "--model", model, "--cwd", CWD], {
      cwd: CWD,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        try {
          broadcast(JSON.parse(line));
        } catch {
          /* ignore non-JSON noise */
        }
      }
    });
    child.stderr.on("data", (d) => {
      const text = String(d).trim();
      if (text) broadcast({ type: "server_log", text });
    });
    child.on("error", (err) => {
      broadcast({ type: "server_error", text: String(err.message || err) });
      child = null;
      starting = null;
      reject(err);
    });
    child.on("exit", (code) => {
      broadcast({ type: "server_exit", code });
      child = null;
      starting = null;
    });
    // Resolve shortly after spawn; the UI shows "connecting" until the
    // first ready event arrives, so prompts don't race the handshake.
    setTimeout(resolve, 800);
  });
  return starting;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost`);
  if (url.pathname === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, childRunning: Boolean(child) }));
    return;
  }
  const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  try {
    const data = await readFile(join(import.meta.dirname, "public", file));
    res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream" });
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end("not found");
  }
});

const wss = new WebSocketServer({ server, path: "/ws" });
wss.on("connection", async (ws) => {
  clients.add(ws);
  try {
    await startOmp(DEFAULT_MODEL);
  } catch {
    /* spawn failed; server_error already broadcast */
  }
  ws.send(JSON.stringify({ type: "hello", model: DEFAULT_MODEL, cwd: CWD }));
  ws.on("message", (data) => {
    let msg;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    if (msg.type === "prompt" && child?.stdin.writable) {
      child.stdin.write(JSON.stringify({ type: "prompt", message: msg.message }) + "\n");
    } else if (msg.type === "set_model") {
      // Restart the agent with a new model. In-flight turn is lost;
      // acceptable for a dev mirror and surfaced in the UI.
      if (child) child.kill();
      child = null;
      starting = null;
      startOmp(msg.model).catch(() => {});
    }
  });
  ws.on("close", () => clients.delete(ws));
});

server.listen(PORT, () => {
  console.log(`omp-web on http://127.0.0.1:${PORT} (model: ${DEFAULT_MODEL}, cwd: ${CWD})`);
});
