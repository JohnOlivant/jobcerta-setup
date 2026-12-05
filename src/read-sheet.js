// Reads an uploaded .xlsx or .csv into plain rows keyed by the header text, keeping the source row
// number so every problem can point back to the line in the customer's own file.
import ExcelJS from 'exceljs';
import JSZip from 'jszip';

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_ROWS = 20000;

/** What the file is, from its first bytes (never from the name the customer gave it). */
export function sniff(buf) {
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) return 'xlsx';
  // CSV: text with no NUL bytes in the first 4 KB.
  const head = buf.subarray(0, 4096);
  if (!head.includes(0)) return 'csv';
  return null;
}

function cellValue(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v;
  if (typeof v === 'object') {
    if ('result' in v) return cellValue(v.result);          // formula: use the value Excel saved
    if ('formula' in v || 'sharedFormula' in v) return null; // formula never calculated
    if ('richText' in v) return v.richText.map((t) => t.text).join('');
    if ('text' in v) return v.text;                          // hyperlink
    if ('error' in v) return null;
    return null;
  }
  return v;
}

/** Splits CSV text into rows of strings (RFC 4180: quotes, doubled quotes, new lines in quotes). */
export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

const norm = (h) => String(h ?? '').replace(/\*/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Finds the header row (the first row, within the first 15, that contains `mustHave` or, failing
 * that, has at least three non-blank cells) and returns the rows below it as objects keyed by the
 * normalised header. Blank rows are dropped.
 */
export function rowsFromGrid(grid, {mustHave} = {}) {
  let headerAt = -1;
  for (let i = 0; i < Math.min(grid.length, 15); i++) {
    const cells = grid[i].map(norm);
    if (mustHave ? cells.includes(norm(mustHave)) : cells.filter(Boolean).length >= 3) { headerAt = i; break; }
  }
  if (headerAt < 0) return {headers: [], rows: []};
  const headers = grid[headerAt].map(norm);
  const rows = [];
  for (let i = headerAt + 1; i < grid.length; i++) {
    const cells = grid[i];
    const values = {};
    let any = false;
    headers.forEach((h, j) => {
      if (!h) return;
      let v = cells[j];
      if (typeof v === 'string') v = v.trim() === '' ? null : v.trim();
      if (v !== null && v !== undefined) any = true;
      values[h] = v ?? null;
    });
    if (any) rows.push({rowNumber: i + 1, values});
    if (rows.length > MAX_ROWS) throw new Error(`The file has more than ${MAX_ROWS} rows. Split it and load it in parts.`);
  }
  return {headers: headers.filter(Boolean), rows};
}

/** Every sheet of a workbook as a grid of plain values. CSV files become one sheet called "csv". */
export async function readWorkbook(buf) {
  if (buf.length > MAX_BYTES) throw new Error('The file is larger than 20 MB.');
  const kind = sniff(buf);
  if (kind === 'csv') {
    const text = buf.toString('utf8').replace(/^﻿/, '');
    return {kind, sheets: {csv: parseCsv(text)}};
  }
  if (kind !== 'xlsx') throw new Error('Upload an Excel workbook (.xlsx) or a CSV file.');
  const wb = await loadXlsx(buf);
  const sheets = {};
  wb.eachSheet((ws) => {
    const grid = [];
    ws.eachRow({includeEmpty: true}, (row, n) => {
      const cells = [];
      row.eachCell({includeEmpty: true}, (cell, c) => { cells[c - 1] = cellValue(cell.value); });
      grid[n - 1] = cells;
    });
    for (let i = 0; i < grid.length; i++) grid[i] ??= [];
    sheets[ws.name] = grid;
  });
  return {kind, sheets};
}

const UNREADABLE = 'That file could not be read as an Excel workbook (.xlsx). Save it again from Excel, or as CSV, and upload that.';
const OOXML_NAMESPACES = [
  'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
  'http://schemas.openxmlformats.org/package/2006/relationships',
  'http://schemas.openxmlformats.org/package/2006/content-types',
];

/**
 * Loads a workbook with exceljs. If that fails, tidies the parts Setup does not need and exceljs
 * trips on (cell comments and their drawings, namespace-prefixed tags that some programs write) and
 * tries once more. Only cell values are read, so nothing that matters is lost.
 */
async function loadXlsx(buf) {
  try {
    return await new ExcelJS.Workbook().xlsx.load(buf);
  } catch {
    let zip;
    try { zip = await JSZip.loadAsync(buf); } catch { throw new Error(UNREADABLE); }
    for (const entry of Object.values(zip.files)) {
      if (entry.dir) continue;
      if (/^xl\/(comments|threadedComments|persons)/i.test(entry.name) || /\.vml$/i.test(entry.name)) { zip.remove(entry.name); continue; }
      if (!/\.(xml|rels)$/.test(entry.name)) continue;
      let xml = await entry.async('string');
      const before = xml;
      xml = xml.replace(/<Relationship\b[^>]*Type="[^"]*\/(comments|vmlDrawing|threadedComment|person)"[^>]*\/>/g, '')
        .replace(/<legacyDrawing\b[^>]*\/>/g, '')
        .replace(/<Override\b[^>]*PartName="\/xl\/(comments|threadedComments|persons)[^"]*"[^>]*\/>/g, '');
      for (const ns of OOXML_NAMESPACES) {
        const prefix = xml.match(new RegExp(`xmlns:([A-Za-z_][\\w.-]*)="${ns.replace(/[.]/g, '\\.')}"`))?.[1];
        if (!prefix) continue;
        xml = xml.replace(new RegExp(`<(/?)${prefix}:`, 'g'), '<$1').replace(`xmlns:${prefix}="${ns}"`, `xmlns="${ns}"`);
      }
      if (xml !== before) zip.file(entry.name, xml);
    }
    try {
      return await new ExcelJS.Workbook().xlsx.load(await zip.generateAsync({type: 'nodebuffer'}));
    } catch {
      throw new Error(UNREADABLE);
    }
  }
}

export {norm as normaliseHeader};
