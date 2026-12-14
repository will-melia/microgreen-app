import 'dotenv/config'
import { createApp } from './app.js'
import { prod } from './config.js'
import { startDailyJobs } from './jobs.js'
import { productionProblems } from './preflight.js'

const problems = prod ? productionProblems(process.env) : []
if (problems.length) {
  console.error(`Not starting. Fix these settings first:\n  ${problems.join('\n  ')}`)
  process.exit(1)
}

const port = process.env.PORT || 3001
const tester = process.env.TEST_CLOCK_EMAIL
const testClock = tester ? await (await import('./testclock.js')).startTestClock(tester) : undefined
const server = createApp({ testClock }).listen(port, () => console.log(`API on http://localhost:${port}`))
if (prod) {
  startDailyJobs()
  // a host stops the old copy with SIGTERM when a new one is ready: finish what is in hand, then go
  process.on('SIGTERM', () => {
    server.close(() => process.exit(0))
    server.closeIdleConnections()
    setTimeout(() => process.exit(0), 10_000).unref()
  })
}
