// Bits shared by the legal pages. Product name, price and limits come from shared/app.js; business details from shared/company.js.
import { Link } from 'react-router-dom'
import { APP_NAME } from '../../shared/app.js'
import { COMPANY } from '../../shared/company.js'
import { LEGAL_VERSION } from '../../shared/legal.js'

// Where the app is hosted. FILL THESE IN once a host is chosen (see LEGAL.md).
export const HOSTING = {
  provider: '[HOSTING PROVIDER]',
  country: '[HOSTING COUNTRY]',
  backups: '[HOW LONG BACKUPS ARE KEPT]',
}
// Only shown for a limited company (COMPANY.companyNumber filled in).
const REGISTERED_IN = '[WHERE THE COMPANY IS REGISTERED]'

export const UPDATED = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${LEGAL_VERSION}T12:00:00Z`))

export const pounds = (pence) => `£${pence % 100 ? (pence / 100).toFixed(2) : pence / 100}`

export const Email = () => (COMPANY.email.includes('@') ? <a href={`mailto:${COMPANY.email}`}>{COMPANY.email}</a> : <span>{COMPANY.email}</span>)

export const Section = ({ title, children }) => <section><h2>{title}</h2>{children}</section>

/** A short table that reads well on a phone: [[name, description], ...] */
export const Terms = ({ rows }) => (
  <dl>{rows.map(([name, what]) => <div key={name}><dt>{name}</dt><dd>{what}</dd></div>)}</dl>
)

/** Who runs the service: the details UK law asks a website to show. */
export function Who() {
  return (
    <address>
      <b>{COMPANY.legalName}</b>{COMPANY.legalName === APP_NAME ? '' : <>, which runs {APP_NAME}</>}<br />
      {COMPANY.address}<br />
      Email: <Email />
      {COMPANY.companyNumber && <><br />Registered company number {COMPANY.companyNumber}, registered in {REGISTERED_IN}</>}
      {COMPANY.vatNumber && <><br />VAT number {COMPANY.vatNumber}</>}
    </address>
  )
}

export const TermsLink = () => <Link to="/legal/terms">Terms of use</Link>
export const PrivacyLink = () => <Link to="/legal/privacy">Privacy notice</Link>
export const DpaLink = () => <Link to="/legal/data-processing">Data processing agreement</Link>
export const CookiesLink = () => <Link to="/legal/cookies">Cookies page</Link>
