/**
 * @fileoverview Headless CSV/XLSX import pipeline behind <csv-rescue-importer>.
 * read file → detect encoding + delimiter → match columns to YOUR schema → validate + clean → records.
 * Zero dependencies, runs in browsers and Node 18+.
 */

import { parseCsv } from '../csv-parser/index.mjs';
import { decodeBytes, detectEncodingCandidates } from '../encoding-detector/index.mjs';
import { detectDialect } from '../dialect-detector/index.mjs';
import { isXlsxBytes, readXlsxWorkbook } from '../xlsx-reader/index.mjs';
import { isFormulaSensitive } from '../diagnostic-engine/index.mjs';
import { normalizeDateString } from '../repair-rules/index.mjs';

/**
 * @typedef {'string'|'number'|'integer'|'email'|'date'|'boolean'|'phone'|'postal'|'enum'} FieldType
 * @typedef {{ key: string, label?: string, type?: FieldType, required?: boolean, aliases?: string[],
 *   options?: string[], unique?: boolean, dateOrder?: 'DMY'|'MDY' }} SchemaField
 * @typedef {{ fields: SchemaField[] }} ImportSchema
 * @typedef {{ field: string, sourceIndex: number, sourceColumn: string|null, matchType: 'exact'|'alias'|'inferred'|'manual'|'unmapped' }} FieldMapping
 */

const norm = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '');
const words = (s) => String(s ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** Turn File / Blob / ArrayBuffer / Uint8Array / string into bytes. */
async function toBytes(input) {
  if (typeof input === 'string') return new TextEncoder().encode(input);
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (input && typeof input.arrayBuffer === 'function') return new Uint8Array(await input.arrayBuffer());
  throw new TypeError('Expected a File, Blob, ArrayBuffer, Uint8Array or string');
}

/**
 * Read a CSV/TSV/semicolon file (any common encoding) or the first sheet of an .xlsx workbook.
 * @returns {Promise<{ headers: string[], rows: string[][], format: 'csv'|'xlsx', encoding: string|null,
 *   delimiter: string|null, sheetNames: string[], warnings: string[] }>}
 */
export async function readTable(input, { sheetName } = {}) {
  const bytes = await toBytes(input);
  const warnings = [];
  if (isXlsxBytes(bytes)) {
    const wb = await readXlsxWorkbook(bytes, { sheetName });
    return {
      headers: wb.headers.map(String),
      rows: wb.rows.map((r) => (r.cells || r).map((c) => (c == null ? '' : String(c)))),
      format: 'xlsx', encoding: null, delimiter: null, sheetNames: wb.sheetNames, warnings,
    };
  }
  const enc = detectEncodingCandidates(bytes);
  const encoding = enc.recommended || 'utf-8';
  const decoded = decodeBytes(bytes, encoding);
  if (decoded.replacementCount > 0) warnings.push(`${decoded.replacementCount} character(s) could not be decoded as ${encoding}.`);
  const dialect = detectDialect(decoded.text);
  const parsed = parseCsv(decoded.text, { delimiter: dialect.delimiter });
  const rows = parsed.rows.filter((r) => !r.isBlank).map((r) => r.cells.map((c) => (c == null ? '' : String(c))));
  if (parsed.parseErrors?.length) warnings.push(`${parsed.parseErrors.length} row(s) had quoting problems and were read as best as possible.`);
  return { headers: parsed.headers.map(String), rows, format: 'csv', encoding, delimiter: dialect.delimiter, sheetNames: [], warnings };
}

/**
 * Match source columns to schema fields. Exact key/label → alias → word overlap ("Email Address" → email).
 * Each source column is used at most once.
 * @param {string[]} headers
 * @param {ImportSchema} schema
 * @returns {FieldMapping[]}
 */
export function suggestMapping(headers, schema) {
  const used = new Set();
  const normHeaders = headers.map(norm);
  const take = (field, idx, matchType) => {
    used.add(idx);
    return { field: field.key, sourceIndex: idx, sourceColumn: headers[idx], matchType };
  };
  const result = new Map();
  const fields = schema.fields || [];
  // pass 1: exact key or label
  for (const f of fields) {
    const idx = normHeaders.findIndex((h, i) => !used.has(i) && (h === norm(f.key) || (f.label && h === norm(f.label))));
    if (idx !== -1) result.set(f.key, take(f, idx, 'exact'));
  }
  // pass 2: aliases
  for (const f of fields) {
    if (result.has(f.key)) continue;
    const aliases = (f.aliases || []).map(norm);
    const idx = normHeaders.findIndex((h, i) => !used.has(i) && aliases.includes(h));
    if (idx !== -1) result.set(f.key, take(f, idx, 'alias'));
  }
  // pass 3: header contains the key/label/alias ("E-mail Address" → email, "Customer Phone No" → phone)
  for (const f of fields) {
    if (result.has(f.key)) continue;
    const needles = [f.key, f.label, ...(f.aliases || [])].map(norm).filter((n) => n.length >= 4);
    const idx = normHeaders.findIndex((h, i) => !used.has(i) && needles.some((n) => h.includes(n)));
    if (idx !== -1) result.set(f.key, take(f, idx, 'inferred'));
  }
  // pass 4: best word overlap (needs at least one shared meaningful word)
  for (const f of fields) {
    if (result.has(f.key)) continue;
    const own = new Set([...words(f.key), ...words(f.label)].filter((w) => w.length > 1));
    const target = new Set([...own, ...(f.aliases || []).flatMap(words)].filter((w) => w.length > 1));
    let best = -1;
    let bestScore = 0;
    headers.forEach((h, i) => {
      if (used.has(i)) return;
      const ws = words(h);
      const overlap = ws.filter((w) => target.has(w)).length;
      // share of the header's words, or of the field's own words ("Monthly MRR (USD)" → mrr)
      const covered = [...own].filter((w) => ws.includes(w)).length;
      const score = Math.max(overlap / Math.max(ws.length, 1), own.size ? covered / own.size : 0);
      if (overlap > 0 && score > bestScore) {
        best = i;
        bestScore = score;
      }
    });
    if (best !== -1 && bestScore >= 0.5) result.set(f.key, take(f, best, 'inferred'));
  }
  return fields.map((f) => result.get(f.key) || { field: f.key, sourceIndex: -1, sourceColumn: null, matchType: 'unmapped' });
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const TRUE_WORDS = new Set(['true', 'yes', 'y', '1', 'on', 'x']);
const FALSE_WORDS = new Set(['false', 'no', 'n', '0', 'off', '']);

/** Convert one cell to the field's type. Returns { value } or { error }. */
export function coerceValue(raw, field) {
  const v = String(raw ?? '').trim();
  const type = field.type || 'string';
  if (v === '') return { value: type === 'boolean' ? false : null };
  switch (type) {
    case 'number':
    case 'integer': {
      // accepts "1,250.50", "$1,250.50", "-$1,250.50", "(1,250.50)", "RM -300", "1.234,56 €"
      let digits = v.replace(/\s/g, '');
      let negative = false;
      if (/^\(.*\)$/.test(digits)) {
        negative = true;
        digits = digits.slice(1, -1);
      }
      // only currency symbols/codes and % may surround the number; "12 apples" stays an error
      const CUR = '(?:[$€£¥₹]|[A-Z]{2,3}\\$?)';
      digits = digits.replace(new RegExp(`^${CUR}`), '');
      if (digits.startsWith('-')) {
        negative = true;
        digits = digits.slice(1);
      }
      digits = digits.replace(new RegExp(`^${CUR}`), '').replace(new RegExp(`(?:${CUR}|%)$`), '');
      // "1.234,56" (European) vs "1,234.56"
      if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(digits) || /^\d+,\d{1,2}$/.test(digits)) digits = digits.replace(/\./g, '').replace(',', '.');
      else digits = digits.replace(/,/g, '');
      if (!/^\d*\.?\d+$/.test(digits)) return { error: `"${v}" is not a number` };
      const n = Number(digits) * (negative ? -1 : 1);
      if (type === 'integer' && !Number.isInteger(n)) return { error: `"${v}" is not a whole number` };
      return { value: n };
    }
    case 'email':
      return EMAIL_RE.test(v) ? { value: v.toLowerCase() } : { error: `"${v}" is not a valid email address` };
    case 'date': {
      const out = normalizeDateString(v, field.dateOrder || 'DMY');
      return /^\d{4}-\d{2}-\d{2}/.test(out) ? { value: out.slice(0, 10) } : { error: `"${v}" is not a recognisable date` };
    }
    case 'boolean': {
      const l = v.toLowerCase();
      if (TRUE_WORDS.has(l)) return { value: true };
      if (FALSE_WORDS.has(l)) return { value: false };
      return { error: `"${v}" is not yes/no` };
    }
    case 'phone': {
      const cleaned = v.replace(/[\s\-.()]/g, '');
      return /^\+?\d{7,15}$/.test(cleaned) ? { value: cleaned } : { error: `"${v}" is not a phone number` };
    }
    case 'postal':
      // keep as text: leading zeros (02138) matter
      return { value: v };
    case 'enum': {
      const opts = field.options || [];
      const hit = opts.find((o) => norm(o) === norm(v));
      return hit !== undefined ? { value: hit } : { error: `"${v}" is not one of: ${opts.join(', ')}` };
    }
    default:
      return { value: v };
  }
}

/**
 * Validate rows against the schema using a mapping.
 * @param {string[][]} rows
 * @param {FieldMapping[]} mapping
 * @param {ImportSchema} schema
 * @param {{ sanitizeFormulas?: boolean }} [options] sanitizeFormulas (default true) prefixes text that
 *   spreadsheets would execute (=, +, -, @) with an apostrophe, so exporting the records later is safe.
 * @returns {{ records: object[], errors: Array<{row: number, field: string, value: string, message: string}>,
 *   validRows: number, invalidRows: number, sanitizedCells: number }}
 */
export function validateRows(rows, mapping, schema, { sanitizeFormulas = true } = {}) {
  const fields = schema.fields || [];
  const byKey = new Map(mapping.map((m) => [m.field, m]));
  const records = [];
  const errors = [];
  const seen = new Map();
  let invalidRows = 0;
  let sanitizedCells = 0;

  rows.forEach((cells, i) => {
    const rowNumber = i + 2; // header is line 1 in the user's spreadsheet
    const record = {};
    let rowOk = true;
    for (const f of fields) {
      const m = byKey.get(f.key);
      const raw = m && m.sourceIndex >= 0 ? cells[m.sourceIndex] ?? '' : '';
      const { value, error } = coerceValue(raw, f);
      if (error) {
        errors.push({ row: rowNumber, field: f.key, value: String(raw), message: error });
        rowOk = false;
        continue;
      }
      if (f.required && (value === null || value === '')) {
        errors.push({ row: rowNumber, field: f.key, value: '', message: `${f.label || f.key} is required` });
        rowOk = false;
        continue;
      }
      let out = value;
      if (sanitizeFormulas && typeof out === 'string' && isFormulaSensitive(out)) {
        out = `'${out}`;
        sanitizedCells++;
      }
      if (f.unique && out !== null && out !== '') {
        const k = `${f.key}\u0000${String(out).toLowerCase()}`;
        if (seen.has(k)) {
          errors.push({ row: rowNumber, field: f.key, value: String(raw), message: `duplicate of row ${seen.get(k)}` });
          rowOk = false;
        } else seen.set(k, rowNumber);
      }
      record[f.key] = out;
    }
    if (rowOk) records.push(record);
    else invalidRows++;
  });
  return { records, errors, validRows: records.length, invalidRows, sanitizedCells };
}

/**
 * One call: read, auto-map, validate.
 * @param {File|Blob|ArrayBuffer|Uint8Array|string} input
 * @param {ImportSchema} schema
 * @param {{ mapping?: FieldMapping[], sanitizeFormulas?: boolean, sheetName?: string }} [options]
 */
export async function importTable(input, schema, options = {}) {
  const table = await readTable(input, options);
  const mapping = options.mapping || suggestMapping(table.headers, schema);
  const missingRequired = (schema.fields || [])
    .filter((f) => f.required && !mapping.some((m) => m.field === f.key && m.sourceIndex >= 0))
    .map((f) => f.key);
  const result = validateRows(table.rows, mapping, schema, options);
  return {
    ...result,
    mapping,
    missingRequired,
    meta: { format: table.format, encoding: table.encoding, delimiter: table.delimiter, sheetNames: table.sheetNames, totalRows: table.rows.length, warnings: table.warnings, headers: table.headers },
  };
}
