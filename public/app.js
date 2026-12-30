"use strict";
// omp web mirror client — renders rpc-ui events as a chat UI.

const $ = (id) => document.getElementById(id);
const chat = $("chat"), input = $("input"), statusEl = $("status"), metaEl = $("meta");
const emptyEl = $("empty");
let socket = null;
let currentAssistant = null; // active assistant message element
let currentThinking = null;
let currentTools = new Map(); // toolCallId -> element
let running = false;
let commands = [];

function setStatus(text, state) {
  statusEl.innerHTML = `<span class="dot ${state || ""}"></span> ${text}`;
}
function scroll() { chat.parentElement.scrollTop = chat.parentElement.scrollHeight; }
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
// Minimal markdown: code fences, inline code, bold. Safe (escapes first).
function renderMd(text) {
  const blocks = [];
  let html = esc(text);
  html = html.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, _lang, code) => {
    blocks.push(`<pre><code>${code.replace(/\n$/, "")}</code></pre>`);
    return `\u0001${blocks.length - 1}\u0002`;
  });
  html = html.replace(/`([^`]+)`/g, "<code>$1</code>")
             .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/\u0001(\d+)\u0002/g, (_, i) => blocks[Number(i)]);
  return html;
}

function addUserMessage(text) {
  emptyEl.style.display = "none";
  const el = document.createElement("div");
  el.className = "msg user";
  el.innerHTML = `<div class="who">you</div><div class="body">${esc(text)}</div>`;
  chat.appendChild(el);
  scroll();
}
function ensureAssistant() {
  if (currentAssistant) return currentAssistant;
  const el = document.createElement("div");
  el.className = "msg assistant";
  el.innerHTML = `<div class="who">omp</div><div class="body"></div>`;
  chat.appendChild(el);
  currentAssistant = el;
  currentThinking = null;
  currentTools = new Map();
  scroll();
  return el;
}
function getBody(el) { return el.querySelector(".body"); }

function handleEvent(d) {
  switch (d.type) {
    case "hello":
      setStatus(`connected · ${d.model} · ${d.cwd}`, "ok");
      metaEl.textContent = d.model;
      break;
    case "ready":
      setStatus("ready", "ok");
      break;
    case "available_commands_update":
      if (Array.isArray(d.commands)) commands = d.commands;
      break;
    case "agent_start":
      running = true;
      setStatus("working…", "");
      break;
    case "turn_start":
      currentAssistant = null;
      break;
    case "message_start":
      if (d.message?.role === "assistant") ensureAssistant();
      break;
    case "message_update": {
      const ev = d.assistantMessageEvent || {};
      const el = ensureAssistant();
      if (ev.type === "text_delta") {
        const body = getBody(el);
        body.dataset.raw = (body.dataset.raw || "") + (ev.delta || "");
        body.innerHTML = renderMd(body.dataset.raw);
      } else if (ev.type === "thinking_delta" || ev.type === "thinking_start") {
        if (!currentThinking) {
          currentThinking = document.createElement("div");
          currentThinking.className = "thinking";
          el.insertBefore(currentThinking, getBody(el));
        }
        if (ev.type === "thinking_delta") currentThinking.textContent += (ev.delta || "");
      } else if (ev.type === "toolcall_start" || ev.type === "tool_call_start") {
        const id = ev.toolCallId || ev.id || Math.random().toString(36).slice(2);
        if (!currentTools.has(id)) {
          const t = document.createElement("div");
          t.className = "tool";
          t.innerHTML = `<span class="tname">${esc(ev.toolName || ev.name || "tool")}</span>`;
          el.insertBefore(t, getBody(el));
          currentTools.set(id, t);
        }
      } else if (ev.type === "toolcall_end" || ev.type === "tool_call_end") {
        const id = ev.toolCallId || ev.id;
        const t = currentTools.get(id);
        if (t) t.classList.add("done");
      }
      scroll();
      break;
    }
    case "message_end":
      if (d.message?.role === "assistant") currentAssistant = null;
      break;
    case "turn_end": {
      running = false;
      setStatus("idle", "ok");
      if (d.message?.stopReason === "error") {
        const el = ensureAssistant();
        getBody(el).innerHTML += `\n\n<div class="error">${esc(d.message.errorMessage || "turn error")}</div>`;
        currentAssistant = null;
      }
      break;
    }
    case "server_exit":
      setStatus(`agent exited (${d.code}) — reconnecting…`, "bad");
      currentAssistant = null;
      break;
    case "server_error":
    case "server_log":
      setStatus(`agent: ${String(d.text || "").slice(0, 120)}`, "bad");
      break;
    default:
      break; // response, advisor_cost_changed, extension_ui_request, etc.
  }
}

function connect() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  socket = new WebSocket(`${proto}://${location.host}/ws`);
  socket.onopen = () => setStatus("connected", "ok");
  socket.onclose = () => {
    setStatus("disconnected — retrying in 2s…", "bad");
    setTimeout(connect, 2000);
  };
  socket.onmessage = (e) => {
    try { handleEvent(JSON.parse(e.data)); } catch { /* ignore */ }
  };
}

$("form").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text || !socket || socket.readyState !== WebSocket.OPEN) return;
  addUserMessage(text);
  socket.send(JSON.stringify({ type: "prompt", message: text }));
  input.value = "";
  autoResize();
});
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    $("form").requestSubmit();
  }
});
function autoResize() {
  input.style.height = "auto";
  input.style.height = Math.min(160, input.scrollHeight) + "px";
}
input.addEventListener("input", autoResize);
input.focus();

$("modelSelect").addEventListener("change", (e) => {
  socket?.send(JSON.stringify({ type: "set_model", model: e.target.value }));
  setStatus(`restarting agent on ${e.target.value}…`, "");
});

$("themeBtn").addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "light" ? "" : "light";
  if (next) document.documentElement.dataset.theme = next;
  else document.documentElement.removeAttribute("data-theme");
  localStorage.setItem("omp-web-theme", next);
});
if (localStorage.getItem("omp-web-theme") === "light") {
  document.documentElement.dataset.theme = "light";
}

// Command palette
const palette = $("palette"), paletteInput = $("paletteInput"), paletteList = $("paletteList");
function openPalette() {
  palette.hidden = false;
  paletteInput.value = "";
  renderPalette("");
  paletteInput.focus();
}
function closePalette() { palette.hidden = true; }
function renderPalette(filter) {
  const items = commands.filter((c) =>
    !filter || (c.name || "").toLowerCase().includes(filter.toLowerCase())
  );
  paletteList.innerHTML = items.map((c) =>
    `<li data-name="${esc(c.name || "")}"><span class="pname">/${esc(c.name || "")}</span> <span class="pdesc">${esc(c.description || "")}</span></li>`
  ).join("");
  paletteList.querySelectorAll("li").forEach((li) =>
    li.addEventListener("click", () => {
      closePalette();
      input.value = "/" + li.dataset.name + " ";
      input.focus();
    })
  );
}
paletteInput.addEventListener("input", () => renderPalette(paletteInput.value));
$("paletteBtn").addEventListener("click", openPalette);
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    palette.hidden ? openPalette() : closePalette();
  }
  if (e.key === "Escape" && !palette.hidden) closePalette();
});
palette.addEventListener("click", (e) => { if (e.target === palette) closePalette(); });

connect();
