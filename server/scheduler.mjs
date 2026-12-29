// Radio Haru — Promise Callback scheduler (v3).
//
// One promise at a time per caller. Rules, all enforced here:
//   - never call during quiet hours 23:00–08:00 local (moved to the next 08:00)
//   - at most 2 attempts, a missed call retries after 10 minutes
//   - "no more calls" (traits.no_outbound) stops everything forever
//   - a process-wide ceiling of 6 outbound calls per hour
//   - the callback greeting is read by the DJ from /twiml?scheduled=<id>
import { callbackGreeting } from './persona.mjs'
import { isQuietHours, nextQuietEnd, DEFAULT_TZ } from './schedule-time.mjs'

export function createScheduler({
  store,
  outbound,
  config = {},
  logger = console,
  now = () => new Date(),
  tz = config.tz || DEFAULT_TZ,
  intervalMs = 30_000,
  maxAttempts = 2,
  retryDelayMs = 10 * 60_000,
  maxCallsPerHour = 6,
  setInterval: setIv = setInterval,
  clearInterval: clearIv = clearInterval,
} = {}) {
  let timer = null
  let hourWindow = null // { key: 'YYYY-MM-DDTHH', count }

  function nowDate() {
    return now instanceof Date ? now() : now()
  }

  function hourlyAllow() {
    const d = now()
    const key = d.toISOString().slice(0, 13)
    if (!hourWindow || hourWindow.key !== key) hourWindow = { key, count: 0 }
    if (hourWindow.count >= maxCallsPerHour) return false
    return true
  }

  async function tick() {
    if (!store || !outbound) return { called: 0 }
    const current = now()
    const list = store.listScheduled({})
    let called = 0
    for (const rec of list) {
      const orphanCalling = rec.status === 'calling' && rec.lastAttemptAt && current.getTime() - new Date(rec.lastAttemptAt).getTime() > 15 * 60_000
      if (rec.status !== 'scheduled' && !orphanCalling) continue
      // 2) waiting for a retry window
      if (rec.retryAt && new Date(rec.retryAt).getTime() > current.getTime()) continue
      // 3) permanent opt-out wins over everything
      const memory = store.peekMemory(rec.callerId)
      if (memory?.traits?.no_outbound) {
        store.updateScheduled(rec.id, { status: 'opted_out' })
        continue
      }
      // 4) quiet hours: never call — move the due time to the next 08:00 (attempts untouched)
      let due = new Date(rec.dueAt)
      if (isQuietHours(due, tz)) {
        due = nextQuietEnd(due, tz)
        store.updateScheduled(rec.id, { dueAt: due.toISOString(), adjustedFrom: 'quiet_hours', retryAt: null })
        continue
      }
      if (due.getTime() > current.getTime()) continue
      // 5) attempt budget
      if (rec.attempts >= maxAttempts) {
        store.updateScheduled(rec.id, { status: 'exhausted' })
        continue
      }
      // 6) hourly ceiling
      if (!hourlyAllow()) {
        logger.info?.('scheduler_hourly_limit', { skipped: rec.id })
        continue
      }

      const attempts = rec.attempts + 1
      const lastAttemptAt = current.toISOString()
      store.updateScheduled(rec.id, { attempts, lastAttemptAt })
      let r
      try {
        r = await outbound.placeCall({
          to: rec.callerId,
          from: config.twilioPhoneNumber || '',
          scheduledId: rec.id,
          greeting: callbackGreeting(rec, rec.lang),
          lang: rec.lang,
        })
      } catch (err) {
        r = { ok: false, error: String(err?.message || err) }
      }
      if (r?.ok) {
        called += 1
        hourWindow.count += 1
        store.updateScheduled(rec.id, { status: 'calling', callSid: r.callSid || '', retryAt: null })
        logger.info?.('scheduler_call_placed', { id: rec.id, attempts, mode: r.mode })
      } else {
        store.updateScheduled(rec.id, {
          status: 'scheduled',
          retryAt: new Date(current.getTime() + retryDelayMs).toISOString(),
          callSid: '',
        })
        logger.error?.('scheduler_call_failed', { id: rec.id, error: r?.error || 'unknown' })
      }
    }
    return { called }
  }

  /** Twilio / Conversation Relay status callback. */
  async function onCallStatus(event = {}) {
    const callSid = event.callSid || event.CallSid || ''
    if (!callSid) return null
    const rec = store.listScheduled({}).find((r) => r.callSid === callSid)
    if (!rec) return null
    const status = event.callStatus || event.CallStatus || ''
    const isUnreached =
      typeof event.isUnreached === 'boolean'
        ? event.isUnreached
        : ['busy', 'no-answer', 'failed', 'canceled'].includes(status)
    if (isUnreached) {
      if (rec.attempts < (rec.maxAttempts || maxAttempts)) {
        return store.updateScheduled(rec.id, {
          status: 'scheduled',
          retryAt: new Date(now().getTime() + retryDelayMs).toISOString(),
          callSid: '',
        })
      }
      return store.updateScheduled(rec.id, { status: 'exhausted' })
    }
    // completed with duration > 0: the conversation happened; the DJ records the outcome.
    return null
  }

  function reportOutcome(scheduledId, outcome = 'unknown') {
    return store.updateScheduled(scheduledId, { status: 'completed', outcome, completedAt: now().toISOString() })
  }

  return {
    start() {
      if (timer) return
      timer = setIv(() => {
        tick().catch((err) => logger.error?.('scheduler_tick_error', err?.message))
      }, intervalMs)
      tick().catch((err) => logger.error?.('scheduler_tick_error', err?.message))
    },
    stop() {
      if (timer) clearIv(timer)
      timer = null
    },
    tick,
    onCallStatus,
    reportOutcome,
  }
}
