import { useState } from 'react'
import { useAuth } from './auth.jsx'
import { Btn, Err, Field, Form, Panel, toast, useSave } from './kit.jsx'
import { at } from './base.js'

const sure = async (answer) => { const r = await answer; if (!r.ok) throw new Error(r.error || 'That did not work. Try again.'); return r }

/** Change your password, or delete the account and everything in it. */
export default function Account() {
  const { user, changePassword, deleteAccount } = useAuth()
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '' })
  const [del, setDel] = useState(null)                                        // null until "Delete my account" is tapped
  const [savePw, busyPw, errPw] = useSave()
  const [remove, busyDel, errDel] = useSave()
  if (!user) return null
  const change = () => savePw(async () => { await sure(changePassword(pw)); setPw({ currentPassword: '', newPassword: '' }); toast('Password changed. Other devices are signed out.') })
  const erase = () => remove(async () => {
    await sure(deleteAccount(del))
    for (const k of Object.keys(sessionStorage)) if (k.startsWith('agent-chat-')) sessionStorage.removeItem(k)
    window.location.assign(at('/'))
  })
  return (
    <Panel title="Password and account" icon="person">
      <Form onSave={change}>
        <input type="email" autoComplete="username" value={user.email} readOnly hidden />
        {user.hasPassword
          ? <Field label="Current password"><input type="password" autoComplete="current-password" required value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} /></Field>
          : <p className="muted">You sign in with Google. Set a password here if you also want to sign in with your email.</p>}
        <Field label="New password" hint="At least 12 characters."><input type="password" autoComplete="new-password" required minLength={12} value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} /></Field>
        <Err msg={errPw} />
        <div><Btn className="small" icon="check" busy={busyPw} disabled={!pw.newPassword} onClick={change}>{user.hasPassword ? 'Change password' : 'Set password'}</Btn></div>
      </Form>
      {!del && <p><button type="button" className="textlink" onClick={() => setDel({ confirmEmail: '', password: '' })}>Delete my account</button></p>}
      {del && <Form onSave={erase}>
        <p><b>This deletes your farm and every record in it, for good.</b> Any subscription is cancelled. Download your data first if you want to keep it.</p>
        <Field label={`Type ${user.email} to confirm`}><input type="email" autoComplete="off" required value={del.confirmEmail} onChange={(e) => setDel({ ...del, confirmEmail: e.target.value })} /></Field>
        {user.hasPassword && <Field label="Your password"><input type="password" autoComplete="current-password" required value={del.password} onChange={(e) => setDel({ ...del, password: e.target.value })} /></Field>}
        <Err msg={errDel} />
        <div className="row"><Btn className="small danger" busy={busyDel} disabled={!del.confirmEmail} onClick={erase}>Delete everything</Btn><Btn className="small" onClick={() => setDel(null)}>Keep my account</Btn></div>
      </Form>}
    </Panel>
  )
}
