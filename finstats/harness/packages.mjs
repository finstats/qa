// Are the web UI's packages in ui/node_modules the ones package-lock.json pins? Exit 1 when npm ci is needed. By what the
// two files say, never by their dates: a checkout dates every file today. Usage: packages.mjs <ui folder>
import fs from 'node:fs';
import path from 'node:path';

const read = (file) => { try { return JSON.parse(fs.readFileSync(path.join(process.argv[2], file), 'utf8')).packages; } catch { return {}; } };
const asked = read('package-lock.json'), there = read('node_modules/.package-lock.json');
// npm leaves out what is for another system (esbuild's and TypeScript's builds for each).
const missing = Object.entries(asked).filter(([name, p]) => name && !p.optional && there[name]?.version !== p.version);
process.exit(missing.length || !Object.keys(there).length ? 1 : 0);
