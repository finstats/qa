// The FinMotion checkout these tests are about. Node reaches a script by its real path, which through the qa/ link is
// ../qa/finmotion, not finmotion/qa, so nothing here counts `../..` from its own file: FINMOTION_DIR when given, else the
// folder above this suite when that is FinMotion, else FinMotion beside the QA repository.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const above = path.resolve(import.meta.dirname, '..');
export const ROOT = path.resolve(process.env.FINMOTION_DIR || (fs.existsSync(path.join(above, 'components/motion')) ? above : path.join(above, '..', 'finmotion')));
/** A module of FinMotion's, imported by its path in the repository. */
export const from = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
