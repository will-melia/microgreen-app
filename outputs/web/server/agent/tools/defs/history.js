import { id, object } from '../schema.js'
import { recentActions, undoAction } from '../actions.js'

export default [
  {
    name: 'list_recent_actions', group: 'history', kind: 'read', run: recentActions,
    summary: 'Show what the assistant changed in this chat.', keywords: ['what did you do', 'recent changes', 'action log', 'change history'],
    args: object({ limit: { type: 'integer', minimum: 1, maximum: 10 } }), covers: [],
  },
  {
    name: 'undo_last_action', group: 'history', kind: 'write', run: undoAction, historyAction: true,
    summary: 'Reverse a change the assistant made in this chat.', keywords: ['undo that', 'take that back', 'reverse last change', 'put it back how it was'],
    args: object({ id }), covers: ['POST /api/undo'], reply: (result) => `Undid this change: ${result.reversed}`,
  },
]
