// One line of JSON per chat question, for comparing changes to the assistant: what was asked, the steps it took and the tokens
// it used. `success` is left empty, to be filled in by hand. Only written when AGENT_EVAL_LOG names a file: it holds the
// owner's questions and the replies, so it is for local testing and is off on the live server.
import { appendFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'

export const newRecord = (fields) => ({ at: new Date().toISOString(), ...fields, outcome: null, steps: 0, tools: [], model_calls: 0,
  input_tokens: 0, cached_tokens: 0, output_tokens: 0, reasoning_tokens: 0, total_tokens: 0, cost_usd: 0, success: null })

export function addUsage(record, usage) {
  record.model_calls++
  record.input_tokens += usage?.prompt_tokens ?? 0
  record.cached_tokens += usage?.prompt_tokens_details?.cached_tokens ?? 0
  record.output_tokens += usage?.completion_tokens ?? 0
  record.reasoning_tokens += usage?.completion_tokens_details?.reasoning_tokens ?? 0
  record.total_tokens = record.input_tokens + record.output_tokens
  record.cost_usd += usage?.cost ?? 0
}

export async function saveRecord(record) {
  const file = process.env.AGENT_EVAL_LOG
  if (!file) return
  try {
    await mkdir(dirname(file), { recursive: true })
    await appendFile(file, JSON.stringify(record) + '\n')
  } catch (e) {
    console.error('agent: the eval log could not be written:', e.message)
  }
}
