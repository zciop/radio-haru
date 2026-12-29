// Radio Haru — Twilio Agent Connect runtime (HARU_RUNTIME=tac).
//
// ADAPTER, not the default: Conversation Relay (HARU_RUNTIME=relay) stays the
// default because Agent Connect 2.8.0 has no audio `play` API (the 15-second
// song clip) and no silence event (we own the timer in tac-session.mjs).
//
// Only verified facts from twilio-agent-connect@2.8.0 dist/index.d.ts are used:
//   TAC.create({config: TACConfig.fromEnv()})
//   new VoiceChannel(tac, {defaultTwimlOptions})
//   tac.registerChannel(voiceChannel)
//   tac.onMessageReady(async ({conversationId, message, session, abortSignal}) => …)
//   tac.onInterrupt(({conversationId, utteranceUntilInterrupt, durationUntilInterruptMs}) => …)
//   voiceChannel.onDtmf / onCallStatus / onCallEnded / onInboundCallTwiml
//   voiceChannel.sendResponse(conversationId, text)
//   voiceChannel.initiateOutboundConversation({to, from, twimlOptions})
//   new TACServer(tac, {voiceChannel, host, port}) → server.start()
//
// The package is an OPTIONAL dependency: it is imported dynamically only when
// HARU_RUNTIME=tac is selected, so the default relay runtime never needs it.
import { createTacSession } from './tac-session.mjs'
import { createSilenceTimer } from './silence-timer.mjs'

export const TAC_PACKAGE_HINT =
  'HARU_RUNTIME=tac requires twilio-agent-connect@^2.8.0. Install it with: npm install twilio-agent-connect@^2.8.0 (it is an optional dependency, Node >= 22.13.0).'

export async function loadTacModule(tacModule = null) {
  if (tacModule) return tacModule
  try {
    return await import('twilio-agent-connect')
  } catch (err) {
    const e = new Error(TAC_PACKAGE_HINT)
    e.code = 'TAC_NOT_INSTALLED'
    e.cause = err
    throw e
  }
}

export async function startTacRuntime({
  config = {},
  dj,
  store,
  scheduler = null,
  metrics = null,
  logger = console,
  tacModule = null,
  makeSilence = (opts) => createSilenceTimer(opts),
} = {}) {
  const tacMod = await loadTacModule(tacModule)
  const { TAC, TACConfig, VoiceChannel, TACServer } = tacMod
  if (!TAC || !VoiceChannel || !TACServer) throw new Error('twilio-agent-connect: unexpected exports (expected TAC, VoiceChannel, TACServer)')

  const tac = await TAC.create({ config: TACConfig.fromEnv() })
  const voiceChannel = new VoiceChannel(tac, {
    defaultTwimlOptions: {
      voice: config.voice,
      language: config.language,
      languages: [
        { code: config.language, voice: config.voice },
        { code: config.languageEn || 'en-US', voice: config.voiceEn || config.voice },
      ],
      ttsProvider: config.ttsProvider,
      dtmfDetection: true,
      interruptible: 'any',
      interruptSensitivity: 'medium',
      speechTimeout: 'auto',
    },
  })
  tac.registerChannel(voiceChannel)

  const sessions = new Map() // conversationId -> tacSession

  function channelFor(voiceChannel, conversationId) {
    return {
      conversationId,
      async speak(text) {
        await voiceChannel.sendResponse(conversationId, text)
      },
      end() {
        // TAC 2.8.0 has no documented "hang up" call here (probe P4): the call
        // ends through the TwiML / onCallEnded flow. Skeleton: no-op.
        if (typeof voiceChannel.endCall === 'function') voiceChannel.endCall(conversationId)
      },
    }
  }

  function ensureSession(conversationId, session = {}) {
    if (sessions.has(conversationId)) return sessions.get(conversationId)
    const callerId =
      session.authorInfo?.address || session.metadata?.caller || session.callSid || conversationId
    // Outbound callback: scheduledId arrives in custom parameters / metadata
    // (probe P1) or is matched against the scheduler's calling record.
    let scheduledId = session.metadata?.scheduledId || session.metadata?.scheduled || ''
    if (!scheduledId && scheduler) {
      const match = store
        .listScheduled({ callerId })
        .find((r) => r.status === 'calling' || r.status === 'scheduled')
      if (match) scheduledId = match.id
    }
    const s = createTacSession({
      channel: channelFor(voiceChannel, conversationId),
      dj,
      store,
      config,
      logger,
      scheduler,
      metrics,
      makeSilence,
      sessionInfo: {
        conversationId,
        callerId,
        lang: session.metadata?.lang === 'en' ? 'en' : session.metadata?.lang === 'ko' ? 'ko' : undefined,
      },
    })
    sessions.set(conversationId, s)
    s.onSetup({ callerId, lang: session.metadata?.lang || '', scheduledId }).catch((err) => logger.error?.('tac_setup_error', err?.message))
    return s
  }

  tac.onMessageReady(async ({ conversationId, message, session, abortSignal } = {}) => {
    const s = ensureSession(conversationId, session)
    const text = typeof message === 'string' ? message : message?.text || message?.body || ''
    // Responses are spoken through sendResponse inside the session — return null
    // so TAC does not auto-send a second copy.
    s.onPrompt(text)
    return null
  })

  tac.onInterrupt?.(({ conversationId, utteranceUntilInterrupt, durationUntilInterruptMs } = {}) => {
    sessions.get(conversationId)?.onInterrupt({ utteranceUntilInterrupt, durationUntilInterruptMs })
  })

  tac.onConversationEnded?.(({ session } = {}) => {
    const id = session?.conversationId
    if (!id) return
    sessions.get(id)?.onEnd()
    sessions.delete(id)
  })

  voiceChannel.onDtmf?.(({ conversationId, digit } = {}) => {
    sessions.get(conversationId)?.onDtmf(digit)
  })
  voiceChannel.onCallStatus?.(async (event = {}) => {
    await scheduler?.onCallStatus?.(event)
  })
  voiceChannel.onCallEnded?.((session = {}) => {
    const id = session.conversationId
    if (id) {
      sessions.get(id)?.onEnd()
      sessions.delete(id)
    }
  })

  const server = new TACServer(tac, { voiceChannel, host: config.host, port: config.port })
  await server.start()
  logger.info?.('tac_runtime_started', { port: config.port })

  return {
    server,
    tac,
    voiceChannel,
    sessions,
    close: async () => {
      try {
        await server.close?.()
      } catch {
        /* ignore */
      }
      for (const s of sessions.values()) s.onEnd()
      sessions.clear()
    },
  }
}
