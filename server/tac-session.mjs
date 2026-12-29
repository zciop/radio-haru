// Radio Haru — Twilio Agent Connect session adapter (v3, HARU_RUNTIME=tac).
//
// The SAME DJ brain (dj.mjs) on Agent Connect. The transport is abstracted as a
// tiny channel so everything here is testable without the TAC package:
//   channel = { conversationId, speak(text) → Promise|void, end() → void }
//
// Facts from twilio-agent-connect@2.8.0 (dist/index.d.ts, checked 2026-12-29):
//   - VoiceChannel has NO audio play API → the 15-second song clip is not played
//     on the TAC runtime; Haru still says the clip intro line.
//   - There is NO silence/no-input event → this adapter owns the 4-stage
//     silence timer itself (same timings as the relay runtime).
//   - onInterrupt gives `utteranceUntilInterrupt` (text the agent had spoken)
//     → thread-hold resume works the same way as on Conversation Relay.
import { classifyUtterance, isFailedTurn, tokenizeText } from './recovery.mjs'
import { classifyConsent } from './consent.mjs'
import { computeResume, resumeLine } from './thread-hold.mjs'

const CONTROL_TOOLS = new Set([
  'forget_caller',
  'forget_pending',
  'forget_memory',
  'save_promise',
  'save_observation',
  'schedule_callback',
  'callback_outcome',
  'set_no_outbound',
  'read_memory_ledger',
])
const CONTROL_CONSENT = new Set(['granted', 'session_only', 'denied', 'revoked', 'forgotten', 'pending'])

function isControlMeta(ev) {
  if (Array.isArray(ev.toolCalls) && ev.toolCalls.some((t) => CONTROL_TOOLS.has(t))) return true
  if (ev.savedPromise) return true
  return CONTROL_CONSENT.has(ev.consent?.status)
}

export function createTacSession({
  channel,
  dj,
  store,
  config = {},
  now = () => new Date(),
  makeSilence,
  logger = console,
  scheduler = null,
  metrics = null,
  sessionInfo = {},
} = {}) {
  const convId = channel?.conversationId || sessionInfo.conversationId || `tac_${Date.now()}`
  let callerId = sessionInfo.callerId || 'demo-caller'
  let lang = sessionInfo.lang === 'en' ? 'en' : 'ko'
  let closed = false
  let pendingResume = null
  let spokenThisTurn = ''
  let lastSpokenText = ''
  let currentAbort = null
  let queue = Promise.resolve()
  let stage = 0

  const silence = makeSilence
    ? makeSilence({
        onStage: (_id, s) => {
          handleStage(s)
        },
        delays: config.silenceDelays,
      })
    : null

  async function speak(text) {
    if (!text) return
    try {
      await channel?.speak?.(text)
    } catch (err) {
      logger.error?.('tac_speak_error', err?.message)
    }
  }

  function handleStage(nextStage) {
    if (closed) return
    stage = nextStage
    metrics?.markRecovery(nextStage)
    if (nextStage >= 4) {
      speak(dj.recovery({ stage: 4, lang, keyword: '' })).then(() => {
        try {
          channel?.end?.()
        } catch {
          /* ignore */
        }
        close()
      })
      return
    }
    const line = dj.recovery({ stage: nextStage, lang, keyword: '' })
    speak(line)
  }

  function close() {
    if (closed) return
    closed = true
    try {
      silence?.reset(convId)
    } catch {
      /* ignore */
    }
    try {
      dj.endCall(callerId)
    } catch (err) {
      logger.error?.('tac_end_call_error', err?.message)
    }
  }

  async function onSetup({ callerId: from = '', lang: explicitLang = '', scheduledId = '' } = {}) {
    if (from) callerId = from
    if (explicitLang === 'en' || explicitLang === 'ko') lang = explicitLang
    metrics?.markSetup()
    // The callback greeting (when scheduledId is present) is spoken by the DJ itself.
    const out = dj.openCall({ callerId, lang, scheduledId })
    lang = out.lang || lang
    await speak(out.text)
    metrics?.markGreeting()
    silence?.start(convId)
    return out
  }

  async function onPrompt(text) {
    const raw = String(text || '').trim()
    if (!raw || closed) return
    const pendingConsent = dj.getPendingConsent?.(callerId) || null
    const consentAnswer = pendingConsent ? classifyConsent(raw) : null
    const cls = consentAnswer ? 'consent' : classifyUtterance(raw, { expectingConfirm: false, lastHaruText: lastSpokenText })
    if (isFailedTurn(cls)) {
      silence?.reset(convId)
      silence?.failedTurn(convId)
      return
    }
    silence?.reset(convId)
    stage = 0
    metrics?.beginTurn()
    const controller = new AbortController()
    currentAbort = controller
    spokenThisTurn = ''
    let fullText = ''
    let controlTurn = false
    let spoke = false
    try {
      for await (const ev of dj.stream({ callerId, text: raw, lang, signal: controller.signal })) {
        if (ev.type === 'text') {
          if (!spoke) {
            spoke = true
            metrics?.firstToken()
          }
          fullText += ev.token
          spokenThisTurn += ev.token
        } else if (ev.type === 'language') {
          if (ev.changed || ev.lang) lang = ev.lang || lang
        } else if (ev.type === 'meta') {
          if (isControlMeta(ev)) controlTurn = true
        }
        // ev.type === 'play' is intentionally ignored: TAC has no audio play API.
      }
    } catch (err) {
      logger.error?.('tac_dj_error', err?.message)
    }
    if (controller.signal.aborted) return
    currentAbort = null
    metrics?.endTurn()

    if (pendingResume) {
      if (controlTurn) {
        pendingResume = null
      } else {
        const extra = resumeLine(pendingResume, lang)
        pendingResume = null
        fullText += extra
        metrics?.markResume()
      }
    }
    await speak(fullText)
    lastSpokenText = fullText
    silence?.start(convId)
    return fullText
  }

  async function onDtmf(digit) {
    if (closed) return
    silence?.reset(convId)
    stage = 0
    const { text } = dj.dtmf({ callerId, digit: String(digit ?? ''), lang })
    if (text) await speak(text)
    lastSpokenText = text || lastSpokenText
    silence?.start(convId)
    return text
  }

  function onInterrupt({ utteranceUntilInterrupt = '', durationUntilInterruptMs = 0 } = {}) {
    const resume = computeResume(spokenThisTurn || lastSpokenText, utteranceUntilInterrupt, lang)
    if (resume && !pendingResume) pendingResume = resume
    metrics?.endInterruptedTurn()
    metrics?.markInterrupt()
    currentAbort?.abort()
    currentAbort = null
    spokenThisTurn = ''
    stage = 0
    silence?.reset(convId)
    silence?.start(convId)
    return { durationUntilInterruptMs, resume: pendingResume }
  }

  function onEnd() {
    close()
  }

  function enqueue(fn) {
    queue = queue.then(fn).catch((err) => logger.error?.('tac_session_error', err?.message))
    return queue
  }

  return {
    onSetup,
    onPrompt: (text) => enqueue(() => onPrompt(text)),
    onDtmf: (digit) => enqueue(() => onDtmf(digit)),
    onInterrupt,
    onEnd,
    enqueue,
    get callerId() {
      return callerId
    },
    get lang() {
      return lang
    },
    get pendingResume() {
      return pendingResume
    },
    get closed() {
      return closed
    },
  }
}
