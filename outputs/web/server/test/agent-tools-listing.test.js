import assert from 'node:assert/strict'
import { test } from 'node:test'
import { all, groups } from '../agent/tools/registry.js'
import { inPrompt, openSection, SHORT, toolsPrompt } from '../agent/tools/listing.js'
import { addUsage, newRecord } from '../agent/evallog.js'

test('every read and the everyday actions are in the prompt, each with its own few words', () => {
  const prompt = toolsPrompt()
  for (const spec of inPrompt) assert.ok(prompt.includes(`\n${spec.name}(`) && SHORT[spec.name], spec.name)
  assert.deepEqual(all.filter((spec) => spec.kind === 'read').filter((spec) => !inPrompt.includes(spec)), [])
  assert.deepEqual(Object.keys(SHORT).filter((name) => !inPrompt.some((spec) => spec.name === name)), [])
  assert.ok(!prompt.includes('\ndelete_order('))
})

test('opening a section lists all of its tools', () => {
  for (const { group, count } of groups) assert.equal(openSection(group).tools.length, count)
  assert.ok(openSection('holidays').tools.some((line) => line.startsWith('book_farm_holiday(')))
})

test('token use is added up across model calls, with success left to fill in', () => {
  const record = newRecord({ prompt: 'hi' })
  addUsage(record, { prompt_tokens: 100, completion_tokens: 20, completion_tokens_details: { reasoning_tokens: 5 }, cost: 0.01 })
  addUsage(record, { prompt_tokens: 150, completion_tokens: 30 })
  assert.deepEqual([record.model_calls, record.input_tokens, record.output_tokens, record.total_tokens, record.reasoning_tokens, record.success], [2, 250, 50, 300, 5, null])
})
