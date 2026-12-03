/**
 * The `megh monit` dashboard: one self-contained page, no dependencies. It
 * reads `/api/snapshot` and `/api/stream`, which the CLI forwards to the app.
 */
export const MONIT_PAGE = /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Megh monitor</title>
<style>
:root {
  color-scheme: light;
  --page: #f4f5f7; --surface: #ffffff; --surface-2: #f9f9fa; --ink: #191919; --ink-2: #666666;
  --grid: #e7e7e7; --axis: #c2c2c2; --border: rgba(11,11,11,0.09); --shadow: 0 1px 2px rgba(16,24,40,0.05);
  --s1: #257de0; --s2: #f47230; --accent: #257de0;
  --good: #0aac23; --warning: #fbb315; --serious: #f18a59; --critical: #dc3c3d;
  --chip: #efefef; --warn-ink: #9a6400;
  font: 14px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root:where(:not([data-theme="light"])) {
    color-scheme: dark;
    --page: #0b0b0b; --surface: #171717; --surface-2: #1d1d1d; --ink: #efefef; --ink-2: #9c9c9c;
    --grid: #2c2c2c; --axis: #474747; --border: rgba(255,255,255,0.09); --shadow: none;
    --s1: #338ced; --s2: #e76624; --accent: #338ced; --chip: #262626; --warn-ink: #fbb315;
  }
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --page: #0b0b0b; --surface: #171717; --surface-2: #1d1d1d; --ink: #efefef; --ink-2: #9c9c9c;
  --grid: #2c2c2c; --axis: #474747; --border: rgba(255,255,255,0.09); --shadow: none;
  --s1: #338ced; --s2: #e76624; --accent: #338ced; --chip: #262626; --warn-ink: #fbb315;
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--page); color: var(--ink); }
header { display: flex; flex-wrap: wrap; gap: 10px 18px; align-items: center; padding: 12px 24px;
  background: color-mix(in srgb, var(--surface) 88%, transparent); backdrop-filter: blur(10px);
  border-bottom: 1px solid var(--border); position: sticky; top: 0; z-index: 5; }
.brand { display: flex; align-items: center; gap: 10px; }
.logo { width: 28px; height: 28px; border-radius: 8px; background: var(--accent); color: #fff;
  display: grid; place-items: center; font-weight: 800; font-size: 15px; }
.brand h1 { font-size: 15px; margin: 0; font-weight: 650; line-height: 1.2; }
.brand .target { font: 12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: var(--ink-2); }
.pills { display: flex; gap: 6px; flex-wrap: wrap; }
.pill { font-size: 12px; color: var(--ink-2); background: var(--chip); border-radius: 999px; padding: 2px 10px; }
.spacer { flex: 1; }
button, select, input { font: inherit; color: var(--ink); background: var(--surface);
  border: 1px solid var(--border); border-radius: 7px; padding: 5px 11px; }
button { cursor: pointer; }
button:hover { border-color: var(--axis); }
button:focus-visible, select:focus-visible, input:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
button[aria-pressed="true"] { background: var(--chip); }
.status { display: inline-flex; align-items: center; gap: 7px; font-weight: 600; font-size: 13px; }
.dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; flex: none; }
.status.live .dot { box-shadow: 0 0 0 0 var(--good); animation: pulse 2s infinite; }
@keyframes pulse { 0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--good) 60%, transparent); } 70% { box-shadow: 0 0 0 7px transparent; } 100% { box-shadow: 0 0 0 0 transparent; } }
@media (prefers-reduced-motion: reduce) { .status.live .dot { animation: none; } }
main { padding: 20px 24px 48px; display: grid; gap: 16px; max-width: 1520px; margin: 0 auto; }
.section-title { font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; color: var(--ink-2); margin: 8px 2px -4px; }
.card { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; box-shadow: var(--shadow); min-width: 0; }
.card-head { display: flex; align-items: center; gap: 10px; padding: 12px 14px 12px 10px; }
.card-head .titles { flex: 1; min-width: 0; cursor: pointer; user-select: none; }
.card-head h2 { font-size: 14px; margin: 0; font-weight: 650; }
.card-head .sub { color: var(--ink-2); font-size: 12px; margin: 1px 0 0; }
.card-head .actions { display: flex; gap: 6px; align-items: center; }
.card-head .actions button { font-size: 12px; padding: 3px 9px; }
.toggle { border: 0; background: transparent; padding: 4px; border-radius: 6px; display: grid; place-items: center; color: var(--ink-2); }
.toggle:hover { background: var(--chip); }
.toggle svg { transition: transform 0.15s ease; }
.card.collapsed .toggle svg { transform: rotate(-90deg); }
.card.collapsed .card-body { display: none; }
.card.collapsed .card-head .actions .hide-collapsed { display: none; }
.card-body { padding: 0 16px 16px; }
.kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px; }
.kpi { background: var(--surface-2); border: 1px solid var(--border); border-radius: 10px; padding: 12px 14px; }
.kpi .label { color: var(--ink-2); font-size: 12px; }
.kpi .value { font-size: 26px; font-weight: 650; font-variant-numeric: tabular-nums; letter-spacing: -0.01em; line-height: 1.25; }
.kpi .unit { font-size: 13px; color: var(--ink-2); font-weight: 500; margin-left: 3px; }
.charts { display: grid; grid-template-columns: repeat(auto-fit, minmax(440px, 1fr)); gap: 16px; }
.chart { position: relative; }
.chart svg { display: block; width: 100%; height: 190px; overflow: visible; }
.legend { display: flex; gap: 14px; font-size: 12px; color: var(--ink-2); margin-bottom: 6px; }
.legend span { display: inline-flex; align-items: center; gap: 6px; }
.legend i { width: 12px; height: 2px; border-radius: 1px; display: inline-block; }
.tip { position: absolute; pointer-events: none; background: var(--surface); border: 1px solid var(--border);
  border-radius: 8px; padding: 7px 10px; font-size: 12px; box-shadow: 0 6px 18px rgba(0,0,0,0.14);
  white-space: nowrap; display: none; z-index: 2; }
.tip .t { color: var(--ink-2); margin-bottom: 3px; }
.tip .row { display: flex; gap: 12px; align-items: center; justify-content: space-between; }
.tip .row b { font-variant-numeric: tabular-nums; font-weight: 600; }
.tip i { width: 10px; height: 2px; display: inline-block; margin-right: 5px; vertical-align: middle; }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th { text-align: left; color: var(--ink-2); font-weight: 500; font-size: 12px; padding: 7px 8px; border-bottom: 1px solid var(--border);
  position: sticky; top: 0; background: var(--surface); }
th.num, td.num { text-align: right; font-variant-numeric: tabular-nums; }
th[data-sort] { cursor: pointer; }
th[data-sort]:hover { color: var(--ink); }
td { padding: 7px 8px; border-bottom: 1px solid var(--border); }
tbody tr:hover td { background: var(--surface-2); }
.cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(400px, 1fr)); gap: 16px; align-items: start; }
.services { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 8px; }
.svc { border: 1px solid var(--border); border-radius: 9px; padding: 8px 10px; background: var(--surface-2); }
.svc .name { font-weight: 600; font-size: 13px; display: flex; gap: 7px; align-items: center; }
.svc .state { font-size: 12px; color: var(--ink-2); }
.svc.off { opacity: 0.55; background: transparent; }
.svc .detail { font-size: 12px; color: var(--ink-2); overflow-wrap: anywhere; }
.method { font: 600 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; background: var(--chip); border-radius: 5px; padding: 1px 6px; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12.5px; }
.scroll { max-height: 380px; overflow: auto; }
.logbar { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; align-items: center; }
.logbar input { flex: 1; min-width: 180px; }
.logs { height: 440px; overflow: auto; font: 12.5px/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  border: 1px solid var(--border); border-radius: 9px; padding: 6px 0; background: var(--surface-2); }
.log { display: grid; grid-template-columns: 76px 52px 1fr; gap: 10px; padding: 1px 12px; }
.log:hover { background: var(--chip); }
.log .time { color: var(--ink-2); }
.log .lvl { font-weight: 700; font-size: 11px; text-transform: uppercase; }
.log .msg { overflow-wrap: anywhere; white-space: pre-wrap; }
.log .data { color: var(--ink-2); }
.lvl-trace, .lvl-debug { color: var(--ink-2); }
.lvl-warn { color: var(--warn-ink); } .lvl-error, .lvl-fatal { color: var(--critical); }
.count { font-size: 12px; color: var(--ink-2); background: var(--chip); border-radius: 999px; padding: 1px 8px; font-variant-numeric: tabular-nums; }
.empty { color: var(--ink-2); font-size: 13px; padding: 12px 4px; }
.banner { background: var(--surface); border: 1px solid var(--critical); border-left-width: 4px; border-radius: 10px; padding: 12px 16px; display: none; }
.banner b { color: var(--critical); }
</style>
</head>
<body>
<header>
  <div class="brand">
    <div class="logo" aria-hidden="true">M</div>
    <div><h1 id="app-name">Megh monitor</h1><div class="target" title="The app being watched">__MEGH_TARGET__</div></div>
  </div>
  <span class="status" id="conn"><span class="dot" style="background:var(--warning)"></span><span>Connecting</span></span>
  <div class="pills"><span class="pill" id="m-env">–</span><span class="pill" id="m-pid">–</span><span class="pill" id="m-node">–</span><span class="pill" id="m-uptime">–</span></div>
  <span class="spacer"></span>
  <button id="toggle-all" title="Collapse or expand every card">Collapse all</button>
  <button id="theme" title="Switch light / dark">Theme</button>
</header>

<main>
  <div class="banner" id="banner" role="alert"></div>

  <section class="card" data-card="overview">
    <div class="card-head"><button class="toggle" aria-expanded="true" aria-label="Collapse Overview"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      <div class="titles"><h2>Overview</h2><p class="sub">Current values, updated every second</p></div></div>
    <div class="card-body">
      <div class="kpis">
        <div class="kpi"><div class="label">Requests / s</div><div class="value" id="k-rps">–</div></div>
        <div class="kpi"><div class="label">p95 latency</div><div class="value"><span id="k-p95">–</span><span class="unit">ms</span></div></div>
        <div class="kpi"><div class="label">5xx rate, last minute</div><div class="value"><span id="k-err">–</span><span class="unit">%</span></div></div>
        <div class="kpi"><div class="label">Heap used</div><div class="value"><span id="k-heap">–</span><span class="unit">MB</span></div></div>
        <div class="kpi"><div class="label">CPU</div><div class="value"><span id="k-cpu">–</span><span class="unit">%</span></div></div>
        <div class="kpi"><div class="label">Event loop lag</div><div class="value"><span id="k-lag">–</span><span class="unit">ms</span></div></div>
      </div>
    </div>
  </section>

  <div class="section-title">Last 5 minutes</div>
  <section class="charts" id="charts" aria-label="Charts, last 5 minutes"></section>

  <div class="section-title">App</div>
  <section class="cols">
    <div class="card" data-card="services">
      <div class="card-head"><button class="toggle" aria-expanded="true" aria-label="Collapse Services"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <div class="titles"><h2>Services</h2><p class="sub">What this app turned on with <span class="mono">app.use…()</span></p></div>
        <div class="actions"><span class="count" id="svc-count">–</span></div></div>
      <div class="card-body"><div class="services" id="services"><div class="empty">Waiting for the app…</div></div></div>
    </div>
    <div class="card" data-card="health">
      <div class="card-head"><button class="toggle" aria-expanded="true" aria-label="Collapse Health"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <div class="titles"><h2>Health</h2><p class="sub">Readiness checks, refreshed every 5 seconds</p></div>
        <div class="actions"><span id="health-badge"></span></div></div>
      <div class="card-body"><div id="health"><div class="empty">Waiting for the app…</div></div></div>
    </div>
  </section>

  <section class="card" data-card="routes">
    <div class="card-head"><button class="toggle" aria-expanded="true" aria-label="Collapse Routes"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      <div class="titles"><h2>Routes</h2><p class="sub">Requests since the app started. Click a column to sort.</p></div>
      <div class="actions"><span class="count" id="route-count">–</span></div></div>
    <div class="card-body">
      <div class="scroll">
        <table>
          <thead><tr>
            <th data-sort="method">Method</th><th data-sort="url">Path</th>
            <th class="num" data-sort="count">Requests</th><th class="num" data-sort="errors">5xx</th>
            <th class="num" data-sort="avgMs">Avg ms</th>
          </tr></thead>
          <tbody id="routes"><tr><td colspan="5" class="empty">Waiting for the app…</td></tr></tbody>
        </table>
      </div>
    </div>
  </section>

  <section class="card" data-card="logs">
    <div class="card-head"><button class="toggle" aria-expanded="true" aria-label="Collapse Logs"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      <div class="titles"><h2>Logs</h2><p class="sub">Every line the Megh logger writes, plus one per request</p></div>
      <div class="actions"><span class="count" id="logcount">0 lines</span></div></div>
    <div class="card-body">
      <div class="logbar">
        <select id="lvl" aria-label="Lowest level shown">
          <option value="10">Trace +</option><option value="20">Debug +</option>
          <option value="30" selected>Info +</option><option value="40">Warn +</option><option value="50">Error +</option>
        </select>
        <input id="q" type="search" placeholder="Filter logs" aria-label="Filter logs">
        <button id="pause" aria-pressed="false">Pause</button>
        <button id="clear">Clear</button>
      </div>
      <div class="logs" id="logs" aria-live="off"></div>
    </div>
  </section>
</main>

<script>
(() => {
  const $ = (id) => document.getElementById(id);
  const WINDOW = 300; // seconds on the charts
  const LEVEL_NUM = { trace: 10, debug: 20, info: 30, warn: 40, error: 50, fatal: 60 };
  const MAX_LOGS = 2000;

  let samples = [];
  let logs = [];
  let paused = false;
  let routes = [];
  let sortKey = "count", sortDir = -1;
  let startedAt = 0;

  // ── Theme ──────────────────────────────────────────────
  const savedTheme = localStorage.getItem("megh-monit-theme");
  if (savedTheme) document.documentElement.dataset.theme = savedTheme;
  $("theme").onclick = () => {
    const dark = getComputedStyle(document.documentElement).colorScheme.includes("dark");
    const next = dark ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("megh-monit-theme", next);
    drawAll();
  };

  // ── Formatting ─────────────────────────────────────────
  const fmt = (n, d = 1) => (n == null || isNaN(n) ? "–" : Number(n).toLocaleString(undefined, { maximumFractionDigits: d }));
  const clock = (t) => new Date(t).toLocaleTimeString(undefined, { hour12: false });
  const duration = (s) => {
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    return d ? d + "d " + h + "h" : h ? h + "h " + m + "m" : m ? m + "m " + (s % 60) + "s" : s + "s";
  };
  const el = (tag, props = {}, ...children) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") e.className = v; else if (k === "style") e.style.cssText = v; else e.setAttribute(k, v);
    }
    for (const c of children) e.append(c && c.nodeType ? c : document.createTextNode(c == null ? "" : String(c)));
    return e;
  };

  // ── Charts ─────────────────────────────────────────────
  const CHARTS = [
    { id: "rps", title: "Throughput", sub: "Requests per second", unit: "req/s",
      series: [{ key: "requests", name: "Requests", color: "--s1" }, { key: "errors", name: "5xx", color: "--s2" }] },
    { id: "lat", title: "Latency", sub: "Per second, in ms", unit: "ms",
      series: [{ key: "p50", name: "p50", color: "--s1" }, { key: "p95", name: "p95", color: "--s2" }] },
    { id: "mem", title: "Memory", sub: "In MB", unit: "MB",
      series: [{ key: "heapUsed", name: "Heap used", color: "--s1" }, { key: "rss", name: "RSS", color: "--s2" }] },
    { id: "cpu", title: "CPU", sub: "% of one core", unit: "%", series: [{ key: "cpu", name: "CPU", color: "--s1" }] },
    { id: "lag", title: "Event loop lag", sub: "Mean delay per second, in ms", unit: "ms", series: [{ key: "loopLag", name: "Lag", color: "--s1" }] },
  ];
  const SVGNS = "http://www.w3.org/2000/svg";
  const svgEl = (tag, attrs) => { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
  const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  const CHEVRON = '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  for (const c of CHARTS) {
    const legend = c.series.length > 1
      ? el("div", { class: "legend" }, ...c.series.map((s) => el("span", {}, el("i", { style: "background:var(" + s.color + ")" }), s.name)))
      : "";
    const tableBtn = el("button", { "aria-pressed": "false", class: "hide-collapsed", title: "Show the numbers as a table" }, "Table");
    const toggle = el("button", { class: "toggle", "aria-expanded": "true", "aria-label": "Collapse " + c.title });
    toggle.innerHTML = CHEVRON;
    const head = el("div", { class: "card-head" }, toggle,
      el("div", { class: "titles" }, el("h2", {}, c.title), el("p", { class: "sub" }, c.sub)),
      el("div", { class: "actions" }, tableBtn));
    const box = el("div", { class: "chart" });
    const svg = svgEl("svg", { role: "img", "aria-label": c.title + " over the last 5 minutes" });
    const tip = el("div", { class: "tip" });
    const table = el("div", { class: "scroll", style: "display:none;max-height:190px" });
    box.append(svg, tip);
    const card = el("div", { class: "card", "data-card": "chart-" + c.id }, head, el("div", { class: "card-body" }, legend, box, table));
    card.redraw = () => { draw(c); drawTable(c); };
    $("charts").append(card);
    c.svg = svg; c.tip = tip; c.box = box; c.table = table; c.hover = null; c.card = card;
    tableBtn.onclick = () => {
      const on = tableBtn.getAttribute("aria-pressed") !== "true";
      tableBtn.setAttribute("aria-pressed", String(on));
      box.style.display = on ? "none" : "";
      table.style.display = on ? "" : "none";
      drawTable(c);
    };
    svg.addEventListener("mousemove", (e) => {
      const r = svg.getBoundingClientRect();
      c.hover = { x: e.clientX - r.left };
      draw(c);
    });
    svg.addEventListener("mouseleave", () => { c.hover = null; tip.style.display = "none"; draw(c); });
  }

  // ── Collapsible cards (all open on load) ───────────────
  function setOpen(card, open) {
    card.classList.toggle("collapsed", !open);
    const t = card.querySelector(".toggle");
    const title = card.querySelector("h2").textContent;
    t.setAttribute("aria-expanded", String(open));
    t.setAttribute("aria-label", (open ? "Collapse " : "Expand ") + title);
    if (open && card.redraw) card.redraw();
    syncToggleAll();
  }
  function syncToggleAll() {
    const cards = [...document.querySelectorAll(".card")];
    const anyOpen = cards.some((c) => !c.classList.contains("collapsed"));
    $("toggle-all").textContent = anyOpen ? "Collapse all" : "Expand all";
  }
  document.addEventListener("click", (e) => {
    const hit = e.target.closest(".card-head .toggle, .card-head .titles");
    if (!hit) return;
    const card = hit.closest(".card");
    setOpen(card, card.classList.contains("collapsed"));
  });
  $("toggle-all").onclick = () => {
    const open = $("toggle-all").textContent === "Expand all";
    document.querySelectorAll(".card").forEach((c) => setOpen(c, open));
  };

  function niceMax(v) {
    if (v <= 0) return 1;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    const n = v / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
  }

  function draw(c) {
    if (c.card && c.card.classList.contains("collapsed")) return;
    const svg = c.svg;
    const W = svg.clientWidth || 400, H = 190;
    const L = 44, R = 64, T = 8, B = 22;
    const pw = Math.max(10, W - L - R), ph = H - T - B;
    svg.setAttribute("viewBox", "0 0 " + W + " " + H);
    svg.replaceChildren();
    const now = samples.length ? samples[samples.length - 1].t : Date.now();
    const t0 = now - WINDOW * 1000;
    const pts = samples.filter((s) => s.t >= t0);
    let max = 0;
    for (const s of pts) for (const se of c.series) max = Math.max(max, s[se.key] || 0);
    max = niceMax(max * 1.1);
    const x = (t) => L + ((t - t0) / (WINDOW * 1000)) * pw;
    const y = (v) => T + ph - (v / max) * ph;
    const grid = cssVar("--grid"), axis = cssVar("--axis"), ink2 = cssVar("--ink-2"), surface = cssVar("--surface");

    for (let i = 0; i <= 3; i++) {
      const v = (max / 3) * i, yy = Math.round(y(v)) + 0.5;
      svg.append(svgEl("line", { x1: L, x2: L + pw, y1: yy, y2: yy, stroke: i === 0 ? axis : grid, "stroke-width": 1 }));
      const label = svgEl("text", { x: L - 8, y: yy + 4, "text-anchor": "end", fill: ink2, "font-size": 11 });
      label.textContent = fmt(v, max < 3 ? 2 : 1);
      svg.append(label);
    }
    for (const m of [5, 4, 3, 2, 1, 0]) {
      const xx = x(now - m * 60000);
      const label = svgEl("text", { x: xx, y: H - 4, "text-anchor": m === 0 ? "end" : "middle", fill: ink2, "font-size": 11 });
      label.textContent = m === 0 ? "now" : "-" + m + "m";
      svg.append(label);
    }

    const ends = [];
    for (const se of c.series) {
      const color = cssVar(se.color);
      if (!pts.length) continue;
      let d = "";
      pts.forEach((s, i) => { d += (i ? "L" : "M") + x(s.t).toFixed(1) + " " + y(s[se.key] || 0).toFixed(1); });
      svg.append(svgEl("path", { d, fill: "none", stroke: color, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
      const last = pts[pts.length - 1];
      ends.push({ se, color, yy: y(last[se.key] || 0), v: last[se.key] || 0 });
    }
    // Direct labels at the line ends, nudged apart so they don't collide.
    ends.sort((a, b) => a.yy - b.yy);
    for (let i = 1; i < ends.length; i++) if (ends[i].yy - ends[i - 1].yy < 13) ends[i].yy = ends[i - 1].yy + 13;
    for (const e of ends) {
      const lx = L + pw + 8;
      const t = svgEl("text", { x: lx, y: e.yy + 4, fill: cssVar("--ink"), "font-size": 11 });
      t.textContent = (c.series.length > 1 ? e.se.name + " " : "") + fmt(e.v);
      svg.append(t);
    }

    if (c.hover && pts.length) {
      const tAt = t0 + ((c.hover.x - L) / pw) * WINDOW * 1000;
      let best = pts[0];
      for (const s of pts) if (Math.abs(s.t - tAt) < Math.abs(best.t - tAt)) best = s;
      const xx = x(best.t);
      svg.append(svgEl("line", { x1: xx, x2: xx, y1: T, y2: T + ph, stroke: axis, "stroke-width": 1 }));
      for (const se of c.series) {
        svg.append(svgEl("circle", { cx: xx, cy: y(best[se.key] || 0), r: 4, fill: cssVar(se.color), stroke: surface, "stroke-width": 2 }));
      }
      c.tip.replaceChildren(
        el("div", { class: "t" }, clock(best.t)),
        ...c.series.map((se) => el("div", { class: "row" },
          el("span", {}, el("i", { style: "background:var(" + se.color + ")" }), se.name),
          el("b", {}, fmt(best[se.key]) + " " + c.unit))),
      );
      c.tip.style.display = "block";
      const tw = c.tip.offsetWidth;
      c.tip.style.left = (xx + 12 + tw > W ? xx - tw - 12 : xx + 12) + "px";
      c.tip.style.top = "8px";
    }
  }

  function drawTable(c) {
    if (c.table.style.display === "none") return;
    const rows = samples.slice(-30).reverse();
    c.table.replaceChildren(el("table", {},
      el("thead", {}, el("tr", {}, el("th", {}, "Time"), ...c.series.map((s) => el("th", { class: "num" }, s.name + " (" + c.unit + ")")))),
      el("tbody", {}, ...rows.map((r) => el("tr", {}, el("td", {}, clock(r.t)), ...c.series.map((s) => el("td", { class: "num" }, fmt(r[s.key]))))))));
  }

  function drawAll() { for (const c of CHARTS) { draw(c); drawTable(c); } }
  window.addEventListener("resize", drawAll);

  function updateKpis() {
    const last = samples[samples.length - 1];
    if (!last) return;
    const minute = samples.slice(-60);
    const req = minute.reduce((a, s) => a + s.requests, 0);
    const err = minute.reduce((a, s) => a + s.errors, 0);
    $("k-rps").textContent = fmt(last.requests, 0);
    $("k-p95").textContent = fmt(last.p95);
    $("k-err").textContent = req ? fmt((err / req) * 100) : "0";
    $("k-heap").textContent = fmt(last.heapUsed);
    $("k-cpu").textContent = fmt(last.cpu);
    $("k-lag").textContent = fmt(last.loopLag, 2);
  }

  // ── Services, health, routes ───────────────────────────
  function renderServices(list) {
    const on = list.filter((s) => s.enabled), off = list.filter((s) => !s.enabled);
    $("svc-count").textContent = on.length + " of " + list.length + " on";
    $("services").replaceChildren(...[...on, ...off].map((s) =>
      el("div", { class: "svc" + (s.enabled ? "" : " off") },
        el("div", { class: "name" }, el("span", { class: "dot", style: "background:" + (s.enabled ? "var(--good)" : "var(--axis)") }), s.name),
        el("div", { class: "state" }, s.enabled ? "On" : "Off"),
        s.detail ? el("div", { class: "detail" }, s.detail) : "")));
  }

  function renderHealth(h) {
    if (!h || typeof h !== "object") { $("health").replaceChildren(el("div", { class: "empty" }, "No health data.")); return; }
    const ok = h.status === "ok";
    $("health-badge").replaceChildren(el("span", { class: "status" }, el("span", { class: "dot", style: "background:var(" + (ok ? "--good" : "--critical") + ")" }), ok ? "Ready" : "Not ready"));
    const checks = Object.entries(h.checks || {});
    $("health").replaceChildren(
      el("div", { class: "status", style: "margin-bottom:10px" },
        el("span", { class: "dot", style: "background:var(" + (ok ? "--good" : "--critical") + ")" }),
        ok ? "✓ Ready" : "✕ Not ready" + (h.message ? ": " + h.message : "")),
      checks.length
        ? el("table", {}, el("thead", {}, el("tr", {}, el("th", {}, "Check"), el("th", {}, "Status"), el("th", { class: "num" }, "ms"))),
            el("tbody", {}, ...checks.map(([name, c]) => el("tr", {},
              el("td", {}, name),
              el("td", {}, el("span", { class: "status" },
                el("span", { class: "dot", style: "background:var(" + (c.status === "up" ? "--good" : "--critical") + ")" }),
                c.status === "up" ? "Up" : "Down" + (c.error ? ": " + c.error : ""))),
              el("td", { class: "num" }, fmt(c.durationMs, 0))))))
        : el("div", { class: "empty" }, "No checks registered. Add them with app.useHealth({ checks }).")
    );
  }

  function renderRoutes() {
    $("route-count").textContent = routes.length + " routes";
    const rows = [...routes].sort((a, b) => {
      const va = a[sortKey], vb = b[sortKey];
      return (typeof va === "string" ? va.localeCompare(vb) : va - vb) * sortDir;
    });
    $("routes").replaceChildren(...(rows.length ? rows.map((r) => el("tr", {},
      el("td", {}, el("span", { class: "method" }, r.method)),
      el("td", { class: "mono" }, r.url),
      el("td", { class: "num" }, fmt(r.count, 0)),
      el("td", { class: "num" }, fmt(r.errors, 0)),
      el("td", { class: "num" }, r.count ? fmt(r.avgMs, 2) : "–"))) : [el("tr", {}, el("td", { colspan: 5, class: "empty" }, "No routes."))]));
  }
  document.querySelectorAll("th[data-sort]").forEach((th) => th.onclick = () => {
    const k = th.dataset.sort;
    sortDir = sortKey === k ? -sortDir : (k === "method" || k === "url" ? 1 : -1);
    sortKey = k;
    renderRoutes();
  });

  // ── Logs ───────────────────────────────────────────────
  const logBox = $("logs");
  const visible = (l) => LEVEL_NUM[l.level] >= Number($("lvl").value) &&
    (!$("q").value || (l.msg + " " + (l.data ? JSON.stringify(l.data) : "")).toLowerCase().includes($("q").value.toLowerCase()));
  const logRow = (l) => el("div", { class: "log" },
    el("span", { class: "time" }, clock(l.t)),
    el("span", { class: "lvl lvl-" + l.level }, l.level),
    el("span", { class: "msg" }, l.msg, l.data ? el("span", { class: "data" }, "  " + JSON.stringify(l.data)) : ""));
  function renderLogs() {
    logBox.replaceChildren(...logs.filter(visible).slice(-500).map(logRow));
    logBox.scrollTop = logBox.scrollHeight;
    $("logcount").textContent = logs.length + " lines";
  }
  function addLog(l) {
    logs.push(l);
    if (logs.length > MAX_LOGS) logs.shift();
    if (paused || !visible(l)) { $("logcount").textContent = logs.length + " lines"; return; }
    const atBottom = logBox.scrollHeight - logBox.scrollTop - logBox.clientHeight < 30;
    logBox.append(logRow(l));
    while (logBox.childElementCount > 500) logBox.firstChild.remove();
    if (atBottom) logBox.scrollTop = logBox.scrollHeight;
    $("logcount").textContent = logs.length + " lines";
  }
  $("lvl").onchange = renderLogs;
  $("q").oninput = renderLogs;
  $("clear").onclick = () => { logs = []; renderLogs(); };
  $("pause").onclick = () => {
    paused = !paused;
    $("pause").setAttribute("aria-pressed", String(paused));
    $("pause").textContent = paused ? "Resume" : "Pause";
    if (!paused) renderLogs();
  };

  // ── Connection ─────────────────────────────────────────
  function setConn(state, text) {
    const color = { up: "--good", down: "--critical", wait: "--warning" }[state];
    const icon = { up: "●", down: "✕", wait: "…" }[state];
    $("conn").className = "status" + (state === "up" ? " live" : "");
    $("conn").replaceChildren(el("span", { class: "dot", style: "background:var(" + color + ")" }), el("span", {}, text + " " + (state === "wait" ? icon : "")));
  }
  function banner(msg) {
    $("banner").style.display = msg ? "block" : "none";
    if (msg) $("banner").replaceChildren(el("b", {}, "Can't reach the app. "), msg);
  }

  async function loadSnapshot(full) {
    try {
      const res = await fetch("/api/snapshot", { cache: "no-store" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || "HTTP " + res.status);
      banner("");
      $("app-name").textContent = body.app.name;
      document.title = body.app.name + " · Megh monitor";
      $("m-env").textContent = body.app.env;
      $("m-pid").textContent = "pid " + body.app.pid;
      $("m-node").textContent = "Node " + body.app.node.replace(/^v/, "");
      startedAt = Date.now() - body.app.uptime * 1000;
      renderServices(body.services || []);
      renderHealth(body.health);
      routes = body.routes || [];
      renderRoutes();
      if (full) {
        samples = body.history || [];
        logs = body.logs || [];
        renderLogs();
        updateKpis();
        drawAll();
      }
      return true;
    } catch (err) {
      banner(String(err.message || err) + " Is the app running with app.useMonitor()?");
      setConn("down", "Disconnected");
      return false;
    }
  }

  function connect() {
    const es = new EventSource("/api/stream");
    es.addEventListener("open", () => { setConn("up", "Live"); loadSnapshot(true); });
    es.addEventListener("metrics", (e) => {
      samples.push(JSON.parse(e.data));
      if (samples.length > WINDOW + 5) samples.shift();
      updateKpis();
      drawAll();
    });
    es.addEventListener("log", (e) => addLog(JSON.parse(e.data)));
    es.addEventListener("error", () => {
      setConn("down", "Disconnected, retrying");
      if (es.readyState === EventSource.CLOSED) setTimeout(connect, 3000);
    });
  }

  setInterval(() => {
    if (startedAt) $("m-uptime").textContent = "up " + duration(Math.round((Date.now() - startedAt) / 1000));
  }, 1000);
  setInterval(() => loadSnapshot(false), 5000);

  setConn("wait", "Connecting");
  loadSnapshot(true).then(connect);
})();
</script>
</body>
</html>
`;
