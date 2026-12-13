// A made-up farm on the free trial, for looking at the trial and billing screens. Only for the separate copy's database.
//   node scripts/demo_trial_farm.js         sign in as demo@example.com with DEMO_PASSWORD below
import 'dotenv/config'
import { pool } from '../server/db.js'
import { hashPassword } from '../server/auth/passwords.js'

const DEMO_EMAIL = 'demo@example.com'
const DEMO_PASSWORD = 'demo-sunflower-shoots-only'          // made up; works on this throwaway database and nowhere else

if (!/\/microgreen_saas(\?|$)/.test(process.env.DATABASE_URL ?? '')) throw new Error('This only fills the database microgreen_saas.')

await pool.query('delete from users where email = $1', [DEMO_EMAIL])
const { rows: [u] } = await pool.query(
  "insert into users (email, email_verified_at, display_name, password_hash, onboarded_at) values ($1, now(), 'Sam Demo', $2, now()) returning id",
  [DEMO_EMAIL, await hashPassword(DEMO_PASSWORD)])
await pool.query("insert into farm_profile (user_id, name, address_line1, town) values ($1, 'Demo Greens', '1 Example Lane', 'Exampleton')", [u.id])
const { rows: crops } = await pool.query("select id from crops where user_id is null and name in ('Radish Rambo', 'Rocket Cultivated') order by name")
for (const [i, c] of crops.entries()) {
  await pool.query('insert into growing_crops (user_id, crop_id) values ($1, $2)', [u.id, c.id])
  await pool.query('insert into planting_guide (user_id, crop_id, days_to_harvest, seed_g_per_tray) values ($1, $2, 9, 20)', [u.id, c.id])
  await pool.query('insert into plantings (user_id, crop_id, sown_on, trays) values ($1, $2, current_date, $3)', [u.id, c.id, i ? 60 : 66])
}
console.log(`Demo farm ready: ${DEMO_EMAIL} (password in scripts/demo_trial_farm.js)`)
await pool.end()
