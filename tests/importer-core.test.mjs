import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { coerceValue, importTable, readTable, suggestMapping, validateRows } from '../packages/importer/core.mjs';

const fixture = (p) => fs.readFileSync(fileURLToPath(new URL(`../fixtures/${p}`, import.meta.url)));

const SCHEMA = {
  fields: [
    { key: 'email', label: 'Email', type: 'email', required: true, unique: true, aliases: ['mail'] },
    { key: 'name', label: 'Full name', required: true },
    { key: 'zip', label: 'ZIP', type: 'postal', aliases: ['postcode', 'postal code', 'zip_code'] },
    { key: 'signup', label: 'Signup date', type: 'date' },
    { key: 'plan', label: 'Plan', type: 'enum', options: ['Free', 'Pro', 'Team'] },
    { key: 'mrr', label: 'MRR', type: 'number' },
  ],
};

test('suggestMapping: exact, alias, contained and word-overlap matches, each column used once', () => {
  const headers = ['E-mail Address', 'Full Name', 'Postcode', 'Signup Date', 'Plan', 'Monthly MRR (USD)', 'Notes'];
  const m = Object.fromEntries(suggestMapping(headers, SCHEMA).map((x) => [x.field, x]));
  assert.equal(m.name.matchType, 'exact');
  assert.equal(m.signup.sourceColumn, 'Signup Date');
  assert.equal(m.zip.matchType, 'alias');
  assert.equal(m.email.sourceColumn, 'E-mail Address');
  assert.equal(m.email.matchType, 'inferred');
  assert.equal(m.mrr.sourceColumn, 'Monthly MRR (USD)');
  assert.equal(new Set(Object.values(m).map((x) => x.sourceIndex)).size, 6);
});

test('suggestMapping leaves fields unmapped rather than guessing', () => {
  const m = suggestMapping(['foo', 'bar'], SCHEMA);
  assert.ok(m.every((x) => x.matchType === 'unmapped' && x.sourceIndex === -1));
});

test('coerceValue handles real-world numbers, dates, booleans, enums and postal codes', () => {
  const num = { type: 'number' };
  assert.equal(coerceValue('$1,250.50', num).value, 1250.5);
  assert.equal(coerceValue('-$1,250.50', num).value, -1250.5);
  assert.equal(coerceValue('(300)', num).value, -300);
  assert.equal(coerceValue('1.234,56 €', num).value, 1234.56);
  assert.equal(coerceValue('RM -300', num).value, -300);
  assert.match(coerceValue('12 apples', num).error, /not a number/);
  assert.match(coerceValue('2.5', { type: 'integer' }).error, /whole number/);
  assert.equal(coerceValue('31/12/2026', { type: 'date' }).value, '2026-12-31');
  assert.equal(coerceValue('12/31/2026', { type: 'date', dateOrder: 'MDY' }).value, '2026-12-31');
  assert.match(coerceValue('31/02/2026', { type: 'date' }).error, /date/);
  assert.equal(coerceValue('Yes', { type: 'boolean' }).value, true);
  assert.equal(coerceValue('pro', { type: 'enum', options: ['Free', 'Pro'] }).value, 'Pro');
  assert.equal(coerceValue('02138', { type: 'postal' }).value, '02138');
  assert.equal(coerceValue('415.555.0198', { type: 'phone' }).value, '4155550198');
});

test('validateRows: required, invalid, duplicate and formula-injection handling with spreadsheet row numbers', () => {
  const headers = ['Email', 'Full name', 'ZIP', 'Signup date', 'Plan', 'MRR'];
  const rows = [
    ['ann@example.com', 'Ann', '02138', '2026-01-05', 'pro', '$49'],
    ['not-an-email', 'Bob', '', '', 'Free', '0'],
    ['ANN@example.com', 'Ann again', '', '', 'Team', '10'],
    ['cy@example.com', '=HYPERLINK("http://evil.example","click")', '', '', '', ''],
    ['dee@example.com', '', '', '', 'Gold', ''],
  ];
  const r = validateRows(rows, suggestMapping(headers, SCHEMA), SCHEMA);
  assert.equal(r.validRows, 2);
  assert.equal(r.invalidRows, 3);
  assert.deepEqual(r.records[0], { email: 'ann@example.com', name: 'Ann', zip: '02138', signup: '2026-01-05', plan: 'Pro', mrr: 49 });
  assert.equal(r.records[1].name, `'=HYPERLINK("http://evil.example","click")`);
  assert.equal(r.sanitizedCells, 1);
  const msgs = r.errors.map((e) => `${e.row}:${e.field}:${e.message}`);
  assert.ok(msgs.includes('3:email:"not-an-email" is not a valid email address'));
  assert.ok(msgs.includes('4:email:duplicate of row 2'));
  assert.ok(msgs.includes('6:name:Full name is required'));
  assert.ok(msgs.some((m) => m.startsWith('6:plan:"Gold" is not one of')));
});

test('formula sanitising can be turned off', () => {
  const schema = { fields: [{ key: 'v' }] };
  const r = validateRows([['=1+1']], [{ field: 'v', sourceIndex: 0 }], schema, { sanitizeFormulas: false });
  assert.equal(r.records[0].v, '=1+1');
});

test('importTable reads a European windows-1252 semicolon CSV end to end', async () => {
  // "Email;Name;Amount\nzoe@example.com;Zoë Café;1.234,50\n" in windows-1252 (ë = 0xEB, é = 0xE9)
  const text = 'Email;Name;Amount\nzoe@example.com;Zoë Café;1.234,50\n';
  const bytes = Uint8Array.from(text, (ch) => ch.charCodeAt(0));
  const schema = { fields: [{ key: 'email', type: 'email', required: true }, { key: 'name' }, { key: 'amount', type: 'number' }] };
  const r = await importTable(bytes, schema);
  assert.equal(r.meta.delimiter, ';');
  assert.deepEqual(r.records, [{ email: 'zoe@example.com', name: 'Zoë Café', amount: 1234.5 }]);
  assert.deepEqual(r.missingRequired, []);
});

test('importTable reads the first sheet of an .xlsx workbook and reports missing required columns', async () => {
  const schema = { fields: [...SCHEMA.fields, { key: 'company', label: 'Company', required: true }] };
  const r = await importTable(fixture('vendor/us_orders_sample.xlsx'), schema);
  assert.equal(r.meta.format, 'xlsx');
  assert.deepEqual(r.meta.sheetNames, ['US_Orders', 'Supplier_Catalog']);
  assert.deepEqual(r.missingRequired, ['company'], 'no company column in this sheet');
  const col = (field) => r.mapping.find((m) => m.field === field).sourceColumn;
  assert.equal(col('zip'), 'zip_code');
  assert.equal(col('name'), 'customer_name');
  assert.equal(col('mrr'), null, 'nothing resembling MRR');
});

test('readTable reads a plain CSV fixture', async () => {
  const t = await readTable(fixture('valid/clean_orders.csv'));
  assert.equal(t.format, 'csv');
  assert.ok(t.headers.includes('email'));
  assert.ok(t.rows.length >= 1);
});
