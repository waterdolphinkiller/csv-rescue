import test from 'node:test';
import assert from 'node:assert/strict';

import { decodeBytes } from '../packages/encoding-detector/index.mjs';
import { detectDialect } from '../packages/dialect-detector/index.mjs';
import { parseCsv } from '../packages/csv-parser/index.mjs';

// WHATWG Encoding Standard: bytes 0x80-0x9F in windows-1252 (the only range that differs from Latin-1).
const WIN1252_80_9F = [
  0x20ac, 0x0081, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x008d, 0x017d, 0x008f,
  0x0090, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x009d, 0x017e, 0x0178,
];

// Some Node versions / ICU builds decode the 'windows-1252' label like ISO-8859-1 (0x80 -> U+0080).
// Simulate such a runtime to prove decodeBytes does not depend on it.
class Latin1OnlyTextDecoder {
  constructor(label = 'utf-8', options) {
    this.real = new RealTextDecoder(label, options);
    this.latin1 = /^(windows-1252|cp1252|latin1|iso-8859-1)$/i.test(label);
  }
  decode(bytes) {
    return this.latin1 ? String.fromCharCode(...bytes) : this.real.decode(bytes);
  }
}
const RealTextDecoder = globalThis.TextDecoder;

function withLatin1OnlyRuntime(fn) {
  globalThis.TextDecoder = Latin1OnlyTextDecoder;
  try {
    return fn();
  } finally {
    globalThis.TextDecoder = RealTextDecoder;
  }
}

test('windows-1252 bytes 0x80-0x9F decode per the WHATWG table, whatever the runtime does', () => {
  const bytes = new Uint8Array(Array.from({ length: 32 }, (_, i) => 0x80 + i));
  const expected = String.fromCodePoint(...WIN1252_80_9F);
  assert.equal(decodeBytes(bytes, 'windows-1252').text, expected);
  assert.equal(withLatin1OnlyRuntime(() => decodeBytes(bytes, 'windows-1252').text), expected);
});

test('windows-1252 bytes outside 0x80-0x9F map straight to the same code point', () => {
  const bytes = new Uint8Array([0x41, 0x3b, 0x0a, 0xa0, 0xe9, 0xff]);
  assert.equal(withLatin1OnlyRuntime(() => decodeBytes(bytes, 'windows-1252').text), 'A;\n éÿ');
});

test('European semicolon CSV in windows-1252 parses on any runtime (torture T10)', () => {
  // "item;price\ncafé;€49\n"
  const bytes = new Uint8Array([0x69, 0x74, 0x65, 0x6d, 0x3b, 0x70, 0x72, 0x69, 0x63, 0x65, 0x0a, 0x63, 0x61, 0x66, 0xe9, 0x3b, 0x80, 0x34, 0x39, 0x0a]);
  const { text } = withLatin1OnlyRuntime(() => decodeBytes(bytes, 'windows-1252'));
  const dialect = detectDialect(text);
  const parsed = parseCsv(text, { delimiter: dialect.delimiter });
  assert.equal(dialect.delimiter, ';');
  assert.deepEqual(parsed.rows[0].cells, ['café', '€49']);
});
