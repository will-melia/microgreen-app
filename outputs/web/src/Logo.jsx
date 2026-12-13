import { useRef, useState } from 'react'
import { keys, useResource, write } from './data.jsx'
import { Btn, Err, toast } from './kit.jsx'

// The farm's logo, printed on invoices and delivery notes. Whatever picture is picked is shrunk and saved as a JPEG on white:
// small to keep, and the invoice PDF can use it as it is.
const SIDE = 600
const LIMIT = 260000          // letters of data address; the server takes pictures up to 200,000 bytes

async function asJpeg(file) {
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode().catch(() => { throw new Error('That file is not a picture this browser can read. Try a PNG or JPEG.') })
    const w = img.naturalWidth || SIDE, h = img.naturalHeight || SIDE       // a drawing (SVG) may not say how big it is
    for (let side = SIDE; side >= 150; side = Math.round(side * 0.7)) {
      const k = Math.min(1, side / Math.max(w, h))
      const canvas = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) })
      const pen = canvas.getContext('2d')
      pen.fillStyle = '#fff'
      pen.fillRect(0, 0, canvas.width, canvas.height)
      pen.drawImage(img, 0, 0, canvas.width, canvas.height)
      const out = canvas.toDataURL('image/jpeg', 0.9)
      if (out.length <= LIMIT) return out
    }
    throw new Error('That picture is too detailed. Try a simpler one.')
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** Saves as soon as a picture is picked, so it never waits on the rest of the form. */
export default function LogoPicker() {
  const logo = useResource(keys.logo).data?.logo
  const input = useRef(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const save = async (make, said) => {
    setBusy(true); setErr(null)
    try {
      await write(keys.logo, { method: 'PUT', body: { logo: await make() } }, [keys.logo])
      toast(said)
    } catch (e) { setErr(e.message) }
    setBusy(false)
  }
  const pick = (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''                    // so the same file can be picked again
    if (file) save(() => asJpeg(file), 'Logo saved')
  }
  return (
    <div className="logo-pick">
      <div className="logo-box">{logo ? <img src={logo} alt="Your logo" /> : <span className="muted">No logo yet</span>}</div>
      <div>
        <div className="row">
          <Btn className="small" icon="plus" busy={busy} onClick={() => input.current.click()}>{logo ? 'Change logo' : 'Upload logo'}</Btn>
          {logo && <Btn className="small" icon="x" busy={busy} onClick={() => save(() => null, 'Logo removed')}>Remove</Btn>}
        </div>
        <small className="muted">Printed at the top of your invoices and delivery notes.</small>
      </div>
      <input ref={input} type="file" accept="image/*" hidden onChange={pick} aria-label="Logo file" />
      <Err msg={err} />
    </div>
  )
}
