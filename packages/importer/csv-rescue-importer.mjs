/**
 * <csv-rescue-importer> — drop-in CSV / Excel import widget (open-source alternative to hosted importers).
 *
 *   <script type="module" src="…/packages/importer/csv-rescue-importer.mjs"></script>
 *   <csv-rescue-importer id="imp"></csv-rescue-importer>
 *   imp.schema = { fields: [{ key: 'email', label: 'Email', type: 'email', required: true }, …] };
 *   imp.addEventListener('csvrescue-complete', (e) => save(e.detail.records));
 *
 * Attributes: schema (JSON), max-file-mb (default 50), sanitize-formulas="false", submit-label.
 * Events: csvrescue-loaded, csvrescue-complete { records, errors, mapping, meta }, csvrescue-error { message }.
 * Theming: --csvr-accent, --csvr-bg, --csvr-fg, --csvr-muted, --csvr-border, --csvr-danger, --csvr-radius, --csvr-font.
 * Everything runs in the browser; the file never leaves the page.
 */

import { readTable, suggestMapping, validateRows } from './core.mjs';
import { serializeCsv } from '../csv-parser/index.mjs';

const STYLE = `
:host { --_accent: var(--csvr-accent, #2563eb); --_bg: var(--csvr-bg, #ffffff); --_fg: var(--csvr-fg, #1f2937);
  --_muted: var(--csvr-muted, #6b7280); --_border: var(--csvr-border, #d1d5db); --_danger: var(--csvr-danger, #b91c1c);
  --_ok: var(--csvr-ok, #15803d); --_radius: var(--csvr-radius, 10px);
  display: block; font: 14px/1.5 var(--csvr-font, system-ui, -apple-system, "Segoe UI", sans-serif); color: var(--_fg); }
@media (prefers-color-scheme: dark) { :host { --_bg: var(--csvr-bg, #111827); --_fg: var(--csvr-fg, #e5e7eb);
  --_muted: var(--csvr-muted, #9ca3af); --_border: var(--csvr-border, #374151); --_danger: var(--csvr-danger, #f87171); --_ok: var(--csvr-ok, #4ade80); } }
.card { background: var(--_bg); border: 1px solid var(--_border); border-radius: var(--_radius); padding: 20px; display: grid; gap: 14px; }
h2 { font-size: 16px; margin: 0; } p { margin: 0; } .muted { color: var(--_muted); }
.drop { border: 2px dashed var(--_border); border-radius: var(--_radius); padding: 36px 16px; text-align: center; cursor: pointer; display: grid; gap: 6px; }
.drop:hover, .drop.over, .drop:focus-visible { border-color: var(--_accent); outline: none; }
.table-wrap { overflow-x: auto; border: 1px solid var(--_border); border-radius: calc(var(--_radius) - 4px); }
table { border-collapse: collapse; width: 100%; } th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--_border); vertical-align: top; }
th { font-weight: 600; font-size: 12px; color: var(--_muted); } tr:last-child td { border-bottom: none; }
td:first-child { white-space: nowrap; }
select { font: inherit; padding: 5px 8px; border-radius: 6px; border: 1px solid var(--_border); background: var(--_bg); color: var(--_fg); max-width: 260px; }
.req { color: var(--_danger); } .badge { font-size: 11px; padding: 1px 7px; border-radius: 99px; border: 1px solid var(--_border); color: var(--_muted); white-space: nowrap; }
.badge.ok { color: var(--_ok); border-color: currentColor; } .sample { color: var(--_muted); font-size: 12px; overflow-wrap: anywhere; }
.row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; justify-content: flex-end; }
button { font: inherit; border-radius: 8px; padding: 8px 14px; border: 1px solid var(--_border); background: transparent; color: var(--_fg); cursor: pointer; }
button.primary { background: var(--_accent); border-color: var(--_accent); color: #fff; font-weight: 600; }
button:disabled { opacity: .5; cursor: not-allowed; } button:focus-visible, select:focus-visible { outline: 2px solid var(--_accent); outline-offset: 2px; }
.err { color: var(--_danger); } .stats { display: flex; gap: 18px; flex-wrap: wrap; } .stats b { font-size: 20px; display: block; }
`;

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

const fmt = (n) => Number(n).toLocaleString();
const BADGE = { exact: 'exact match', alias: 'known alias', inferred: 'auto-matched', manual: 'you chose', unmapped: '' };

export class CsvRescueImporter extends HTMLElement {
  static get observedAttributes() { return ['schema']; }

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._schema = { fields: [] };
    this.reset();
  }

  get schema() { return this._schema; }
  set schema(value) {
    this._schema = typeof value === 'string' ? JSON.parse(value) : value || { fields: [] };
    if (this._table) this._mapping = suggestMapping(this._table.headers, this._schema);
    this._render();
  }

  attributeChangedCallback(name, _old, value) {
    if (name === 'schema' && value) {
      try { this.schema = value; } catch (err) { this._fail(`Invalid schema attribute: ${err.message}`); }
    }
  }

  connectedCallback() { this._render(); }

  /** Back to the upload step. */
  reset() {
    this._step = 'upload';
    this._table = null;
    this._mapping = null;
    this._result = null;
    this._error = '';
    this._render();
  }

  /** Load a File/Blob programmatically (same as dropping it). */
  async importFile(file) {
    this._error = '';
    const maxMb = Number(this.getAttribute('max-file-mb') || 50);
    if (file.size > maxMb * 1024 * 1024) return this._fail(`That file is ${fmt(Math.round(file.size / 1048576))} MB; the limit is ${maxMb} MB.`);
    this._busy = `Reading ${file.name}…`;
    this._render();
    try {
      this._table = await readTable(file);
      this._fileName = file.name;
      this._busy = '';
      if (!this._table.headers.length || !this._table.rows.length) return this._fail('No rows found. Check that the first line holds the column names.');
      this._mapping = suggestMapping(this._table.headers, this._schema);
      this._step = 'map';
      this._emit('csvrescue-loaded', { fileName: file.name, meta: this._meta() });
      this._render();
    } catch (err) {
      this._busy = '';
      this._fail(`Could not read ${file.name}: ${err.message}`);
    }
  }

  _meta() {
    const t = this._table;
    return t ? { fileName: this._fileName, format: t.format, encoding: t.encoding, delimiter: t.delimiter, sheetNames: t.sheetNames, totalRows: t.rows.length, headers: t.headers, warnings: t.warnings } : null;
  }

  _fail(message) {
    this._error = message;
    this._emit('csvrescue-error', { message });
    this._render();
  }

  _emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }

  _missingRequired() {
    return (this._schema.fields || []).filter((f) => f.required && !this._mapping.some((m) => m.field === f.key && m.sourceIndex >= 0));
  }

  _validate() {
    const sanitizeFormulas = this.getAttribute('sanitize-formulas') !== 'false';
    this._result = validateRows(this._table.rows, this._mapping, this._schema, { sanitizeFormulas });
    this._step = 'review';
    this._render();
  }

  _complete() {
    const r = this._result;
    this._emit('csvrescue-complete', { records: r.records, errors: r.errors, mapping: this._mapping, meta: this._meta() });
    this._step = 'done';
    this._render();
  }

  _downloadProblems() {
    const badRows = [...new Set(this._result.errors.map((e) => e.row))];
    const notes = new Map();
    for (const e of this._result.errors) notes.set(e.row, [...(notes.get(e.row) || []), `${e.field}: ${e.message}`]);
    const headers = [...this._table.headers, 'problems'];
    const rows = badRows.map((r) => [...this._table.rows[r - 2], notes.get(r).join('; ')]);
    const csv = serializeCsv(headers, rows);
    const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
    const a = h('a', { href: url, download: `${(this._fileName || 'import').replace(/\.[^.]+$/, '')}-problems.csv` });
    this.shadowRoot.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  _render() {
    if (!this.shadowRoot) return;
    const root = this.shadowRoot;
    root.replaceChildren(h('style', {}, STYLE));
    const card = h('div', { class: 'card', part: 'card' });
    root.append(card);
    const status = h('p', { role: 'status', 'aria-live': 'polite', class: this._error ? 'err' : 'muted' }, this._error || this._busy || '');

    if (this._step === 'upload') {
      const input = h('input', { type: 'file', accept: '.csv,.tsv,.txt,.xlsx', hidden: true, onchange: (e) => e.target.files[0] && this.importFile(e.target.files[0]) });
      const drop = h('div', {
        class: 'drop', role: 'button', tabindex: '0', 'aria-label': 'Choose a CSV or Excel file to import', part: 'dropzone',
        onclick: () => input.click(),
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } },
        ondragover: (e) => { e.preventDefault(); drop.classList.add('over'); },
        ondragleave: () => drop.classList.remove('over'),
        ondrop: (e) => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer?.files?.[0]; if (f) this.importFile(f); },
      },
      h('strong', {}, 'Drop a file here or click to choose'),
      h('span', { class: 'muted' }, 'CSV, TSV, semicolon-separated or Excel (.xlsx), in any common encoding. The file stays in your browser.'));
      card.append(h('h2', {}, 'Import data'), drop, input, status);
      return;
    }

    const t = this._table;
    if (this._step === 'map') {
      const missing = this._missingRequired();
      const body = (this._schema.fields || []).map((f) => {
        const m = this._mapping.find((x) => x.field === f.key);
        const select = h('select', {
          'aria-label': `Column for ${f.label || f.key}`,
          onchange: (e) => {
            const idx = Number(e.target.value);
            for (const other of this._mapping) if (other.field !== f.key && other.sourceIndex === idx && idx >= 0) Object.assign(other, { sourceIndex: -1, sourceColumn: null, matchType: 'unmapped' });
            Object.assign(m, { sourceIndex: idx, sourceColumn: idx >= 0 ? t.headers[idx] : null, matchType: idx >= 0 ? 'manual' : 'unmapped' });
            this._render();
          },
        }, h('option', { value: '-1' }, '— not in my file —'), t.headers.map((hd, i) => h('option', { value: String(i), selected: m.sourceIndex === i }, hd || `Column ${i + 1}`)));
        const samples = m.sourceIndex >= 0 ? t.rows.map((r) => r[m.sourceIndex]).filter((v) => v !== '' && v != null).slice(0, 3).join(' · ') : '';
        return h('tr', {},
          h('td', {}, f.label || f.key, f.required ? h('span', { class: 'req', title: 'required' }, ' *') : ''),
          h('td', {}, select),
          h('td', {}, m.matchType !== 'unmapped' ? h('span', { class: `badge${m.matchType === 'manual' ? '' : ' ok'}` }, BADGE[m.matchType]) : ''),
          h('td', { class: 'sample' }, samples));
      });
      card.append(
        h('h2', {}, `Match your columns · ${this._fileName}`),
        h('p', { class: 'muted' }, `${fmt(t.rows.length)} rows · ${t.format === 'xlsx' ? `Excel sheet "${t.sheetNames[0]}"` : `${t.encoding}, "${t.delimiter === '\t' ? 'tab' : t.delimiter}"-separated`}${t.warnings.length ? ` · ${t.warnings.join(' ')}` : ''}`),
        h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Field'), h('th', {}, 'Column in your file'), h('th', {}, ''), h('th', {}, 'Examples'))), h('tbody', {}, body))),
        missing.length ? h('p', { class: 'err' }, `Choose a column for: ${missing.map((f) => f.label || f.key).join(', ')}`) : '',
        status,
        h('div', { class: 'row' },
          h('button', { onclick: () => this.reset() }, 'Choose another file'),
          h('button', { class: 'primary', disabled: missing.length > 0, onclick: () => this._validate() }, 'Check rows')));
      return;
    }

    if (this._step === 'review') {
      const r = this._result;
      const shown = r.errors.slice(0, 50);
      card.append(
        h('h2', {}, 'Review'),
        h('div', { class: 'stats' },
          h('div', {}, h('b', {}, fmt(r.validRows)), h('span', { class: 'muted' }, r.validRows === 1 ? 'row ready' : 'rows ready')),
          h('div', {}, h('b', { class: r.invalidRows ? 'err' : '' }, fmt(r.invalidRows)), h('span', { class: 'muted' }, r.invalidRows === 1 ? 'row with problems' : 'rows with problems')),
          r.sanitizedCells ? h('div', {}, h('b', {}, fmt(r.sanitizedCells)), h('span', { class: 'muted' }, r.sanitizedCells === 1 ? 'formula-like cell made safe' : 'formula-like cells made safe')) : ''),
        r.errors.length
          ? h('div', { class: 'table-wrap' }, h('table', {},
              h('thead', {}, h('tr', {}, h('th', {}, 'Row'), h('th', {}, 'Field'), h('th', {}, 'Value'), h('th', {}, 'Problem'))),
              h('tbody', {}, shown.map((e) => h('tr', {}, h('td', {}, e.row), h('td', {}, e.field), h('td', { class: 'sample' }, e.value), h('td', {}, e.message))))))
          : h('p', {}, 'Every row passed.'),
        r.errors.length > shown.length ? h('p', { class: 'muted' }, `Showing the first ${shown.length} of ${fmt(r.errors.length)} problems.`) : '',
        status,
        h('div', { class: 'row' },
          h('button', { onclick: () => { this._step = 'map'; this._render(); } }, 'Back to columns'),
          r.invalidRows ? h('button', { onclick: () => this._downloadProblems() }, 'Download rows with problems (CSV)') : '',
          h('button', { class: 'primary', disabled: r.validRows === 0, onclick: () => this._complete() },
            this.getAttribute('submit-label') || `Import ${fmt(r.validRows)} row${r.validRows === 1 ? '' : 's'}`)));
      return;
    }

    card.append(
      h('h2', {}, 'Done'),
      h('p', {}, `Imported ${fmt(this._result.validRows)} row${this._result.validRows === 1 ? '' : 's'} from ${this._fileName}.`),
      h('div', { class: 'row' }, h('button', { onclick: () => this.reset() }, 'Import another file')));
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('csv-rescue-importer')) {
  customElements.define('csv-rescue-importer', CsvRescueImporter);
}
