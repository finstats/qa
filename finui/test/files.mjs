// FinUI's files as a test reads them, and its TypeScript as Node can: load('components/ui/calendar.dates.ts').
import fs from 'node:fs';
import path from 'node:path';
import { from } from '../finui.mjs';
const { load, ROOT } = await from('tools/bundle.mjs');

export { load, ROOT };
export const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
export const registry = JSON.parse(read('registry.json'));
/** A stylesheet without its comments. */
export const css = (file) => read(file).replace(/\/\*[\s\S]*?\*\//g, '');
/** Every rule of a stylesheet: its selector and its declarations. */
export const rules = (file) => [...css(file).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector.trim(), body }));
