import 'dotenv/config'
import { createApp } from './app.js'

const port = process.env.PORT || 3001
const tester = process.env.TEST_CLOCK_EMAIL
const testClock = tester ? await (await import('./testclock.js')).startTestClock(tester) : undefined
createApp({ testClock }).listen(port, () => console.log(`API on http://localhost:${port}`))
