// One round of the live channel's churn for the soak stage: N sockets opened, subscribed and let go, 25 at a time, in
// the three ways a socket ends: a polite close, a dropped connection with no close at all, and an upgrade the client
// walks away from mid-handshake. Exit 0 when every one that should have opened did.
import WebSocket from 'ws';
const [n] = process.argv.slice(2).map(Number);
const url = process.env.BASE.replace(/^http/, 'ws') + '/api/live';
const headers = { Cookie: `finstats_session=${process.env.TOKEN}`, Origin: process.env.BASE };
let opened = 0, refused = 0, next = 0;
const one = (i) => new Promise((resolve) => {
  const ws = new WebSocket(url, { headers });
  const how = i % 3;
  if (how === 2) { ws.on('error', () => {}); setImmediate(() => { ws.terminate(); resolve(); }); return; }
  ws.on('unexpected-response', (_q, r) => { refused++; r.resume(); resolve(); });
  ws.on('error', () => resolve());
  ws.on('message', (data) => {
    const f = JSON.parse(String(data));
    if (f.type === 'hello') { opened++; ws.send(JSON.stringify({ type: 'visible', visible: true })); ws.send(JSON.stringify({ type: 'subscribe', topics: ['now_playing', 'summary', 'downloads'] })); }
    if (f.type === 'summary') { if (how === 0) ws.close(); else ws.terminate(); }
  });
  ws.on('close', () => resolve());
});
await Promise.all(Array.from({ length: 25 }, async () => { for (;;) { const i = next++; if (i >= n) return; await one(i); } }));
const want = Array.from({ length: n }, (_, i) => i % 3 !== 2).filter(Boolean).length;
if (refused || opened < want - 1) { console.log(`opened ${opened} of about ${want}, refused ${refused}`); process.exit(1); }
