import { inverse } from '../actions.js'
import { choice, date, object } from '../schema.js'
import { read, request, simple, write } from './helpers.js'
import { weekday } from './standing.js'

const group = 'moved_days'
export default [
  read(group, 'list_moved_days', '/day-moves', 'List one-off moves to sowing and harvest days.',
    ['list moved days', 'what days have shifted', 'calendar exceptions', 'moved sow and harvest days']),
  write(group, 'move_one_day', 'POST', '/day-moves', 'Move sowing or harvest from one date to another.',
    ['move sowing day once', 'shift harvest to tomorrow', 'change a day for this week', 'move one farm workday'],
    object({ kind: choice('sow', 'harvest'), from: date, to: date }, ['kind', 'from', 'to']),
    async ({ kind, from, to }, ctx) => {
      const { moves } = await ctx.get('/api/day-moves')
      const previous = moves.find((m) => m.kind === kind && m.from === from)
      return { ...request('POST', '/day-moves', { kind, moves: [{ from, to }] }), before: { kind, moves: [{ from, to: previous?.to ?? from }] } }
    }, (_r, a) => a.from === a.to ? 'Cleared the one-off day move.' : `Moved ${a.kind === 'sow' ? 'sowing' : 'harvest'} from ${a.from} to ${a.to}.`,
    { undo: (_r, _a, p) => inverse('POST', p.path, p.before) }),
  simple(group, 'move_weekday_for_good', 'POST', '/week-days', 'Move a regular sowing, harvest or delivery weekday.',
    ['move weekday permanently', 'from now on use Wednesday', 'change the regular harvest day', 'deliver on Fridays for good'],
    object({ kind: choice('sow', 'harvest', 'deliver'), from: weekday, to: weekday }, ['kind', 'from', 'to']), 'Changed the regular working day.'),
]
