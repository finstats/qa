// Exercise torture's actual completed-backup prerequisites with real curl and a local HTTP peer.
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);
const qa = fileURLToPath(new URL('..', import.meta.url));
const solo = await readFile(join(qa, 'checks/solo.sh'), 'utf8');
const torture = await readFile(join(qa, 'checks/torture.sh'), 'utf8');
const helpers = solo.split('\n').filter(l => /^(api|code)\(\)/.test(l)).join('\n');
const block = torture.slice(torture.indexOf('BACKUP=$(api'), torture.indexOf('rm "$T/backup.jsonl"'));
assert.ok(block.includes('gzip -t') && block.includes('finstats_backup'));
const name = 'finstats-backup-20261030-120000.jsonl.gz';
const valid = gzipSync('{"finstats_backup":1}\n');
let fixture;
const server = createServer((req, res) => {
  res.statusCode = req.url === '/api/backups' ? 200 : fixture.status;
  res.end(req.url === '/api/backups' ? JSON.stringify({ backups: fixture.list }) : fixture.body);
});
await new Promise(resolve => server.listen(9389, '127.0.0.1', resolve));
const t = await mkdtemp(join(tmpdir(), 'finstats-download-test-'));
try {
  const cases = [
    ['valid backup', 200, valid, name, true],
    ['non-200 with valid gzip', 404, valid, name, false],
    ['unexpected success status', 201, valid, name, false],
    ['server error', 500, valid, name, false],
    ['empty body', 200, Buffer.alloc(0), name, false],
    ['corrupt gzip', 200, Buffer.from('broken'), name, false],
    ['truncated gzip', 200, valid.subarray(0, valid.length - 4), name, false],
    ['wrong header', 200, gzipSync('{"other":1}\n'), name, false],
    ['no listed backup', 200, valid, '', false],
    ['invalid listed name', 200, valid, '../invalid', false],
  ];
  for (const stale of [false, true]) for (const [label, status, body, listed, expected] of cases) {
    fixture = { status, body, list: listed ? [{ name: listed }] : [] };
    // Start without a download, as torture does.
    await rm(join(t, 'big.jsonl.gz'), { force: true });
    if (stale) await writeFile(join(t, 'big.jsonl.gz'), valid);
    let passed = true, output = '';
    try {
      const result = await run('bash', ['-c', `set -u\n${helpers}\nbad() { echo "$@" >&2; }\n${block}`], {
        env: { ...process.env, BASH_ENV: '/dev/null', T: t, BASE: 'http://127.0.0.1:9389', TOKEN: 'invented', QA_TOOLS: join(qa, 'tool/target/release') },
      });
      output = result.stdout + result.stderr;
    } catch (e) { passed = false; output = e.stdout + e.stderr; }
    assert.equal(passed, expected, `${label}: ${output}`);
    console.log(`PASS ${label}`);
  }
} finally {
  await new Promise(resolve => server.close(resolve));
  await rm(t, { recursive: true, force: true });
}
