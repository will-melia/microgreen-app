// A small PDF writer for one document: an invoice as a real file with a proper name, made on the page itself (nothing is sent anywhere).
// A4, the two Helvetica fonts every reader has, so there is nothing to download and nothing to install.

// character widths (thousandths of the size) for codes 32 to 126
const PLAIN = '278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584'.split(' ').map(Number)
const BOLD = '278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 333 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584'.split(' ').map(Number)
// punctuation and the euro sit elsewhere in the font's encoding
const OTHER = { '€': 128, '…': 133, '‘': 145, '’': 146, '“': 147, '”': 148, '•': 149, '–': 150, '—': 151, '−': 45, ' ': 32, ' ': 32, ' ': 32, '\t': 32 }

/** Text as the font's own bytes. A letter it does not have loses its accent, and failing that becomes "?". */
function bytes(text) {
  let out = ''
  for (const ch of String(text ?? '')) {
    const n = ch.codePointAt(0)
    if (OTHER[ch] != null) out += String.fromCharCode(OTHER[ch])
    else if ((n >= 32 && n <= 126) || (n >= 128 && n <= 255)) out += ch            // 128 to 159 only after a first pass: leave it
    else {
      const bare = ch.normalize('NFKD').replace(/[^\x20-\x7e]/g, '')
      out += bare || '?'
    }
  }
  return out
}
const widthOf = (s, size, bold) => { const w = bold ? BOLD : PLAIN; let t = 0; for (let i = 0; i < s.length; i++) t += w[s.charCodeAt(i) - 32] ?? 556; return (t * size) / 1000 }

/** Break text to fit, keeping its own line breaks. A single word longer than the line is cut. */
function wrap(text, width, size, bold) {
  const out = []
  for (const para of String(text ?? '').split('\n')) {
    let line = ''
    for (let word of bytes(para).split(' ')) {
      const next = line ? `${line} ${word}` : word
      if (widthOf(next, size, bold) <= width) { line = next; continue }
      if (line) out.push(line)
      while (widthOf(word, size, bold) > width && word.length > 1) {
        let n = word.length - 1
        while (n > 1 && widthOf(word.slice(0, n), size, bold) > width) n--
        out.push(word.slice(0, n)); word = word.slice(n)
      }
      line = word
    }
    out.push(line)
  }
  return out
}

const W = 595, H = 842, M = 48, RIGHT = W - M

/** A JPEG given as a data address, as its own bytes and size. A PDF can hold one without unpacking it. */
function jpeg(address) {
  if (!address) return null
  const data = atob(address.slice(address.indexOf(',') + 1))
  const byte = (i) => data.charCodeAt(i)
  // walk the blocks up to the one that states the size
  for (let i = 2; i + 9 < data.length && byte(i) === 0xff; i += 2 + (byte(i + 2) << 8) + byte(i + 3)) {
    const kind = byte(i + 1)
    if (kind >= 0xc0 && kind <= 0xc3) return { data, height: (byte(i + 5) << 8) + byte(i + 6), width: (byte(i + 7) << 8) + byte(i + 8), colours: byte(i + 9) === 1 ? 'DeviceGray' : 'DeviceRGB' }
  }
  return null
}

/**
 * doc = { title, logo (a JPEG data address, or nothing), from: [name, ...lines], meta: [[label, value]], toTitle, to: [name, ...lines], columns: [label] (right-hand number columns),
 *         rows: [{ name, sub, cells: [text] }], totals: [[label, value, bold]], notes: [{ title, text }] }
 * Returns the file as bytes.
 */
export function pdfBytes(doc) {
  const pages = []
  let page, y
  const newPage = () => { page = []; pages.push(page); y = H - M }
  const text = (s, x, at, { size = 10, bold = false, grey = false, right = false } = {}) => {
    const t = bytes(s)
    const left = right ? x - widthOf(t, size, bold) : x
    page.push(`${grey ? '0.4 g' : '0 g'} BT /F${bold ? 2 : 1} ${size} Tf ${left.toFixed(2)} ${at.toFixed(2)} Td (${t.replace(/[\\()]/g, '\\$&')}) Tj ET`)
  }
  const rule = (at, thick = 0.5) => page.push(`0.75 G ${thick} w ${M} ${at.toFixed(2)} m ${RIGHT} ${at.toFixed(2)} l S`)
  newPage()

  // who it is from, and which document this is
  let left = y - 12
  const logo = jpeg(doc.logo)
  if (logo) {
    const k = Math.min(180 / logo.width, 66 / logo.height)
    const w = logo.width * k, h = logo.height * k
    page.push(`q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${M} ${(y - h).toFixed(2)} cm /Logo Do Q`)
    left = y - h - 22
  }
  for (const [i, line] of doc.from.entries()) {
    for (const l of wrap(line, 260, i ? 10 : 15, !i)) { text(l, M, left, { size: i ? 10 : 15, bold: !i }); left -= i ? 13 : 19 }
  }
  let right = y - 14
  text(doc.title, RIGHT, right, { size: 20, bold: true, right: true }); right -= 22
  for (const [label, value] of doc.meta) {
    text(value, RIGHT, right, { bold: true, right: true })
    text(`${label} `, RIGHT - widthOf(bytes(value), 10, true), right, { right: true, grey: true })
    right -= 14
  }
  y = Math.min(left, right) - 18

  text(doc.toTitle, M, y, { size: 9, grey: true }); y -= 14
  for (const [i, line] of doc.to.entries()) for (const l of wrap(line, 300, 10, !i)) { text(l, M, y, { bold: !i }); y -= 13 }
  y -= 14

  // the lines
  const COL = 66
  const colRight = (i) => RIGHT - (doc.columns.length - 1 - i) * COL
  const nameW = RIGHT - M - doc.columns.length * COL - 8
  const head = () => {
    text('Product', M, y, { size: 9, grey: true })
    doc.columns.forEach((c, i) => text(c, colRight(i), y, { size: 9, grey: true, right: true }))
    y -= 7; rule(y, 1); y -= 15
  }
  head()
  for (const r of doc.rows) {
    const name = wrap(r.name, nameW, 10, true), sub = r.sub ? wrap(r.sub, nameW, 8.5, false) : []
    if (y - (name.length * 13 + sub.length * 11) < M + 20) { newPage(); y -= 10; head() }
    r.cells.forEach((c, i) => text(c, colRight(i), y, { right: true }))
    for (const l of name) { text(l, M, y, { bold: true }); y -= 13 }
    for (const l of sub) { text(l, M, y + 1, { size: 8.5, grey: true }); y -= 11 }
    y -= 1; rule(y + 7); y -= 9
  }
  if (y - doc.totals.length * 17 < M) { newPage(); y -= 10 }
  for (const [label, value, bold] of doc.totals) {
    const size = bold ? 12 : 10
    text(label, RIGHT - COL - 8, y, { size, bold, right: true })
    text(value, RIGHT, y, { size, bold, right: true })
    y -= 17
  }
  for (const n of doc.notes) {
    const lines = wrap(n.text, RIGHT - M, 10, false)
    y -= 14
    if (y - (lines.length + 1) * 13 < M) { newPage(); y -= 10 }
    if (n.title) { text(n.title, M, y, { size: 9, grey: true }); y -= 14 }
    for (const l of lines) { if (y < M) { newPage(); y -= 10 } text(l, M, y); y -= 13 }
  }

  // the file itself: catalogue, page list, two fonts, then each page and what is drawn on it
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${5 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
  ]
  const logoAt = 5 + pages.length * 2                         // after every page, if there is one
  const pictures = logo ? ` /XObject << /Logo ${logoAt} 0 R >>` : ''
  for (const [i, p] of pages.entries()) {
    const content = p.join('\n')
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${pictures} >> /Contents ${6 + i * 2} 0 R >>`)
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
  }
  if (logo) objects.push(`<< /Type /XObject /Subtype /Image /Width ${logo.width} /Height ${logo.height} /ColorSpace /${logo.colours} /BitsPerComponent 8 /Filter /DCTDecode /Length ${logo.data.length} >>\nstream\n${logo.data}\nendstream`)
  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n'
  const at = objects.map((o, i) => { const offset = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return offset })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Uint8Array.from(out, (c) => c.charCodeAt(0) & 255)
}

const slug = (s) => String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '')
/** The same invoice always gets the same name: Invoice-INV-0012-The-Corner-Cafe.pdf */
export const invoiceFileName = (ref, customer) => `${['Invoice', slug(ref), slug(customer)].filter(Boolean).join('-')}.pdf`

export function download(file) {
  const url = URL.createObjectURL(file)
  const a = Object.assign(document.createElement('a'), { href: url, download: file.name })
  document.body.append(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
