// data-table: a sorted header's arrow says which way it sorts. The stylesheet turns the arrow for a descending sort, so the
// arrow must carry the class the stylesheet turns; it once kept the name it had before FinUI, and pointed up whatever the order.
// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { css, load } from './files.mjs';
import { click, runtime } from './render.mjs';

const { words, textValue } = await load('lib/i18n.ts', 'components/ui/data-table.plan.ts');
const { mount, ui, h } = await runtime();

const ROWS = [{ film: 'Sintel', size: '850 MB' }, { film: 'Spring', size: '4.1 GB' }, { film: 'Caminandes', size: '96 MB' }];
const COLUMNS = [{ key: 'film', header: 'Film', cell: (r) => r.film }, { key: 'size', header: 'Size', cell: (r) => r.size }];

test('the arrow a header draws is the one the stylesheet turns for a descending sort', async () => {
  const view = await mount(h(ui.PlainTable, { rows: ROWS, columns: COLUMNS, rowKey: (r) => r.film }));
  const size = () => view.root.querySelectorAll('th')[1];
  const films = () => [...view.root.querySelectorAll('tbody tr')].map((row) => row.cells[0].textContent);
  await click(size().querySelector('button'));
  assert.equal(size().getAttribute('aria-sort'), 'descending', 'numbers largest first');
  assert.deepEqual(films(), ['Spring', 'Sintel', 'Caminandes'], 'by what the cells mean: 4.1 GB is more than 850 MB');
  assert.ok(size().classList.contains('is-sorted'));
  const cls = [...size().querySelector('svg').classList].find((c) => c.startsWith('fui-'));
  const look = css('components/ui/data-table.css');
  assert.match(look, new RegExp(`th\\[aria-sort="descending"\\] \\.${cls} \\{[^}]*rotate\\(180deg\\)`), `.${cls} is turned for a descending sort`);
  assert.match(look, new RegExp(`th\\.is-sorted \\.${cls} \\{`), `.${cls} is lit on the sorted header`);
  await click(size().querySelector('button'));
  assert.equal(size().getAttribute('aria-sort'), 'ascending');
  await click(size().querySelector('button'));
  assert.deepEqual(films(), ROWS.map((r) => r.film), 'a third press gives the first order back');
  view.unmount();
});

// A size column is read back as the language wrote it: Norwegian groups 1 010 MB with a no-break space, and a cell the
// reader could not read turned the whole column into text, sorted by its first letter. Turkish puts the sign first: %42.
test('sizes with a group space and a percentage with its sign first are numbers', async () => {
  const nb = new Intl.NumberFormat('nb-NO');
  words({}, 'nb-NO');
  assert.equal(textValue(`${nb.format(1010)} MB`), 1010 * 1024 ** 2);
  assert.equal(textValue(`${nb.format(1010)} kbps`), 1010 * 1e3);
  words({}, 'tr-TR');
  const pct = new Intl.NumberFormat('tr-TR', { style: 'percent' }).format(0.42);
  assert.equal(textValue(pct), 42, pct);
  words({}, 'en-GB');
});

// Durations and "5 of 26" are read in the words the app hands FinUI (`units`), whatever the language: German "2 T. 4 h",
// Russian "3 ч 12 мин" and Japanese "3時間 12分" were text, and a column of them sorted "10 h" before "2 h".
test('durations and counts out of a total are read in the language the app speaks', async () => {
  const cases = [
    ['de-DE', { days: '{count} T.', hours: '{count} h', minutes: '{count} min', seconds: '{count} s', of: '{seen} von {total}' }, ['2 T. 4 h', 2 * 86400 + 4 * 3600], ['5 von 26', 5]],
    ['ru-RU', { days: '{count} дн.', hours: '{count} ч', minutes: '{count} мин', seconds: '{count} с', of: '{seen} из {total}' }, ['3 ч 12 мин', 3 * 3600 + 12 * 60], ['5 из 26', 5]],
    ['ja-JP', { days: '{count}日', hours: '{count}時間', minutes: '{count}分', seconds: '{count}秒', of: '{total}中{seen}' }, ['3時間 12分', 3 * 3600 + 12 * 60], ['26中5', 5]],
    ['tr-TR', { days: '{count} g', hours: '{count} sa', minutes: '{count} dk', seconds: '{count} sn', of: '{seen} / {total}' }, ['3 sa 12 dk', 3 * 3600 + 12 * 60], ['5 / 26', 5]],
    ['fr-FR', { days: '{count} j', hours: '{count} h', minutes: '{count} min', seconds: '{count} s', of: '{seen} sur {total}' }, ['2 j 4 h', 2 * 86400 + 4 * 3600], ['5 sur 26', 5]],
    ['hi-IN', { days: '{count} दि॰', hours: '{count} घं॰', minutes: '{count} मि॰', seconds: '{count} से॰', of: '{total} में से {seen}' }, ['3 घं॰ 12 मि॰', 3 * 3600 + 12 * 60], ['26 में से 5', 5]],
  ];
  for (const [tag, units, [dur, secs], [of, n]] of cases) {
    words({ units }, tag);
    assert.equal(textValue(dur), secs, `${tag}: ${dur}`);
    assert.equal(textValue(of), n, `${tag}: ${of}`);
    assert.equal(textValue('Big Buck Bunny'), null, `${tag}: a title is text`);
  }
  words({}, 'en-GB');
  assert.equal(textValue('3d 2h'), 3 * 86400 + 2 * 3600, 'English, with no words handed over');
  assert.equal(textValue('48 min'), 48 * 60);
  assert.equal(textValue('3 d 2 t'), 3 * 86400 + 2 * 3600, 'Norwegian, as before');
  assert.equal(textValue('5 av 26'), 5);
});
