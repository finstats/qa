// FinUI as a Rust package holds what a server serves (the stylesheets, the registry, the presets and their looks) and none
// of the source, and says where that is for a build that bundles it. Built here as FinStats builds it: as a dependency.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { read, registry, ROOT } from './files.mjs';

const cargo = spawnSync('cargo', ['--version']).status === 0;

test('the package holds every stylesheet, the registry, the presets and every look, and no source', { skip: !cargo && 'no cargo here' }, () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'finui-rust-'));
  fs.mkdirSync(path.join(app, 'src'));
  fs.writeFileSync(path.join(app, 'Cargo.toml'), `[package]\nname = "app"\nversion = "0.0.0"\nedition = "2024"\n[dependencies]\nfinui = { path = ${JSON.stringify(ROOT)} }\n`);
  fs.writeFileSync(path.join(app, 'src/main.rs'), `fn main() {
    println!("{}", finui::DIR);
    for (path, bytes) in finui::FILES { println!("{path} {}", bytes.len()); }
    assert_eq!(finui::file("tokens.css").map(|f| f.len()), Some(${fs.statSync(path.join(ROOT, 'tokens.css')).size}));
    assert!(finui::file("components/ui/button.tsx").is_none());
}\n`);
  const r = spawnSync('cargo', ['run', '-q', '--offline'], { cwd: app, encoding: 'utf8', env: { ...process.env, CARGO_TARGET_DIR: path.join(app, 'target') } });
  assert.equal(r.status, 0, r.stderr);
  const [dir, ...files] = r.stdout.trim().split('\n');
  assert.equal(dir, ROOT);
  assert.ok(fs.existsSync(path.join(dir, 'components/ui/button.tsx')), 'the source is there to bundle');
  const looks = fs.readdirSync(path.join(ROOT, 'p'), { recursive: true }).filter((f) => f.endsWith('.css')).map((f) => `p/${f}`);
  const want = ['registry.json', 'create/presets.json', ...[...registry.foundation, ...registry.components.flatMap((c) => c.files)].filter((f) => f.endsWith('.css')), ...looks];
  assert.deepEqual(files.map((f) => f.split(' ')[0]), want.sort(), 'sorted by path, as file() looks them up');
  assert.equal(Number(files.find((f) => f.startsWith('registry.json ')).split(' ')[1]), Buffer.byteLength(read('registry.json')));
  fs.rmSync(app, { recursive: true, force: true });
});
