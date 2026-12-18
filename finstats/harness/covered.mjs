// What the browser stage ran of the web UI, told by the source: every part's byte ranges of the chunks (QA_JS_COVERAGE),
// led back through the source maps of the coverage build to the lines of ui/src. `qa-check coverage` reads the answer:
// { "ui/src/pages/person.tsx": { size, ran, dead: [line…] } }, sizes in characters of code that is not blank.
// Usage: covered.mjs <folder of browser-*.json> > ui.json
import fs from 'node:fs';
import path from 'node:path';

const built = path.resolve(import.meta.dirname, '../.cache/coverage/js');
const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/** A source map's segments, line by line of what was generated: [column, source, line, column there]. */
function* segments(mappings) {
  let source = 0, line = 0, column = 0;
  for (const [row, text] of mappings.split(';').entries()) {
    let at = 0;
    for (const segment of text.split(',').filter(Boolean)) {
      const numbers = []; let value = 0, shift = 0;
      for (const c of segment) { const d = DIGITS.indexOf(c); value |= (d & 31) << shift; shift += 5; if (!(d & 32)) { numbers.push(value & 1 ? -(value >> 1) : value >> 1); value = shift = 0; } }
      at += numbers[0];
      if (numbers.length < 4) { yield [row, at, null]; continue; }
      source += numbers[1]; line += numbers[2]; column += numbers[3];
      yield [row, at, source, line, column];
    }
  }
}

const ran = new Map();   // '/assets/js/…' → every range of it some page ran
for (const f of fs.readdirSync(process.argv[2]).filter((x) => /^browser-.*\.json$/.test(x))) {
  for (const [file, { ranges }] of Object.entries(JSON.parse(fs.readFileSync(path.join(process.argv[2], f), 'utf8')))) ran.set(file, [...(ran.get(file) || []), ...ranges]);
}

const places = new Map();   // one place of a source, which may be in several chunks: [characters, ran in any of them]
const chunks = fs.readdirSync(built, { recursive: true }).filter((f) => f.endsWith('.js'));
for (const chunk of chunks) {
  const code = fs.readFileSync(path.join(built, chunk), 'utf8'), map = JSON.parse(fs.readFileSync(path.join(built, `${chunk}.map`), 'utf8'));
  const starts = [0]; for (let i = code.indexOf('\n'); i >= 0; i = code.indexOf('\n', i + 1)) starts.push(i + 1);
  const on = new Uint8Array(code.length); for (const [from, to] of ran.get(`/assets/js/${chunk}`) || []) on.fill(1, from, to);
  const names = map.sources.map((s) => /(?:^|\/)ui\/(src\/.+\.tsx?)$/.exec(path.resolve(path.dirname(path.join(built, chunk)), s))?.[1] ?? null);
  const all = [...segments(map.mappings)];
  all.forEach(([row, column, source, line, there], i) => {
    if (source === null || !names[source]) return;
    const start = starts[row] + column, next = all[i + 1], end = next && next[0] === row ? starts[row] + next[1] : (starts[row + 1] ?? code.length + 1) - 1;
    const size = code.slice(start, end).replace(/\s/g, '').length;
    if (!size) return;
    const key = `${names[source]}:${line}:${there}`, had = places.get(key) || [0, false];
    places.set(key, [Math.max(had[0], size), had[1] || on[start] === 1]);
  });
}

const out = {}, alive = new Set();
for (const [key, [size, yes]] of places) {
  const [, file, line] = /^(.*):(\d+):\d+$/.exec(key), it = out[`ui/${file}`] ||= { size: 0, ran: 0, dead: new Set() };
  it.size += size;
  if (yes) { it.ran += size; alive.add(`ui/${file}:${line}`); }
  it.dead.add(Number(line) + 1);
}
for (const [file, it] of Object.entries(out)) it.dead = [...it.dead].filter((n) => !alive.has(`${file}:${n - 1}`)).sort((a, b) => a - b);
process.stdout.write(JSON.stringify(out));
