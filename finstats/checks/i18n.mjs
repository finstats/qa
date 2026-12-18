// Languages: the rules of ui/src/lib/i18n.tsx, which every word of the interface goes through. Pure, so they run in node,
// bundled as the app is (harness/node.mjs), against the catalogues on disk; no instance.
import fs from 'node:fs';
import path from 'node:path';
import { check, assert, eq, section, finish } from './lib.mjs';
import { run } from '../harness/node.mjs';
import { ROOT } from './root.mjs';

const QA = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
// One bundle for every check here: what FinUI's words are told is what its table reader must read. Which FinUI that is, is
// Cargo.lock's to say: ui/.linked leads there.
const i18n = await run(`export * from '@/lib/i18n'; export * from '@/lib/when'; export { textValue } from '@/components/ui/data-table.plan';
  export { createElement, Fragment } from 'react';`);
const { createElement, Fragment } = i18n;
const catalogue = (tag) => JSON.parse(fs.readFileSync(path.join(ROOT, `web/assets/i18n/${tag}.json`), 'utf8'));

section('Writing dates and times');
const when = i18n;
await check('a date in each format a person may choose, the day and month always two digits', () => {
  const d = new Date(2026, 0, 31, 23, 59, 7);
  eq(when.DATE_FORMATS, ['dd.mm.yyyy', 'dd/mm/yyyy', 'dd-mm-yyyy', 'mm/dd/yyyy', 'yyyy-mm-dd', 'yyyy.mm.dd', 'yyyy/mm/dd']);
  eq(when.DATE_FORMATS.map((f) => when.writeDate(d, f)), ['31.01.2026', '31/01/2026', '31-01-2026', '01/31/2026', '2026-01-31', '2026.01.31', '2026/01/31']);
  eq(when.writeDate(new Date(2026, 8, 5), 'dd.mm.yyyy'), '05.09.2026');
  eq(when.writeDate(d, 'nonsense'), null, 'a format nobody offered is the language’s own way');
});
await check('a time in each format a person may choose, from one past one to a minute to midnight', () => {
  const at = (h, m, s = 0) => new Date(2026, 0, 31, h, m, s);
  const words = { am: 'am', pm: 'pm' };
  eq(when.TIME_FORMATS, ['HH:mm', 'H:mm', 'hh:mm a', 'h:mm a']);
  eq(when.TIME_FORMATS.map((f) => [when.writeTime(at(1, 1), f, words), when.writeTime(at(23, 59), f, words)]),
    [['01:01', '23:59'], ['1:01', '23:59'], ['01:01 am', '11:59 pm'], ['1:01 am', '11:59 pm']]);
  eq([when.writeTime(at(0, 5), 'h:mm a', words), when.writeTime(at(12, 0), 'h:mm a', words), when.writeTime(at(0, 5), 'H:mm', words)], ['12:05 am', '12:00 pm', '0:05']);
  eq(when.writeTime(at(23, 59, 7), 'HH:mm', words, { seconds: true }), '23:59:07');
  eq(when.writeTime(at(13, 4, 2), 'h:mm a', { am: 'a.m.', pm: 'p.m.' }, { seconds: true }), '1:04:02 p.m.', 'the words for am and pm are the language’s');
  eq(when.writeTime(at(1, 1), 'nonsense', words), null);
});

section('Choosing a language');
await check('the browser’s first language that FinStats speaks wins; anything else is American English', () => {
  eq(i18n.pickLanguage(['nb-NO', 'en']), 'nb-NO');
  eq(i18n.pickLanguage(['nn']), 'nn-NO');
  eq(i18n.pickLanguage(['no']), 'nb-NO', 'Norwegian without saying which is Bokmål');
  eq(i18n.pickLanguage(['nb']), 'nb-NO');
  eq(i18n.pickLanguage(['en-US', 'en']), 'en-US');
  eq(i18n.pickLanguage(['en-AU']), 'en-GB');
  eq(i18n.pickLanguage(['eo', 'nn-NO']), 'nn-NO');
  eq(i18n.pickLanguage(['nn-NO-synnmore']), 'nn-NO', 'the dialect FinStats spoke in 2.3.0 is read in Nynorsk');
  eq(i18n.pickLanguage(['en']), 'en-US', 'English without saying which is the default');
  eq(i18n.pickLanguage(['eo']), 'en-US');
  eq(i18n.pickLanguage([]), 'en-US');
  eq(i18n.pickLanguage(undefined), 'en-US');
});
await check('every language is found from what a browser says, by its region or script where that decides', () => {
  const cases = { 'de-AT': 'de-DE', fr: 'fr-FR', 'es-MX': 'es-ES', pt: 'pt-BR', 'pt-PT': 'pt-BR', sv: 'sv-SE', da: 'da-DK', fi: 'fi-FI', is: 'is-IS',
    pl: 'pl-PL', ru: 'ru-RU', uk: 'uk-UA', tr: 'tr-TR', ja: 'ja-JP', ko: 'ko-KR', hi: 'hi-IN', it: 'it-IT', 'nl-BE': 'nl-NL',
    zh: 'zh-CN', 'zh-SG': 'zh-CN', 'zh-Hans-CN': 'zh-CN', 'zh-TW': 'zh-TW', 'zh-HK': 'zh-TW', 'zh-Hant': 'zh-TW' };
  for (const [asked, got] of Object.entries(cases)) eq(i18n.pickLanguage([asked]), got, asked);
  eq(i18n.pickLanguage(['eo', 'ar', 'de']), 'de-DE', 'languages FinStats does not speak are passed over');
});
await check('every language is offered by its own name, the same as its catalogue says, the checked ones first', () => {
  eq(i18n.LANGUAGES.length, 23);
  eq(i18n.LANGUAGES.filter((l) => l.checked).map((l) => l.tag), ['en-GB', 'en-US', 'nb-NO', 'nn-NO']);
  eq(i18n.LANGUAGES.slice(0, 4).every((l) => l.checked), true);
  eq(fs.existsSync(path.join(ROOT, 'web/assets/i18n/nn-NO-synnmore.json')), false, 'Synnmørsk is no language of FinStats any more');
  for (const l of i18n.LANGUAGES) eq(l.name, catalogue(l.tag).$meta.name, l.tag);
});
await check('a browser that chose a language FinStats no longer speaks reads the one it was written from', () => {
  const kept = globalThis.localStorage;
  const store = new Map([['finstats.language', 'nn-NO-synnmore']]);
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  try {
    eq(i18n.storedLanguage(), 'nn-NO', 'Synnmørsk, chosen under 2.3.0, is Nynorsk now, not whatever the browser says');
    store.set('finstats.language', 'xx-YY');
    eq(i18n.storedLanguage(), '', 'a value that is no language at all follows the browser');
  } finally {
    globalThis.localStorage = kept;
  }
});
await check('a text a language does not have yet is said in British English', () => {
  i18n.speak('de-DE', { $meta: {}, nav: { dashboard: 'Übersicht' } }, catalogue('en-GB'));
  eq(i18n.t('nav.dashboard'), 'Übersicht');
  eq(i18n.t('nav.settings'), 'Settings');
  eq(i18n.t('statusbar.plays', { count: 1390 }), '1.390 plays', 'the source’s words, the language’s numbers');
  eq(i18n.t('no.such.key'), 'no.such.key');
});
await check('Russian, Polish and Japanese pick their own plural forms', () => {
  const rule = (lang, n) => new Intl.PluralRules(lang).select(n);
  eq([1, 2, 5, 21].map((n) => rule('ru-RU', n)), ['one', 'few', 'many', 'one']);
  eq([1, 22, 12].map((n) => rule('pl-PL', n)), ['one', 'few', 'many']);
  eq(rule('ja-JP', 1), 'other');
});

section('Saying it');
await check('a key is its text; a missing one is the key itself, never undefined', () => {
  i18n.speak('en-GB', catalogue('en-GB'));
  eq(i18n.t('nav.dashboard'), 'Dashboard');
  eq(i18n.t('no.such.key'), 'no.such.key');
  eq(i18n.t('nav.groups'), 'nav.groups', 'a branch is not a text');
});
await check('placeholders are filled, numbers in the language’s own way', () => {
  i18n.speak('nb-NO', catalogue('nb-NO'));
  eq(i18n.t('auth.login.sub_on', { server: 'Jellyfin' }), 'Bruk Jellyfin-kontoen din på Jellyfin.');
  eq(i18n.t('statusbar.plays', { count: 1390 }), '1 390 avspillinger');
  i18n.speak('en-GB', catalogue('en-GB'));
  eq(i18n.t('statusbar.plays', { count: 1390 }), '1,390 plays');
});
await check('plurals pick the form the language uses for that number', () => {
  i18n.speak('nn-NO', catalogue('nn-NO'));
  eq(i18n.t('time.days_ago', { count: 1 }), 'for 1 dag sidan');
  eq(i18n.t('time.days_ago', { count: 3 }), 'for 3 dagar sidan');
  eq(i18n.t('time.days_ago', { count: 0 }), 'for 0 dagar sidan');
  i18n.speak('en-GB', catalogue('en-GB'));
  eq(i18n.t('terms.person', { count: 1 }), '1 person');
  eq(i18n.t('terms.person', { count: 2 }), '2 people');
});
await check('tNode: a placeholder may be an element, and the text around it stays text', () => {
  i18n.speak('en-GB', catalogue('en-GB'));
  // As React draws it: what stands side by side is one run of text, and a Fragment is only what is in it.
  const drawn = (node) => [node].flat(9).flatMap((n) => (n?.type === Fragment ? drawn(n.props.children) : [n]))
    .reduce((out, n) => (typeof n === 'string' && typeof out.at(-1) === 'string' ? [...out.slice(0, -1), out.at(-1) + n] : [...out, n]), []);
  const strong = createElement('strong', null, 'Jellyfin');
  const said = drawn(i18n.tNode('auth.login.sub_on', { server: strong }));
  eq([said.length, said[0], said[1] === strong, said[2]], [3, 'Use your Jellyfin account on ', true, '.']);
  eq(drawn(i18n.tNode('search.no_match', { query: 'x' })), ['Nothing matches “x”.']);
  eq(drawn(i18n.tNode('search.no_match', { query: '<b>x</b>' })), ['Nothing matches “<b>x</b>”.'], 'what stands in for a placeholder is never markup');
  eq(i18n.tNode('no.such.key'), 'no.such.key');
});
await check('tOr: a text the catalogue may not have falls back to what the server said, quietly', () => {
  i18n.speak('nb-NO', catalogue('nb-NO'));
  eq(i18n.tOr('nav.dashboard', 'Dashboard'), 'Oversikt');
  eq(i18n.tOr('settings.appearance.preset_option.nord', 'Nord'), 'Nord');
  eq(i18n.tOr('terms.play', 'x', { count: 2 }), '2 avspillinger');
});
await check('the language in use is known, for Intl and for <html lang>', () => {
  i18n.speak('nn-NO', catalogue('nn-NO'));
  eq(i18n.lang(), 'nn-NO');
  i18n.speak('en-GB', catalogue('en-GB'));
  eq(i18n.lang(), 'en-GB');
});

section('Patch notes');
// The source is CHANGELOG.md (British English); every other language's is changelog/<tag>.md. The app shows the source's
// words for a release a translation lacks, so nothing else notices one left behind: this holds every translation to
// every release before one goes out.
const releases = (file) => [...fs.readFileSync(file, 'utf8').matchAll(/^## \[([^\]]+)\]/gm)].map((m) => m[1]);
const source = releases(path.join(ROOT, 'CHANGELOG.md'));
await check('every language has its Patch notes', () => {
  const missing = i18n.LANGUAGES.map((l) => l.tag).filter((t) => t !== 'en-GB' && !fs.existsSync(path.join(ROOT, `changelog/${t}.md`)));
  eq(missing, [], 'languages with no changelog/<tag>.md');
});
await check('every translated changelog tells every release the source does, in the same order', () => {
  assert(source.length > 0, 'CHANGELOG.md has no release');
  const behind = [];
  for (const { tag } of i18n.LANGUAGES) {
    const file = path.join(ROOT, `changelog/${tag}.md`);
    if (tag === 'en-GB' || !fs.existsSync(file)) continue;
    const told = releases(file);
    const lacks = source.filter((v) => !told.includes(v));
    const extra = told.filter((v) => !source.includes(v));
    if (lacks.length || extra.length) behind.push(`${tag}: lacks ${lacks.join(', ') || 'nothing'}; not in the source ${extra.join(', ') || 'nothing'}`);
    else if (told.join() !== source.join()) behind.push(`${tag}: releases out of order`);
  }
  eq(behind, [], 'translated changelogs out of step with CHANGELOG.md');
});

section('What FinUI is told');
await check('a table reads durations and counts out of a total in every language, in the words its catalogue writes them', async () => {
  // FinUI's table reader knew English and Nordic units only: German, Russian, Japanese durations sorted as text.
  const { textValue } = i18n;
  const fill = (tpl, vars) => tpl.replace(/\{([a-z_]+)\}/g, (_, n) => String(vars[n]));
  for (const l of i18n.LANGUAGES) {
    const c = catalogue(l.tag);
    i18n.speak(l.tag, c, catalogue('en-GB'));
    const u = c.units;
    const text = `${fill(u.days, { count: 2 })} ${fill(u.hours, { count: 4 })}`;
    eq(textValue(text), 2 * 86400 + 4 * 3600, `${l.tag}: ${text}`);
    const of = fill(c.pages.person.of_total, { seen: 5, total: 26 });
    eq(textValue(of), 5, `${l.tag}: ${of}`);
  }
  i18n.speak('en-GB', catalogue('en-GB'));
});

await check('a word beside a number takes the form its language gives that number, in every language', () => {
  // These were two keys chosen by `n === 1`: Polish read "5 wieczory", Russian "2 потоков", Ukrainian "2 людей".
  const KEYS = ['widgets.groups.evenings_word', 'pages.playback.unit_streams', 'pages.recap.genres_word', 'simple.item.unit_people', 'simple.profile.unit.plays'];
  const at = (o, k) => k.split('.').reduce((v, p) => (v == null ? v : v[p]), o);
  for (const l of i18n.LANGUAGES) {
    // French, Spanish, Italian and Portuguese have a `many` for millions alone; the catalogues write it as `other`.
    const rules = new Intl.PluralRules(l.tag);
    const forms = rules.resolvedOptions().pluralCategories.filter((f) => f !== 'many' || rules.select(5) === 'many').sort();
    for (const k of KEYS) {
      const v = at(catalogue(l.tag), k);
      eq(v && typeof v === 'object' ? Object.keys(v).sort() : v, forms, `${l.tag} ${k}`);
    }
  }
  i18n.speak('pl-PL', catalogue('pl-PL'), catalogue('en-GB'));
  eq([1, 2, 5, 22].map((count) => i18n.t('widgets.groups.evenings_word', { count })), ['wieczór', 'wieczory', 'wieczorów', 'wieczory']);
  i18n.speak('en-GB', catalogue('en-GB'));
});

finish();
