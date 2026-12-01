# CSV Rescue v2.0


https://github.com/user-attachments/assets/8e9a09b9-98d8-4f77-80d7-59ce1bbf5abe


![CSV Rescue Demo](docs/media/csv-rescue-demo.gif)

> **Fix messy CSV files without guessing.**  
> A local-first CSV repair and data-cleaning workspace for people who work with spreadsheets, not code — powered by a v2.0 plugin-extensible streaming & incremental engine.

**Core workflow:** `Diagnose → Explain → Preview → Repair → Verify → Export`

---

[![csv-rescue MCP server – quality and maintenance score on Glama](https://glama.ai/mcp/servers/waterdolphinkiller/csv-rescue/badges/card.svg)](https://glama.ai/mcp/servers/waterdolphinkiller/csv-rescue)

## What's New in v2.0 Engine

1. **Plugin Registry Architecture (`packages/plugin-registry`)**: Register custom diagnostics (`registerDiagnostic`), custom repair rules with declarative parameter schema validation (`registerRule`), custom Region Packs (`registerRegionPack` — built-in `MY`, `SG`, `US`, `CN`), Business Data Packs (`registerBusinessPack`), and NL Plan Providers (`registerPlanProvider`) without touching core source files.
2. **Web Worker Streaming & Cancellable Kernel**: Chunked streaming CSV parser (`parseCsvStream`) with native `AbortSignal` support and an inline background Web Worker in the browser with live progress & instant cancel.
3. **Incremental Column-Scoped Diagnostics (`runDiagnosticsIncremental`)**: When a cleaning rule edits specific columns (e.g. lowercasing emails, normalizing dates or phones), CSV Rescue only re-profiles and re-scans those dirty columns instead of rescanning the entire table (**13.7x–23.7x faster**).
4. **Compact Patch-Based Undo/Redo (`applyInversePatch`)**: Records compact cell/row inverse patches instead of deep-cloning 100,000 rows on every edit (**1.6 ms** undo on 100k rows).
5. **True Fixed-Row-Height Virtual Scrolling Grid**: Smoothly scrolls through 100,000+ rows while rendering only ~30 DOM rows in the viewport.

---

## Reproducible Local Benchmarks (Node.js 18, `npm run benchmark`)

| Dataset | Rows | File Size | Stream Parse | Full Diagnostics | Incremental 1-Col Re-Diag | Speedup | Rule Apply | Patch Undo |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| S1 (1k) | 1,000 | 80.9 KB | 27.5 ms | 16.5 ms | 1.0 ms | **16.8x** | 1.8 ms | 0.3 ms |
| S2 (20k) | 20,000 | 1.67 MB | 140.8 ms | 192.7 ms | 8.1 ms | **23.7x** | 4.4 ms | 0.8 ms |
| M1 (100k) | 100,000 | 8.46 MB | 487.6 ms | 621.8 ms | 45.3 ms | **13.7x** | 14.9 ms | 1.6 ms |

- **Mid-stream `AbortController` cancellation on 100,000 rows:** `2.76 ms` (target ≤ 500 ms).
- Re-run on your own machine anytime via `npm run benchmark`.

---

## Embed a CSV / Excel Importer in Your App

`<csv-rescue-importer>` is a drop-in, framework-free web component: an open-source alternative to hosted CSV importers. Your users drop a CSV, TSV, semicolon file or `.xlsx` sheet in any common encoding; the component matches their columns to **your** schema, checks every row, and hands your app clean JSON. The file never leaves the browser.

```html
<script type="module" src="https://cdn.jsdelivr.net/gh/waterdolphinkiller/csv-rescue@main/packages/importer/csv-rescue-importer.mjs"></script>

<csv-rescue-importer id="importer"></csv-rescue-importer>
<script type="module">
  const importer = document.getElementById('importer');
  importer.schema = {
    fields: [
      { key: 'email', label: 'Email', type: 'email', required: true, unique: true },
      { key: 'name', label: 'Full name', required: true, aliases: ['customer name'] },
      { key: 'zip', label: 'ZIP code', type: 'postal' },          // keeps leading zeros: 02138
      { key: 'signup', label: 'Signup date', type: 'date', dateOrder: 'MDY' },
      { key: 'plan', label: 'Plan', type: 'enum', options: ['Free', 'Pro', 'Team'] },
      { key: 'mrr', label: 'MRR', type: 'number' },               // "$1,250.50", "(300)", "1.234,56 €"
    ],
  };
  importer.addEventListener('csvrescue-complete', (e) => saveToYourApi(e.detail.records));
</script>
```

What your users get, in three steps:

1. **Upload**: drag and drop or click. Encoding (UTF-8, UTF-16, Windows-1252 and more) and delimiter are detected automatically; for Excel the first sheet is read.
2. **Match columns**: each field is matched automatically (exact name, your `aliases`, or a close match such as "E-mail Address" → email), with sample values shown, and can be changed from a dropdown. Required fields must be matched before continuing.
3. **Review**: rows that fail validation are listed with their spreadsheet row number and a plain-English reason. Valid rows can be imported right away, and the rows with problems can be downloaded as a CSV with a `problems` column to send back for fixing.

| Field `type` | Accepts | Your app receives |
|---|---|---|
| `string` (default) | anything | trimmed text |
| `number`, `integer` | `1,250.50`, `$1,250.50`, `(300)`, `RM -300`, `1.234,56 €` | number |
| `email` | valid addresses | lower-cased address |
| `date` | ISO and day-first dates; set `dateOrder: 'MDY'` for US files | `YYYY-MM-DD` |
| `boolean` | yes/no, true/false, 1/0, y/n, x | `true` / `false` |
| `phone` | 7–15 digits with spaces, dots, dashes or `+` | digits only |
| `postal` | anything | text, leading zeros kept |
| `enum` | one of `options` (case-insensitive) | the option as written in the schema |

Other options: `required`, `unique` (duplicates are reported with the row they repeat), `aliases`. Text that spreadsheets would execute (`=`, `+`, `-`, `@`) is prefixed with `'` so exporting the records later is safe (`sanitize-formulas="false"` turns this off).

**Attributes:** `schema` (JSON), `max-file-mb` (default 50), `sanitize-formulas`, `submit-label`. **Events:** `csvrescue-loaded`, `csvrescue-complete` (`{ records, errors, mapping, meta }`), `csvrescue-error`. **Methods:** `reset()`, `importFile(file)`. **Theming:** CSS custom properties `--csvr-accent`, `--csvr-bg`, `--csvr-fg`, `--csvr-muted`, `--csvr-border`, `--csvr-danger`, `--csvr-radius`, `--csvr-font`; dark mode follows the system.

Prefer no UI? The same pipeline is available headless (browser or Node): `import { importTable } from 'csv-rescue/importer/core'`, then `await importTable(file, schema)` returns `{ records, errors, mapping, missingRequired, meta }`.

Try it locally: serve the repo (for example `npx serve .`) and open `apps/importer-demo/index.html`.

## Quick Start

### 1. Open the Local Web App (Zero Build / Zero Server)
Open `apps/web/index.html` directly in any modern browser. Try the 3 built-in samples (**Broken Orders**, **Vendor Products**, **CRM Contacts**) or click **100k-Row Stress Test** to test Web Worker streaming + Virtual Scrolling live.

### 2. Run Automated Tests & Benchmarks (Node.js 18+)
```bash
npm test
npm run benchmark
npm run build:web
```

### 3. Extend with Custom Plugins
```js
import { defaultRegistry } from './packages/plugin-registry/index.mjs';

defaultRegistry.registerRegionPack({
  id: 'ID',
  name: 'Indonesia',
  dialCode: '+62',
  normalizePhone(cleaned) {
    return cleaned.startsWith('08') ? `+62${cleaned.slice(1)}` : null;
  },
});
```

### 4. Local CLI
```bash
node apps/cli/csv-rescue.mjs diagnose fixtures/malformed/broken_orders.csv
node apps/cli/csv-rescue.mjs clean fixtures/malformed/broken_orders.csv \
  --out cleaned.csv --remove-blanks --trim --dedupe \
  --formula-protect prefix_quote --receipt receipt.html
```

---

## AI-Friendly Agent API & Zero-Dependency MCP Server

CSV Rescue ships with a token-efficient Agent SDK (`packages/agent-api`), a zero-dependency Stdio **MCP Server** (`apps/mcp-server/index.mjs`), CLI `--agent` mode, and `llms.txt`:

- **4 MCP Tools:** `csv_inspect`, `csv_preview_pipeline` (pure `dryRun`), `csv_execute_pipeline`, `csv_diff_or_merge`
- **Token-Efficient:** Bounded sample counts keep `csv_inspect` under ~5 KB even on 20,000+ row CSVs.
- **Self-Healing Errors:** Invalid `ruleId` or column names return `validRuleIds`, `validColumns`, and `closestMatch` so agents self-correct in one retry.

```json
{
  "mcpServers": {
    "csv-rescue": {
      "command": "node",
      "args": ["/path/to/csv-rescue/apps/mcp-server/index.mjs"]
    }
  }
}
```

---

## License

MIT License — see [LICENSE](./LICENSE).
