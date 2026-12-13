// Stripe's events. Mounted at /api/stripe BEFORE the JSON parser, because the signature is checked against the raw body.
// No sign-in here: the signature is the proof. What each event does is in stripe.js.
import express, { Router } from 'express'
import { handleEvent, stripeConfig, stripeReady, verifySignature } from './stripe.js'

export const router = Router()

router.post('/webhook', express.raw({ type: () => true, limit: '1mb' }), async (req, res) => {
  const { webhookSecret, livemode } = stripeConfig()
  if (!stripeReady() || !webhookSecret) return res.status(503).json({ ok: false, error: 'Payments are not switched on.' })
  if (!verifySignature(req.body, req.get('stripe-signature'), webhookSecret)) return res.status(400).json({ ok: false, error: 'Bad signature.' })
  let event
  try { event = JSON.parse(req.body.toString('utf8')) } catch { event = null }
  if (!event?.id || !event.type || !event.data?.object) return res.status(400).json({ ok: false, error: 'Not an event.' })
  if (event.livemode !== livemode) return res.status(400).json({ ok: false, error: 'Test and live do not match.' })
  try {
    res.json({ ok: true, ...await handleEvent(event) })
  } catch (e) {
    console.error(`stripe event ${event.id} (${event.type}) failed:`, e.message)     // never the payload
    res.status(500).json({ ok: false, error: 'Not processed. Send it again.' })      // Stripe retries for up to three days
  }
})
