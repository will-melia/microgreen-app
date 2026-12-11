// Calendar days as 'YYYY-MM-DD' text.
export const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
export const isoDow = (iso) => ((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7) + 1          // 1 = Monday ... 7 = Sunday
export const daysApart = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000)
/** Today where the farm is, not in UTC: for an hour each summer night those are different days. */
const FARM_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: process.env.FARM_TIMEZONE || 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' })
export const todayIso = () => FARM_DAY.format(new Date())
