// A small zip writer for "Download everything": every file stored as it is (no compression), so there is no library to depend on.
// Plain zip, not zip64: fine for the size of a farm's notes (at most a few thousand files, each far under 4 GB).

const TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

export function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

// MS-DOS date and time, which is what a zip holds (years 1980 to 2107, seconds in steps of two)
function dosStamp(date) {
  const d = Number.isNaN(date.getTime()) ? new Date(Date.UTC(1980, 0, 1)) : date
  const year = Math.min(2107, Math.max(1980, d.getUTCFullYear()))
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    day: ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  }
}

// A name inside a zip: forward slashes, never absolute, never climbing out with "..", and no empty parts
export function zipName(name) {
  const parts = String(name).replace(/\\/g, '/').split('/').filter((p) => p && p !== '.' && p !== '..')
  return parts.join('/') || 'file'
}

/**
 * files: [{ name: 'customers/example-cafe.md', data: string | Buffer, date?: Date }] -> a Buffer holding the zip.
 * Names are cleaned (see zipName) and written as UTF-8. Two files with the same name are an error, so nothing is silently lost.
 */
export function makeZip(files) {
  const parts = []
  const central = []
  const seen = new Set()
  let offset = 0
  for (const f of files) {
    const name = zipName(f.name)
    if (seen.has(name)) throw new Error(`Two files are both called ${name}.`)
    seen.add(name)
    const nameBuf = Buffer.from(name, 'utf8')
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(String(f.data ?? ''), 'utf8')
    const { time, day } = dosStamp(f.date ?? new Date())
    const crc = crc32(data)

    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0)            // local file header
    head.writeUInt16LE(10, 4)                    // version needed
    head.writeUInt16LE(0x0800, 6)                // flags: the name is UTF-8
    head.writeUInt16LE(0, 8)                     // method 0: stored
    head.writeUInt16LE(time, 10)
    head.writeUInt16LE(day, 12)
    head.writeUInt32LE(crc, 14)
    head.writeUInt32LE(data.length, 18)
    head.writeUInt32LE(data.length, 22)
    head.writeUInt16LE(nameBuf.length, 26)
    head.writeUInt16LE(0, 28)                    // no extra field
    parts.push(head, nameBuf, data)

    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)              // central directory entry
    cd.writeUInt16LE(20, 4)                      // made by
    cd.writeUInt16LE(10, 6)
    cd.writeUInt16LE(0x0800, 8)
    cd.writeUInt16LE(0, 10)
    cd.writeUInt16LE(time, 12)
    cd.writeUInt16LE(day, 14)
    cd.writeUInt32LE(crc, 16)
    cd.writeUInt32LE(data.length, 20)
    cd.writeUInt32LE(data.length, 24)
    cd.writeUInt16LE(nameBuf.length, 28)
    cd.writeUInt32LE(0o100644 << 16 >>> 0, 38)   // plain file, rw-r--r--, for programs that read the unix bits
    cd.writeUInt32LE(offset, 42)
    central.push(cd, nameBuf)
    offset += head.length + nameBuf.length + data.length
  }
  const centralSize = central.reduce((n, b) => n + b.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)               // end of central directory
  end.writeUInt16LE(Math.min(files.length, 0xffff), 8)
  end.writeUInt16LE(Math.min(files.length, 0xffff), 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, ...central, end])
}
