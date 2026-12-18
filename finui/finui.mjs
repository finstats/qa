// The FinUI checkout these checks are about. Node reaches a script by its real path, which through the qa/ link is
// ../qa/finui, not finui/qa, so nothing here counts `../..` from its own file: FINUI_DIR when given, else the folder
// above this suite when that is FinUI, else FinUI beside the QA repository.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const above = path.resolve(import.meta.dirname, '..');
/** A package FinUI has installed, as FinUI itself would import it. */
export const installed = (name) => import(pathToFileURL(createRequire(path.join(ROOT, 'package.json')).resolve(name)).href);
export const ROOT = path.resolve(process.env.FINUI_DIR || (fs.existsSync(path.join(above, 'registry.json')) ? above : path.join(above, '..', 'finui')));
/** A file of FinUI's, by its path in the repository. */
export const inFinUI = (rel) => path.join(ROOT, rel);
/** A module of FinUI's, imported by its path in the repository. */
export const from = (rel) => import(pathToFileURL(inFinUI(rel)).href);
