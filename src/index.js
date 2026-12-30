const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'"
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...SECURITY_HEADERS
    }
  });
}

function compareVectorClocks(a, b) {
  const keys = Array.from(new Set([...Object.keys(a || {}), ...Object.keys(b || {})])).sort();
  let aLessOrEq = true;
  let bLessOrEq = true;
  let equal = true;
  const merged = {};
  const diff = [];

  for (const k of keys) {
    const va = Number.isFinite(Number(a && a[k])) ? Math.max(0, Math.floor(Number(a[k]))) : 0;
    const vb = Number.isFinite(Number(b && b[k])) ? Math.max(0, Math.floor(Number(b[k]))) : 0;
    if (va > vb) aLessOrEq = false;
    if (vb > va) bLessOrEq = false;
    if (va !== vb) equal = false;
    merged[k] = Math.max(va, vb);
    diff.push({ node: k, a: va, b: vb, delta: va - vb });
  }

  let relation = 'CONCURRENT';
  if (equal) relation = 'EQUAL';
  else if (aLessOrEq) relation = 'BEFORE';
  else if (bLessOrEq) relation = 'AFTER';

  return { relation, merged, diff };
}

function simulateTrace(payload) {
  const rawNodes = Array.isArray(payload.nodes) && payload.nodes.length > 0 ? payload.nodes : ['A', 'B', 'C'];
  const nodes = Array.from(new Set(rawNodes.map((n) => String(n).trim().slice(0, 12)).filter(Boolean))).slice(0, 8);
  if (nodes.length === 0) nodes.push('A', 'B', 'C');

  const rawEvents = Array.isArray(payload.events) ? payload.events.slice(0, 60) : [];
  const nodeClocks = {};
  const nodeLamport = {};
  for (const n of nodes) {
    nodeClocks[n] = {};
    for (const m of nodes) nodeClocks[n][m] = 0;
    nodeLamport[n] = 0;
  }

  const computed = [];
  const byId = {};
  const edges = [];
  const lastEventByNode = {};

  for (let i = 0; i < rawEvents.length; i++) {
    const ev = rawEvents[i] || {};
    const id = String(ev.id || 'e' + (i + 1)).slice(0, 16);
    const node = nodes.includes(ev.node) ? ev.node : nodes[0];
    const type = ev.type === 'send' || ev.type === 'recv' ? ev.type : 'local';
    const label = String(ev.label || (type === 'local' ? 'write' : type)).slice(0, 28);
    const fromEventId = ev.fromEventId ? String(ev.fromEventId) : null;

    const vc = { ...nodeClocks[node] };
    let lamport = nodeLamport[node] + 1;

    if (type === 'recv' && fromEventId && byId[fromEventId]) {
      const sender = byId[fromEventId];
      for (const n of nodes) {
        vc[n] = Math.max(vc[n], sender.vclock[n] || 0);
      }
      lamport = Math.max(lamport, sender.lamport + 1);
      edges.push({ from: fromEventId, to: id, kind: 'msg' });
    }

    vc[node] = (vc[node] || 0) + 1;
    nodeClocks[node] = vc;
    nodeLamport[node] = lamport;

    if (lastEventByNode[node]) {
      edges.push({ from: lastEventByNode[node], to: id, kind: 'local' });
    }
    lastEventByNode[node] = id;

    const record = {
      id,
      index: i,
      node,
      type,
      label,
      fromEventId,
      vclock: { ...vc },
      lamport
    };
    computed.push(record);
    byId[id] = record;
  }

  const concurrentPairs = [];
  for (let i = 0; i < computed.length; i++) {
    for (let j = i + 1; j < computed.length; j++) {
      const cmp = compareVectorClocks(computed[i].vclock, computed[j].vclock);
      if (cmp.relation === 'CONCURRENT') {
        concurrentPairs.push({
          a: computed[i].id,
          b: computed[j].id,
          nodeA: computed[i].node,
          nodeB: computed[j].node,
          labelA: computed[i].label,
          labelB: computed[j].label
        });
      }
    }
  }

  const maxLamport = computed.reduce((acc, e) => Math.max(acc, e.lamport), 0);
  return {
    nodes,
    events: computed,
    edges,
    concurrentPairs,
    summary: {
      totalEvents: computed.length,
      nodeCount: nodes.length,
      concurrentCount: concurrentPairs.length,
      maxLamport
    }
  };
}

const HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>VClockLab — Vector Clock & Causality Visualizer</title>
<style>
:root {
  --bg: #0b1020;
  --surface: #121933;
  --surface-2: #1a2346;
  --border: #2a3768;
  --text: #e8eefc;
  --muted: #9aa8d0;
  --accent: #60a5fa;
  --accent-2: #34d399;
  --warn: #fbbf24;
  --danger: #f87171;
  --pill-bg: #1e293b;
}
[data-theme="light"] {
  --bg: #f4f7fb;
  --surface: #ffffff;
  --surface-2: #eef2f9;
  --border: #d5deed;
  --text: #0f172a;
  --muted: #475569;
  --accent: #2563eb;
  --accent-2: #059669;
  --warn: #d97706;
  --danger: #dc2626;
  --pill-bg: #e2e8f0;
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  max-width: 100%;
  overflow-x: hidden;
  background: var(--bg);
  color: var(--text);
  font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif;
  line-height: 1.45;
}
.wrap {
  max-width: 1120px;
  margin: 0 auto;
  padding: 16px;
}
header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border);
}
.brand h1 {
  margin: 0;
  font-size: 1.25rem;
  letter-spacing: -0.02em;
}
.brand p {
  margin: 2px 0 0;
  font-size: 0.85rem;
  color: var(--muted);
}
.toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
button, select, input {
  font: inherit;
  color: var(--text);
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 8px 11px;
  max-width: 100%;
}
button {
  cursor: pointer;
  font-weight: 600;
  font-size: 0.85rem;
}
button:hover { border-color: var(--accent); }
button.primary {
  background: var(--accent);
  color: #fff;
  border-color: var(--accent);
}
.stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 10px;
  margin-bottom: 16px;
}
.stat {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 10px 12px;
}
.stat .k {
  font-size: 0.75rem;
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.stat .v {
  font-size: 1.35rem;
  font-weight: 700;
  margin-top: 2px;
}
.grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 16px;
}
@media (min-width: 880px) {
  .grid { grid-template-columns: 1.35fr 0.65fr; }
}
.card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 14px;
  min-width: 0;
}
.card h2 {
  margin: 0 0 10px;
  font-size: 0.98rem;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.svg-box {
  width: 100%;
  overflow-x: auto;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 8px;
}
svg {
  display: block;
  max-width: 100%;
  height: auto;
}
.form-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  margin-bottom: 8px;
}
.form-row.full { grid-template-columns: 1fr; }
label {
  display: block;
  font-size: 0.76rem;
  color: var(--muted);
  margin-bottom: 4px;
}
.badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 0.75rem;
  font-weight: 700;
  background: var(--pill-bg);
}
.badge.CONCURRENT { color: var(--danger); border: 1px solid var(--danger); }
.badge.BEFORE, .badge.AFTER { color: var(--accent-2); border: 1px solid var(--accent-2); }
.badge.EQUAL { color: var(--warn); border: 1px solid var(--warn); }
.table-wrap {
  width: 100%;
  overflow-x: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.82rem;
}
th, td {
  text-align: left;
  padding: 7px 8px;
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}
th { color: var(--muted); font-weight: 600; }
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.78rem;
}
.conflict-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 8px;
}
.conflict-item {
  padding: 7px 9px;
  border-radius: 8px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  font-size: 0.8rem;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.cmp-result {
  margin-top: 10px;
  padding: 10px;
  border-radius: 8px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  font-size: 0.82rem;
}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div class="brand">
      <h1>VClockLab</h1>
      <p>Vector Clock, Lamport Timestamp &amp; Causal Conflict Visualizer</p>
    </div>
    <div class="toolbar">
      <button type="button" data-preset="split">Split-Brain</button>
      <button type="button" data-preset="causal">Causal Chain</button>
      <button type="button" data-preset="race">Lost Update</button>
      <button type="button" id="themeBtn">Theme</button>
    </div>
  </header>

  <section class="stats">
    <div class="stat"><div class="k">Events</div><div class="v" id="stEvents">0</div></div>
    <div class="stat"><div class="k">Nodes</div><div class="v" id="stNodes">0</div></div>
    <div class="stat"><div class="k">Concurrent Pairs</div><div class="v" id="stConc">0</div></div>
    <div class="stat"><div class="k">Max Lamport</div><div class="v" id="stLamp">0</div></div>
  </section>

  <div class="grid">
    <div class="card">
      <h2><span>Causal Swimlane Diagram</span><span class="mono" id="statusText">Ready</span></h2>
      <div class="svg-box">
        <svg id="dagSvg" viewBox="0 0 640 240" width="640" height="240" aria-label="Vector clock causal diagram"></svg>
      </div>
      <h2 style="margin-top:14px;">Event Trace &amp; Clocks</h2>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>ID</th><th>Node</th><th>Type</th><th>Label</th><th>Vector Clock</th><th>Lamport</th></tr>
          </thead>
          <tbody id="eventBody"></tbody>
        </table>
      </div>
    </div>

    <div style="display:flex;flex-direction:column;gap:16px;min-width:0;">
      <div class="card">
        <h2>Add Event</h2>
        <div class="form-row">
          <div>
            <label for="evNode">Node</label>
            <select id="evNode"><option value="A">Node A</option><option value="B">Node B</option><option value="C">Node C</option></select>
          </div>
          <div>
            <label for="evType">Action</label>
            <select id="evType">
              <option value="local">Local Write</option>
              <option value="send">Send Message</option>
              <option value="recv">Recv Message</option>
            </select>
          </div>
        </div>
        <div class="form-row">
          <div>
            <label for="evFrom">From Event (for Recv)</label>
            <select id="evFrom"><option value="">None</option></select>
          </div>
          <div>
            <label for="evLabel">Label</label>
            <input id="evLabel" type="text" value="put(k=v)" maxlength="24">
          </div>
        </div>
        <div class="toolbar">
          <button type="button" class="primary" id="addEventBtn">Append Event</button>
          <button type="button" id="clearBtn">Clear Trace</button>
        </div>
      </div>

      <div class="card">
        <h2>Compare Two Events</h2>
        <div class="form-row">
          <div>
            <label for="cmpA">Event A</label>
            <select id="cmpA"></select>
          </div>
          <div>
            <label for="cmpB">Event B</label>
            <select id="cmpB"></select>
          </div>
        </div>
        <button type="button" class="primary" id="compareBtn" style="width:100%;">Compare Clocks</button>
        <div class="cmp-result" id="cmpOut">Select two events and click Compare Clocks.</div>
      </div>

      <div class="card">
        <h2>Detected Concurrent Conflicts</h2>
        <div class="conflict-list" id="conflictList"></div>
      </div>
    </div>
  </div>
</div>
<script>
const PRESETS = {
  split: {
    nodes: ['A', 'B', 'C'],
    events: [
      { id: 'e1', node: 'A', type: 'local', label: 'init x=1' },
      { id: 'e2', node: 'A', type: 'send', label: 'sync x=1' },
      { id: 'e3', node: 'B', type: 'recv', fromEventId: 'e2', label: 'ack x=1' },
      { id: 'e4', node: 'B', type: 'local', label: 'set x=2' },
      { id: 'e5', node: 'C', type: 'local', label: 'set x=9' },
      { id: 'e6', node: 'C', type: 'send', label: 'gossip x=9' },
      { id: 'e7', node: 'A', type: 'recv', fromEventId: 'e6', label: 'merge?' }
    ]
  },
  causal: {
    nodes: ['A', 'B', 'C'],
    events: [
      { id: 'e1', node: 'A', type: 'send', label: 'post #1' },
      { id: 'e2', node: 'B', type: 'recv', fromEventId: 'e1', label: 'read #1' },
      { id: 'e3', node: 'B', type: 'send', label: 'reply #2' },
      { id: 'e4', node: 'C', type: 'recv', fromEventId: 'e3', label: 'read #2' },
      { id: 'e5', node: 'C', type: 'local', label: 'commit' }
    ]
  },
  race: {
    nodes: ['A', 'B', 'C'],
    events: [
      { id: 'e1', node: 'A', type: 'local', label: 'bal=100' },
      { id: 'e2', node: 'B', type: 'local', label: 'debit -20' },
      { id: 'e3', node: 'C', type: 'local', label: 'debit -50' },
      { id: 'e4', node: 'B', type: 'send', label: 'push -20' },
      { id: 'e5', node: 'A', type: 'recv', fromEventId: 'e4', label: 'apply B' }
    ]
  }
};

let state = JSON.parse(JSON.stringify(PRESETS.split));
let lastSim = null;

const savedTheme = localStorage.getItem('vclock-theme');
if (savedTheme) document.documentElement.setAttribute('data-theme', savedTheme);
document.getElementById('themeBtn').addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', cur);
  localStorage.setItem('vclock-theme', cur);
});

function fmtVC(vc) {
  return '[' + Object.keys(vc).sort().map((k) => k + ':' + vc[k]).join(', ') + ']';
}

async function runSimulation() {
  document.getElementById('statusText').textContent = 'Simulating...';
  const res = await fetch('/api/simulate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(state)
  });
  const data = await res.json();
  lastSim = data;
  renderAll(data);
  document.getElementById('statusText').textContent = 'Synced';
}

function renderAll(data) {
  document.getElementById('stEvents').textContent = data.summary.totalEvents;
  document.getElementById('stNodes').textContent = data.summary.nodeCount;
  document.getElementById('stConc').textContent = data.summary.concurrentCount;
  document.getElementById('stLamp').textContent = data.summary.maxLamport;

  const tbody = document.getElementById('eventBody');
  tbody.innerHTML = '';
  for (const ev of data.events) {
    const tr = document.createElement('tr');
    tr.innerHTML = '<td class="mono">' + ev.id + '</td><td>' + ev.node + '</td><td>' + ev.type + '</td><td>' + ev.label + '</td><td class="mono">' + fmtVC(ev.vclock) + '</td><td class="mono">L=' + ev.lamport + '</td>';
    tbody.appendChild(tr);
  }

  const fromSel = document.getElementById('evFrom');
  const cmpA = document.getElementById('cmpA');
  const cmpB = document.getElementById('cmpB');
  const prevA = cmpA.value;
  const prevB = cmpB.value;
  fromSel.innerHTML = '<option value="">None</option>';
  cmpA.innerHTML = '';
  cmpB.innerHTML = '';
  for (const ev of data.events) {
    const opt = '<option value="' + ev.id + '">' + ev.id + ' (' + ev.node + ': ' + ev.label + ')</option>';
    if (ev.type === 'send') fromSel.insertAdjacentHTML('beforeend', opt);
    cmpA.insertAdjacentHTML('beforeend', opt);
    cmpB.insertAdjacentHTML('beforeend', opt);
  }
  if (prevA && data.events.some((e) => e.id === prevA)) cmpA.value = prevA;
  if (prevB && data.events.some((e) => e.id === prevB)) cmpB.value = prevB;
  else if (data.events.length >= 2) {
    cmpA.value = data.events[Math.max(0, data.events.length - 3)].id;
    cmpB.value = data.events[data.events.length - 1].id;
  }

  const cList = document.getElementById('conflictList');
  cList.innerHTML = '';
  if (data.concurrentPairs.length === 0) {
    cList.innerHTML = '<div class="conflict-item"><span>No concurrent conflicts — totally ordered trace.</span><span class="badge BEFORE">CLEAN</span></div>';
  } else {
    for (const p of data.concurrentPairs.slice(0, 12)) {
      const div = document.createElement('div');
      div.className = 'conflict-item';
      div.innerHTML = '<span><strong>' + p.a + '</strong> (' + p.nodeA + ') || <strong>' + p.b + '</strong> (' + p.nodeB + ')</span><span class="badge CONCURRENT">CONCURRENT</span>';
      cList.appendChild(div);
    }
  }

  renderSvg(data);
}

function renderSvg(data) {
  const svg = document.getElementById('dagSvg');
  const nodes = data.nodes;
  const events = data.events;
  const w = Math.max(580, 120 + events.length * 76);
  const h = Math.max(200, 60 + nodes.length * 64);
  svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
  svg.setAttribute('width', String(w));
  svg.setAttribute('height', String(h));

  const pos = {};
  let out = '<defs><marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#60a5fa"/></marker></defs>';

  nodes.forEach((n, idx) => {
    const y = 44 + idx * 64;
    out += '<line x1="64" y1="' + y + '" x2="' + (w - 24) + '" y2="' + y + '" stroke="#334155" stroke-dasharray="4 4" stroke-width="1.5"/>';
    out += '<text x="16" y="' + (y + 5) + '" fill="currentColor" font-size="13" font-weight="700">Node ' + n + '</text>';
  });

  events.forEach((ev, idx) => {
    const y = 44 + nodes.indexOf(ev.node) * 64;
    const x = 104 + idx * 72;
    pos[ev.id] = { x, y };
  });

  for (const edge of data.edges) {
    if (edge.kind !== 'msg') continue;
    const a = pos[edge.from];
    const b = pos[edge.to];
    if (!a || !b) continue;
    out += '<line x1="' + a.x + '" y1="' + a.y + '" x2="' + (b.x - 14) + '" y2="' + b.y + '" stroke="#60a5fa" stroke-width="2" marker-end="url(#arr)"/>';
  }

  for (const ev of events) {
    const p = pos[ev.id];
    const fill = ev.type === 'send' ? '#2563eb' : ev.type === 'recv' ? '#059669' : '#7c3aed';
    out += '<circle cx="' + p.x + '" cy="' + p.y + '" r="14" fill="' + fill + '" stroke="#ffffff" stroke-width="2"/>';
    out += '<text x="' + p.x + '" y="' + (p.y + 4) + '" text-anchor="middle" fill="#ffffff" font-size="11" font-weight="700">' + ev.id + '</text>';
    out += '<text x="' + p.x + '" y="' + (p.y - 20) + '" text-anchor="middle" fill="currentColor" font-size="10">' + ev.label + '</text>';
    out += '<text x="' + p.x + '" y="' + (p.y + 28) + '" text-anchor="middle" fill="#94a3b8" font-size="9.5">' + fmtVC(ev.vclock) + '</text>';
  }

  svg.innerHTML = out;
}

document.querySelectorAll('[data-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const key = btn.getAttribute('data-preset');
    state = JSON.parse(JSON.stringify(PRESETS[key]));
    runSimulation();
  });
});

document.getElementById('addEventBtn').addEventListener('click', () => {
  const nextId = 'e' + (state.events.length + 1);
  const node = document.getElementById('evNode').value;
  const type = document.getElementById('evType').value;
  const fromEventId = document.getElementById('evFrom').value || null;
  const label = document.getElementById('evLabel').value.trim() || type;
  state.events.push({ id: nextId, node, type, fromEventId, label });
  runSimulation();
});

document.getElementById('clearBtn').addEventListener('click', () => {
  state.events = [];
  runSimulation();
});

document.getElementById('compareBtn').addEventListener('click', async () => {
  if (!lastSim || lastSim.events.length === 0) return;
  const idA = document.getElementById('cmpA').value;
  const idB = document.getElementById('cmpB').value;
  const evA = lastSim.events.find((e) => e.id === idA);
  const evB = lastSim.events.find((e) => e.id === idB);
  if (!evA || !evB) return;
  const res = await fetch('/api/compare', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clockA: evA.vclock, clockB: evB.vclock })
  });
  const cmp = await res.json();
  const out = document.getElementById('cmpOut');
  out.innerHTML = '<div><strong>' + idA + '</strong> vs <strong>' + idB + '</strong>: <span class="badge ' + cmp.relation + '">' + cmp.relation + '</span></div>' +
    '<div class="mono" style="margin-top:6px;">Merged LUB: ' + fmtVC(cmp.merged) + '</div>';
});

runSimulation();
</script>
</body>
</html>`;

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (request.method === 'GET' && pathname === '/health') {
      return jsonResponse({ ok: true });
    }

    if (request.method === 'POST' && pathname === '/api/simulate') {
      try {
        const body = await request.json();
        return jsonResponse(simulateTrace(body || {}));
      } catch {
        return jsonResponse({ error: 'Invalid JSON payload' }, 400);
      }
    }

    if (request.method === 'POST' && pathname === '/api/compare') {
      try {
        const body = await request.json();
        return jsonResponse(compareVectorClocks(body && body.clockA, body && body.clockB));
      } catch {
        return jsonResponse({ error: 'Invalid JSON payload' }, 400);
      }
    }

    if (request.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      return new Response(HTML, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          ...SECURITY_HEADERS
        }
      });
    }

    return jsonResponse({ error: 'Not Found' }, 404);
  }
};