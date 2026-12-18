// FinUI draws both themes itself, so a browser extension that repaints pages dark (Dark Reader) is told to leave its
// pages as they are: it repainted the light theme's paper grey and fought the dark one.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { inFinUI } from '../finui.mjs';

for (const page of ['site/index.html', 'site/create.html']) {
  test(`${page} tells Dark Reader to leave it alone, and says it has both themes`, () => {
    const html = fs.readFileSync(inFinUI(`${page}`), 'utf8');
    assert.ok(html.includes('<meta name="darkreader-lock">'), 'no darkreader-lock');
    assert.ok(html.includes('<meta name="color-scheme" content="light dark">'), 'no color-scheme');
  });
}
