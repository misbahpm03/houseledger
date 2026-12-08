// Builds the monthly PDF from the demo data and from an empty month. OUT=dir also writes the PDFs for a look.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { jsPDF } from 'jspdf';
import { applyPlugin } from 'jspdf-autotable';

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} }; // mock.js reads it on import
const { seed } = await import('./www/mock.js');
const { buildReport } = await import('./www/report.js');
applyPlugin(jsPDF);

const font = f => readFileSync(new URL(`./www/vendor/fonts/${f}`, import.meta.url)).toString('base64');
const fonts = { regular: font('HindSiliguri-Regular.ttf'), bold: font('HindSiliguri-SemiBold.ttf') };
const month = new Date().toLocaleDateString('en-CA').slice(0, 7);
const base = { house: 'Our House', month, currency: '৳', manager: 'manager@demo' };
const managers = [
  { name: 'Misabah', email: 'misabah@example.com', role: 'owner' },
  { name: 'Nayeem', email: 'nayeem@example.com', role: 'manager' },
];

const full = buildReport(jsPDF, fonts, { ...base, ...seed(), messId: 'M7K4Q2', managers });
assert.ok(full.getNumberOfPages() >= 3, `expected several pages, got ${full.getNumberOfPages()}`);
const text = full.output('arraybuffer');
assert.ok(text.byteLength > 10_000, 'report should not be empty');

// the join password must never reach the PDF
const bytes = Buffer.from(text);
assert.ok(!bytes.toString('latin1').includes('TIGER7'), 'join password leaked into the report');

const none = buildReport(jsPDF, fonts, { ...base, members: [], meals: [], expenses: [], deposits: [] });
assert.ok(none.getNumberOfPages() >= 1);

if (process.env.OUT) {
  writeFileSync(`${process.env.OUT}/report.pdf`, Buffer.from(full.output('arraybuffer')));
  writeFileSync(`${process.env.OUT}/report-empty.pdf`, Buffer.from(none.output('arraybuffer')));
}
console.log('ok');
