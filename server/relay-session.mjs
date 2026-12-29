// Radio Haru — Conversation Relay session handler (transport-agnostic).
//
// Twilio Conversation Relay sends JSON messages over the WebSocket:
//   { type: 'setup', sessionId, from, to, customParameters }
//   { type: 'prompt', voicePrompt, last }
//   { type: 'dtmf', digit }
//   { type: 'interrupt' }
//   { type: 'error', description }
//
// Haru answers with JSON:
//   { type: 'text', token, last }        (token streaming; last: true ends the turn)
//   { type: 'play', source, interruptible, preemptible }   (song clip)
//   { type: 'end' }                      (graceful hang-up after Stage 4)
//
// Local simulator HUD (`?hud=1` only — never sent to Twilio): alongside the
// protocol messages we push `{ type: 'hud', event, snapshot }` frames so the
// web simulator can show memory, promises, language detection and the 1→2→3→4
// recovery ladder updating live as the call happens.
import {
  classifyUtterance,
  extractKeyword,
  isFailedTurn,
  tokenizeText,
} from './recovery.mjs'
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

/** Was this turn handled by the deterministic control gate (not a normal reply)? */
function isControlMeta(ev) {
  if (Array.isArray(ev.toolCalls) && ev.toolCalls.some((t) => CONTROL_TOOLS.has(t))) return true
  if (ev.savedPromise) return true
  return CONTROL_CONSENT.has(ev.consent?.status)
}

export function createRelaySession({
  send,
  dj,
  config,
  sessionInfo = {},
  makeSilence,
  metrics = null,
  logger = console,
  now = () => Date.now(),
  schedule = (fn, ms) => setTimeout(fn, ms),
  cancel = (handle) => clearTimeout(handle),
}) {
  let callerId = sessionInfo.callerId || 'demo-caller'
  const explicitSessionLang = sessionInfo.lang === 'en' || sessionInfo.lang === 'ko' ? sessionInfo.lang : null
  let lang = explicitSessionLang || 'ko'
  let langSource = explicitSessionLang ? 'explicit' : 'default'
  let lastDetection = null
  let convId = sessionInfo.sessionId || `conv_${Date.now()}_${Math.floor(Math.random() * 1e4)}`
  let callNumber = 1
  let lastHaruText = ''
  let expectingConfirm = false
  let pendingKeyword = ''
  let currentAbort = null
  let closed = false
  let queue = Promise.resolve()
  let stage = 0
  let mic = 'idle' // idle | thinking | speaking | listening | ended
  const hudEnabled = Boolean(sessionInfo.hud)
  const delays = config?.silenceDelays || [3000, 3500, 3500, 3500]
  let deadlineAt = null
  let armedDelayMs = null
  const recoveryLog = []
  // v3 · thread-hold: what Haru had said this turn, and the one-shot resume line.
  let spokenThisTurn = ''
  let pendingResume = null

  // ---- call time safety cap (cost safety) --------------------------------
  // Soft wrap-up line at softWrapSeconds (default 240 s), warm close + end at
  // maxCallSeconds (default 300 s). MAX_CALL_SECONDS=0 disables the cap.
  const maxCallMs = Math.max(0, Math.round(Number(config?.maxCallSeconds ?? 300) * 1000))
  const requestedSoftMs = Math.max(0, Math.round(Number(config?.softWrapSeconds ?? 240) * 1000))
  const softWrapMs = maxCallMs > 0 ? Math.min(requestedSoftMs, maxCallMs) : requestedSoftMs
  let callStartedAt = null
  let softTimer = null
  let hardTimer = null
  let softWarned = false
  let capEnded = false

  function clearCallClock() {
    if (softTimer != null) cancel(softTimer)
    if (hardTimer != null) cancel(hardTimer)
    softTimer = null
    hardTimer = null
  }

  function callTimeInfo() {
    const elapsedMs = callStartedAt != null ? Math.max(0, now() - callStartedAt) : 0
    return {
      startedAt: callStartedAt,
      elapsedSec: Math.round(elapsedMs / 1000),
      softCapSec: Math.round(softWrapMs / 1000),
      hardCapSec: Math.round(maxCallMs / 1000),
      softWarned,
      remainingMs: callStartedAt != null && maxCallMs > 0 ? Math.max(0, callStartedAt + maxCallMs - now()) : null,
    }
  }

  function startCallClock() {
    clearCallClock()
    callStartedAt = now()
    softWarned = false
    capEnded = false
    if (maxCallMs <= 0) return
    if (softWrapMs > 0 && softWrapMs < maxCallMs) {
      softTimer = schedule(() => {
        softTimer = null
        enqueueControl(() => handleSoftWrap())
      }, softWrapMs)
    }
    hardTimer = schedule(() => {
      hardTimer = null
      enqueueControl(() => handleHardCap())
    }, maxCallMs)
  }

  function enqueueControl(fn) {
    queue = queue.then(() => fn()).catch((err) => logger.error?.('call_cap_error', err?.message))
    return queue
  }

  function handleSoftWrap() {
    if (closed || softWarned || mic === 'ended') return
    softWarned = true
    currentAbort?.abort()
    currentAbort = null
    silence.reset(convId)
    expectingConfirm = false
    pendingKeyword = ''
    stage = 0
    mic = 'thinking'
    clearCountdown()
    sendText(dj.callCap({ kind: 'soft', lang }))
    mic = 'listening'
    silence.start(convId)
    beginCountdown(0)
    emitHud('call_soft_wrap')
  }

  function handleHardCap() {
    if (closed || capEnded) return
    capEnded = true
    softWarned = true
    currentAbort?.abort()
    currentAbort = null
    silence.reset(convId)
    expectingConfirm = false
    pendingKeyword = ''
    clearCountdown()
    clearCallClock()
    stage = 4
    logRecovery(4, 'call_cap', '')
    sendText(dj.callCap({ kind: 'hard', lang }))
    sendJson({ type: 'end' })
    mic = 'ended'
    emitHud('call_cap')
    closeSession({ fromCallCap: true })
  }

  function sendJson(obj) {
    try {
      send(obj)
    } catch (err) {
      logger.error?.('send_error', err?.message)
    }
  }

  function nowMs() {
    return now()
  }

  function beginCountdown(atStage) {
    deadlineAt = nowMs() + delays[atStage]
    armedDelayMs = delays[atStage]
  }

  function clearCountdown() {
    deadlineAt = null
    armedDelayMs = null
  }

  function countdownInfo() {
    if (deadlineAt == null || stage >= 4 || mic === 'ended') return null
    return {
      nextStage: stage + 1,
      totalMs: armedDelayMs,
      remainingMs: Math.max(0, deadlineAt - nowMs()),
    }
  }

  function emitHud(event = 'snapshot') {
    if (!hudEnabled) return
    let data
    try {
      data = dj.getHudData(callerId)
    } catch (err) {
      logger.error?.('hud_data_error', err?.message)
      return
    }
    const lastEvent = recoveryLog.length ? recoveryLog[recoveryLog.length - 1] : null
    sendJson({
      type: 'hud',
      event,
      snapshot: {
        caller: callerId,
        callNumber,
        lang,
        langSource,
        detection: lastDetection,
        mic,
        stage,
        recovery: {
          stage,
          reason: lastEvent ? lastEvent.reason : null,
          keyword: pendingKeyword || '',
          countdown: countdownInfo(),
        },
        recoveryLog: recoveryLog.slice(-6),
        memory: data.memory,
        promises: data.promises,
        openPromise: data.openPromise,
        pendingConsent: data.pendingConsent || null,
        consents: data.consents || [],
        ledger: data.ledger || [],
        scheduled: data.scheduled || [],
        metrics: metrics ? metrics.snapshot() : null,
        call: data.call,
        callTime: callTimeInfo(),
        at: nowMs(),
      },
    })
  }

  function sendText(text) {
    if (!text) return
    for (const token of tokenizeText(text)) {
      sendJson({ type: 'text', token, last: false })
    }
    sendJson({ type: 'text', token: '', last: true })
    lastHaruText = text
  }

  function logRecovery(nextStage, reason, keyword = '') {
    recoveryLog.push({ stage: nextStage, reason: reason || 'silence', keyword: keyword || '', at: nowMs() })
    while (recoveryLog.length > 12) recoveryLog.shift()
    metrics?.markRecovery(nextStage)
  }

  function handleStage(nextStage, reason = 'silence') {
    if (closed) return
    stage = nextStage
    logRecovery(nextStage, reason, pendingKeyword)
    if (nextStage >= 4) {
      sendText(dj.recovery({ stage: 4, lang, keyword: pendingKeyword }))
      mic = 'listening'
      clearCountdown()
      emitHud('recovery')
      sendJson({ type: 'end' })
      mic = 'ended'
      emitHud('call_ended')
      closeSession({ fromStage4: true })
      return
    }
    const keyword = nextStage === 2 ? pendingKeyword : ''
    if (nextStage === 2 && !keyword) {
      // Nothing captured — never invent a paraphrase (persona §4).
      sendText(dj.recovery({ stage: 2, lang, keyword: '' }))
      expectingConfirm = false
    } else {
      sendText(dj.recovery({ stage: nextStage, lang, keyword }))
      expectingConfirm = nextStage === 2 && Boolean(keyword)
    }
    mic = 'listening'
    // The silence timer has already re-armed itself for delays[nextStage].
    beginCountdown(nextStage)
    emitHud('recovery')
  }

  const silence = makeSilence({
    onStage: (_id, s, reason) => handleStage(s, reason),
    delays: config?.silenceDelays,
  })

  async function handlePrompt(text) {
    const raw = String(text || '').trim()
    if (!raw) return
    // While Haru is waiting for a Memory Permission answer, "네 / 오늘만 / 아니요"
    // are real answers — not backchannels — so they go straight to the DJ.
    const pendingConsent = dj.getPendingConsent?.(callerId) || null
    const consentAnswer = pendingConsent ? classifyConsent(raw) : null
    const cls = consentAnswer ? 'consent' : classifyUtterance(raw, { expectingConfirm, lastHaruText })

    if (cls === 'confirm') {
      silence.reset(convId)
      expectingConfirm = false
      pendingKeyword = ''
      stage = 0
      mic = 'thinking'
      clearCountdown()
      sendText(dj.confirmAck(lang))
      mic = 'listening'
      silence.start(convId)
      beginCountdown(0)
      emitHud('turn_ended')
      return
    }

    if (isFailedTurn(cls)) {
      if (!pendingKeyword) pendingKeyword = extractKeyword(raw)
      mic = 'thinking'
      clearCountdown()
      emitHud('turn_started')
      // Advance from wherever the recovery clock currently sits:
      // 1st failed turn -> Stage 1, 2nd -> Stage 2, 3rd -> Stage 3, 4th -> warm close.
      silence.failedTurn(convId)
      return
    }

    // A real answer — reset recovery state.
    silence.reset(convId)
    expectingConfirm = false
    pendingKeyword = ''
    stage = 0
    mic = 'thinking'
    clearCountdown()
    emitHud('turn_started')

    const controller = new AbortController()
    currentAbort = controller

    let fullText = ''
    const plays = []
    let spoke = false
    let controlTurn = false
    spokenThisTurn = ''
    metrics?.beginTurn()
    try {
      for await (const ev of dj.stream({ callerId, text: raw, lang, signal: controller.signal })) {
        if (ev.type === 'text') {
          if (!spoke) {
            spoke = true
            metrics?.firstToken()
            mic = 'speaking'
            emitHud('haru_speaking')
          }
          fullText += ev.token
          spokenThisTurn += ev.token
          sendJson({ type: 'text', token: ev.token, last: false })
        } else if (ev.type === 'play') {
          plays.push(ev)
        } else if (ev.type === 'language') {
          lastDetection = ev.detection
          if (ev.changed) {
            lang = ev.lang
            langSource = 'auto'
            emitHud('language')
          }
        } else if (ev.type === 'meta') {
          if (isControlMeta(ev)) controlTurn = true
        }
      }
    } catch (err) {
      logger.error?.('dj_stream_error', err?.message)
    }
    if (controller.signal.aborted) return
    currentAbort = null

    // v3 · thread-hold: answer the interruption first, then finish the thought (once).
    if (pendingResume) {
      if (controlTurn) {
        pendingResume = null
      } else {
        const extra = resumeLine(pendingResume, lang)
        pendingResume = null
        for (const token of tokenizeText(extra)) {
          fullText += token
          sendJson({ type: 'text', token, last: false })
        }
        metrics?.markResume()
      }
    }

    sendJson({ type: 'text', token: '', last: true })
    metrics?.endTurn()
    if (fullText) lastHaruText = fullText
    for (const p of plays) {
      sendJson({ type: 'play', source: p.source, title: p.title, interruptible: true, preemptible: true })
    }
    mic = 'listening'
    silence.start(convId)
    beginCountdown(0)
    emitHud('turn_ended')
  }

  async function handleMessage(msg) {
    if (closed || !msg || typeof msg !== 'object') return
    const type = msg.type

    if (type === 'setup') {
      callerId =
        msg.from ||
        msg.customParameters?.caller ||
        msg.caller ||
        sessionInfo.callerId ||
        'demo-caller'
      const paramLang = msg.customParameters?.lang === 'en' || msg.customParameters?.lang === 'ko' ? msg.customParameters.lang : null
      const explicit = paramLang || explicitSessionLang
      if (explicit) {
        lang = explicit
        langSource = 'explicit'
      }
      convId = msg.sessionId || convId
      const scheduledId = msg.customParameters?.scheduled || msg.customParameters?.scheduledId || ''
      metrics?.markSetup()
      mic = 'thinking'
      const out = dj.openCall({ callerId, lang: explicit || lang, scheduledId })
      lang = out.lang || lang
      callNumber = out.callNumber || 1
      if (explicit && out.lang === explicit) langSource = 'explicit'
      else if (out.profileLang && out.profileLang === out.lang) langSource = 'profile'
      else if (out.lang === 'en' && explicit !== 'ko') langSource = out.lang === 'en' ? 'explicit' : langSource
      else if (!explicit) langSource = 'default'
      sendText(out.text)
      metrics?.markGreeting()
      mic = 'listening'
      silence.start(convId)
      beginCountdown(0)
      startCallClock()
      emitHud('call_started')
      return
    }

    if (type === 'prompt') {
      if (msg.last === false) return // partial transcript; wait for the final one
      await handlePrompt(msg.voicePrompt ?? msg.text ?? '')
      return
    }

    if (type === 'dtmf') {
      silence.reset(convId)
      expectingConfirm = false
      pendingKeyword = ''
      stage = 0
      mic = 'thinking'
      clearCountdown()
      const { text } = dj.dtmf({ callerId, digit: msg.digit ?? msg.Digits ?? '', lang })
      if (text) sendText(text)
      mic = 'listening'
      silence.start(convId)
      beginCountdown(0)
      emitHud('turn_ended')
      return
    }

    if (type === 'interrupt') {
      // v3 · thread-hold: remember the interrupted tail (one-shot, ≤70 chars).
      const resume = computeResume(spokenThisTurn, msg.utteranceUntilInterrupt || '', lang)
      if (resume && !pendingResume) pendingResume = resume
      metrics?.endInterruptedTurn()
      metrics?.markInterrupt()
      currentAbort?.abort()
      currentAbort = null
      spokenThisTurn = ''
      silence.reset(convId)
      expectingConfirm = false
      pendingKeyword = ''
      stage = 0
      mic = 'listening'
      // Haru has stopped; if the caller stays quiet for 3.0 s, Stage 1 starts.
      silence.start(convId)
      beginCountdown(0)
      emitHud('interrupted')
      return
    }

    if (type === 'error') {
      logger.error?.('conversation_relay_error', msg.description || msg.error)
      currentAbort?.abort()
      silence.reset(convId)
      stage = 3
      mic = 'thinking'
      clearCountdown()
      logRecovery(3, 'error', pendingKeyword)
      sendText(dj.recovery({ stage: 3, lang, keyword: pendingKeyword }))
      mic = 'listening'
      silence.start(convId, 3) // next timer: 3.5 s -> Stage 4 warm close
      beginCountdown(3)
      emitHud('recovery')
      return
    }
  }

  function enqueue(msg) {
    queue = queue.then(() => handleMessage(msg)).catch((err) => logger.error?.('relay_session_error', err?.message))
    return queue
  }

  function closeSession() {
    if (closed) return
    closed = true
    try {
      silence.reset(convId)
    } catch {
      /* ignore */
    }
    clearCountdown()
    clearCallClock()
    currentAbort?.abort()
    mic = 'ended'
    try {
      dj.endCall(callerId)
    } catch (err) {
      logger.error?.('end_call_error', err?.message)
    }
  }

  return {
    enqueue,
    close: closeSession,
    get callerId() {
      return callerId
    },
    get lang() {
      return lang
    },
    get langSource() {
      return langSource
    },
    get conversationId() {
      return convId
    },
    get stage() {
      return stage
    },
    get mic() {
      return mic
    },
    get callNumber() {
      return callNumber
    },
    get callTime() {
      return callTimeInfo()
    },
  }
}
