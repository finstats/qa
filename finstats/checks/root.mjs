// The finstats checkout this suite checks. Node reaches a script by its real path, which through the qa/ link is
// ../qa/finstats, not finstats/qa, so nothing here counts `../..` from its own file: QA_ROOT when run.sh set it (the
// checkout as it was reached), else the folder above this suite when that is finstats, else finstats beside the QA
// repository. FinUI, FinMotion and the docs are beside finstats (BESIDE).
import fs from 'node:fs';
import path from 'node:path';

const above = path.resolve(import.meta.dirname, '../..');
export const ROOT = path.resolve(process.env.QA_ROOT || (fs.existsSync(path.join(above, 'Cargo.toml')) ? above : path.join(above, '..', 'finstats')));
export const BESIDE = path.dirname(ROOT);
