import { useEffect, useState } from 'react'
import { api, useAuth } from './auth.jsx'
import { useResource } from './data.jsx'
import { isoToday } from './lib.js'

const fallback = [{ topic: 'today', icon: 'spark', text: 'What’s due today?', question: 'What needs my attention on the farm today?' }]
const fetchHints = () => api('/api/agent/examples')

export function useAgentExamples(active, text) {
  const { user } = useAuth()
  const [day, setDay] = useState(isoToday)
  const [index, setIndex] = useState(0)
  const { data } = useResource(active ? `/api/agent/examples/${user.id}/${day}` : null, fetchHints)
  const hints = data?.day === day && data.hints?.length ? data.hints : fallback
  useEffect(() => {
    if (!active) return
    const checkDay = () => setDay(isoToday())
    checkDay()
    const timer = setInterval(checkDay, 30000)
    return () => clearInterval(timer)
  }, [active])
  useEffect(() => {
    if (!active || text || hints.length < 2) return
    const timer = setInterval(() => setIndex(i => (i + 1) % hints.length), 3500)
    return () => clearInterval(timer)
  }, [active, text, hints.length])
  return { hints, placeholder: hints[index % hints.length].text }
}
