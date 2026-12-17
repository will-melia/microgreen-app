// Turns an uploaded .xlsx or .csv into plain sheets: [{ name, rows: [[cell]] }]. A cell is a number, text, true/false or null.
// Dates become 'YYYY-MM-DD' (or 'YYYY-MM-DD HH:MM'), so a sheet can be kept as JSON. Row 1 of the sheet is rows[0].
import readXlsxFile from 'read-excel-file/node'
import { HttpError } from '../auth/validate.js'

const MAX_UNPACKED = 80 * 1024 * 1024      // a small file can unpack into an enormous one
const MAX_ROWS = 50_000
const MAX_CELLS = 1_500_000

/** The unpacked size a zip says it holds (from its central directory). */
function unpackedSize(buf) {
  let end = buf.length - 22
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--
  if (end < 0) return null
  let at = buf.readUInt32LE(end + 16), total = 0
  for (let n = buf.readUInt16LE(end + 10); n > 0 && at + 46 <= buf.length && buf.readUInt32LE(at) === 0x02014b50; n--) {
    total += buf.readUInt32LE(at + 24)
    at += 46 + buf.readUInt16LE(at + 28) + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32)
  }
  return total
}

export function parseCsv(text) {
  const first = text.slice(0, text.indexOf('\n') + 1 || text.length)
  const sep = [',', ';', '\t'].reduce((a, b) => (first.split(b).length > first.split(a).length ? b : a))
  const rows = []
  let row = [], cell = '', quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch !== '"') cell += ch
      else if (text[i + 1] === '"') { cell += '"'; i++ }
      else quoted = false
    } else if (ch === '"' && cell === '') quoted = true
    else if (ch === sep) { row.push(cell); cell = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(cell); rows.push(row); row = []; cell = ''
    } else cell += ch
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row) }
  return rows
}

function plain(v) {
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null
    const iso = v.toISOString()
    if (iso < '1900-01-02') return iso.slice(11, 16)                       // a time of day on its own
    return iso.slice(11, 16) === '00:00' ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${iso.slice(11, 16)}`
  }
  if (typeof v === 'string') { const t = v.replaceAll('\u0000', '').trim(); return t === '' ? null : t.slice(0, 2000) }
  return v ?? null
}

/** Rows with the blank cells at the end of each, and the blank rows at the end of the sheet, taken off. */
function tidy(rows) {
  const out = rows.map((r) => {
    const cells = r.map(plain)
    while (cells.length && cells.at(-1) === null) cells.pop()
    return cells
  })
  while (out.length && !out.at(-1).length) out.pop()
  return out
}

/** `files` = [{ name, data: base64 }] -> [{ key: 's1', file, name, rows }] */
export async function readFiles(files) {
  if (!Array.isArray(files) || !files.length || files.length > 10) throw new HttpError(400, 'Choose between 1 and 10 files.')
  const sheets = []
  let cells = 0
  for (const f of files) {
    const file = typeof f?.name === 'string' ? f.name.slice(0, 160) : ''
    if (!file || typeof f.data !== 'string') throw new HttpError(400, 'That upload did not arrive properly. Try again.')
    const buf = Buffer.from(f.data, 'base64')
    let found
    if (/\.(csv|tsv|txt)$/i.test(file)) found = [{ sheet: file.replace(/\.\w+$/, ''), data: parseCsv(buf.toString('utf8').replace(/^﻿/, '')) }]
    else if (/\.xlsx$/i.test(file)) {
      const size = buf.length > 22 ? unpackedSize(buf) : null
      if (size === null) throw new HttpError(400, `${file} does not look like an Excel file.`)
      if (size > MAX_UNPACKED) throw new HttpError(400, `${file} is too big to read.`)
      try { found = await readXlsxFile(buf) } catch (e) {
        console.error('import: could not read a spreadsheet:', e.message)
        throw new HttpError(400, `I could not open ${file}. Save it again as .xlsx or .csv and try once more.`)
      }
    } else throw new HttpError(400, `${file}: upload .xlsx or .csv files. In Google Sheets use File, Download, Microsoft Excel.`)
    for (const s of found) {
      const rows = tidy(s.data)
      if (!rows.length) continue
      if (rows.length > MAX_ROWS) throw new HttpError(400, `${file}: the “${s.sheet}” tab has more than ${MAX_ROWS} rows.`)
      cells += rows.reduce((n, r) => n + r.length, 0)
      if (cells > MAX_CELLS) throw new HttpError(400, 'These files hold too much to read at once. Upload fewer at a time.')
      sheets.push({ key: `s${sheets.length + 1}`, file, name: String(s.sheet).slice(0, 120), rows })
    }
  }
  if (!sheets.length) throw new HttpError(400, 'Those files are empty.')
  return sheets
}
