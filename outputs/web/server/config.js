import 'dotenv/config'

const env = process.env
// The address people use. It may include a path (https://example.com/tracker) when the app is one page of a bigger website.
const web = URL.parse(env.APP_ORIGIN || '') ?? new URL('http://localhost:5173')
const basePath = web.pathname.replace(/\/+$/, '')
export const prod = env.NODE_ENV === 'production'

export const config = {
  prod,
  test: env.NODE_ENV === 'test',
  // The single browser-facing origin (the Vite dev server proxies /api to Express in dev).
  appOrigin: web.origin,           // scheme and host only: what browsers send as Origin
  basePath,                        // '' or '/tracker'
  appUrl: web.origin + basePath,   // for links sent to people and to other services
  issuer: env.AUTH_ISSUER || 'microgreen-app',
  audience: env.AUTH_AUDIENCE || 'microgreen-app',
  accessTtlSec: 10 * 60,                  // short: access tokens are stateless
  refreshIdleSec: 14 * 24 * 3600,         // sliding window
  refreshAbsoluteSec: 30 * 24 * 3600,     // hard cap per login session
  refreshGraceSec: 10,                    // tolerate concurrent tabs re-using a just-rotated token
  inviteTtlSec: 7 * 24 * 3600,
  resetTtlSec: 30 * 60,
  verifyTtlSec: 24 * 3600,
  // Anyone can sign up (email-verified). On by default; set OPEN_REGISTRATION=false to close it. Read live so tests can flip it.
  get openRegistration() { return process.env.OPEN_REGISTRATION !== 'false' },
  // Set EMAIL_SIGNUP=false while the app cannot send email: new accounts then come from Google sign-in only.
  get emailSignup() { return process.env.EMAIL_SIGNUP !== 'false' },
  maxFailedLogins: 8,
  lockoutSec: 15 * 60,
  cookieName: 'mg_refresh',
  rateLimit: env.NODE_ENV !== 'test',
  serveWeb: prod || env.SERVE_WEB === 'true',   // the built pages in dist/ (in development Vite serves them)
  trustProxy: env.TRUST_PROXY,            // e.g. "1" behind one reverse proxy / Cloudflare tunnel
  proxySecret: env.PROXY_SECRET,          // shared with a website that passes requests on, so its word about the visitor is believed
  google: {
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
  },
}
