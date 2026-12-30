import assert from 'node:assert/strict';
import test from 'node:test';
import { applyTransforms, buildItem } from '../src/extract.js';

const PAGE = 'https://shop.test/category/lamps?page=2';
const apply = (value, ...steps) => applyTransforms(value, steps, PAGE);

test('number reads both decimal styles', () => {
  const comma = { type: 'number', decimal: ',' };
  const dot = { type: 'number', decimal: '.' };
  assert.equal(apply('$ 12.500,50', comma), 12500.5);
  assert.equal(apply('ARS 1.234.567', comma), 1234567);
  assert.equal(apply('$1,299.00', dot), 1299);
  assert.equal(apply('Price: 15.', dot), 15);
  assert.equal(apply('Log in to see prices', comma), null);
});

test('largest_srcset picks by width or density', () => {
  const step = { type: 'largest_srcset' };
  assert.equal(apply('/a.webp 300w, /b.webp 900w, /c.webp 600w', step), '/b.webp');
  assert.equal(apply('/a.webp, /b.webp 2x', step), '/b.webp');
  assert.equal(apply('/w_300,h_300/a.webp 300w, /w_900,h_900/a.webp 900w', step), '/w_900,h_900/a.webp');
  assert.equal(apply('/only.webp', step), '/only.webp');
});

test('the remaining transforms', () => {
  assert.equal(apply('/img/a.webp', { type: 'absolute_url' }), 'https://shop.test/img/a.webp');
  assert.equal(apply('http://', { type: 'absolute_url' }), null);
  assert.equal(apply(PAGE, { type: 'match', pattern: '/category/([^/?]+)' }), 'lamps');
  assert.equal(apply('none', { type: 'match', pattern: '\\d+' }), null);
  assert.equal(apply('table-lamps-new', { type: 'replace', pattern: '-', with: ' ' }), 'table lamps new');
  assert.equal(apply('  In Stock ', { type: 'lowercase' }), 'in stock');
});

test('a chain stops at the first empty value', () => {
  assert.equal(apply('abc', { type: 'match', pattern: '\\d+' }, { type: 'lowercase' }), null);
  assert.equal(apply(null, { type: 'lowercase' }), null);
});

test('buildItem lists missing required fields and keeps falsy values', () => {
  const fields = {
    title: { from: 'text', transform: [], required: true },
    stock: { from: 'text', transform: [{ type: 'number', decimal: '.' }], required: true },
    note: { from: 'text', transform: [], required: false },
    active: { from: 'constant', value: false },
  };
  assert.deepEqual(buildItem({ title: '  ', stock: '0', note: null }, fields, PAGE), {
    item: { title: null, stock: 0, note: null, active: false },
    missing: ['title'],
  });
});
