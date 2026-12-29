// Radio Haru — HTTP + WebSocket server.
//
//   GET  /health                     service + mode (openai | local)
//   POST /twiml                      Twilio incoming call -> ConversationRelay TwiML
//   WS   /ws                         Conversation Relay stream (Twilio / simulator)
//   POST /conversation-relay-callback  call status / completion events
//   POST /sms (and /webhook)         Twilio SMS webhook (the "text me instead" route)
//   GET  /api/onair                  ON AIR demo snapshot (masked callers)
//   GET  /api/memory?caller=demo     local simulator: what Haru remembers
//   GET  / , /onair , /clips/*       local web simulator, ON AIR page, song clips
import http from 'node:http'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, join, normalize, resolve } from 'node:path'
import { WebSocketServer } from 'ws'
import { loadConfig } from './config.mjs'
import { createStore, createClipStore } from './store.mjs'
import { createDj } from './dj.mjs'
import { createOpenAiLlm } from './llm.mjs'
import { createSilenceTimer } from './silence-timer.mjs'
import { createRelaySession } from './relay-session.mjs'
import { createMetrics } from './metrics.mjs'
import { createScheduler } from './scheduler.mjs'
import { createOutboundAdapter } from './outbound.mjs'
import {
  buildConversationRelayTwiml,
  buildSmsTwiml,
  parseFormBody,
  validateTwilioSignature,
} from './twilio.mjs'
import { SMS_REPLY } from './persona.mjs'
import { detectLanguage } from './language.mjs'

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolvePromise, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > limit) {
        reject(new Error('body_too_large'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolvePromise(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

export async function startServer({ env = process.env, llm: injectedLlm } = {}) {
  const config = loadConfig(env)
  const store = createStore(config.dataDir)
  const clips = createClipStore(config.publicDir)

  let llm = injectedLlm
  if (!llm) {
    const useOpenAi =
      config.llmMode !== 'local' &&
      (config.llmMode === 'openai' ? Boolean(config.openaiApiKey) : Boolean(config.openaiApiKey))
    llm = createOpenAiLlm({
      apiKey: useOpenAi ? config.openaiApiKey : '',
      baseUrl: config.openaiBaseUrl,
      model: config.openaiModel,
    })
  }

  const dj = createDj({
    store,
    clips,
    llm,
    publicBaseUrl: () => config.publicBaseUrl,
    logger: console,
    tz: config.tz,
  })

  // v3 · measurable relay craft + Promise Callback scheduler (relay runtime).
  const metrics = createMetrics()
  const outbound = createOutboundAdapter({ config })
  const scheduler = createScheduler({ store, outbound, config, logger: console, tz: config.tz, intervalMs: config.schedulerIntervalMs })

  // HARU_RUNTIME=tac — the same brain on Twilio Agent Connect (adapter; see server/tac.mjs).
  if (config.runtime === 'tac') {
    const { startTacRuntime } = await import('./tac.mjs')
    const tac = await startTacRuntime({ config, dj, store, scheduler, metrics, logger: console })
    if (config.schedulerEnabled) scheduler.start()
    return {
      runtime: 'tac',
      port: config.port,
      url: `http://${config.host}:${config.port}`,
      config,
      store,
      dj,
      llm,
      clips,
      scheduler,
      metrics,
      outbound,
      tac,
      close: async () => {
        scheduler.stop()
        await tac.close?.()
      },
    }
  }

  function serveStatic(res, filePath) {
    if (!existsSync(filePath) || !statSync(filePath).isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Not found')
      return
    }
    const data = readFileSync(filePath)
    res.writeHead(200, {
      'content-type': MIME[extname(filePath).toLowerCase()] || 'application/octet-stream',
      'content-length': data.length,
      'cache-control': 'no-cache',
    })
    res.end(data)
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
      const path = url.pathname

      if (req.method === 'GET' && path === '/health') {
        return sendJson(res, 200, {
          ok: true,
          service: 'radio-haru',
          mode: llm?.configured ? 'openai' : 'local',
          model: llm?.configured ? config.openaiModel : 'local-dj',
          twilioConfigured: Boolean(config.twilioAccountSid && config.twilioAuthToken),
          signatureRequired: config.requireTwilioSignature,
          publicDomain: config.publicDomain || null,
          silenceDelaysMs: config.silenceDelays,
          callCap: { maxCallSeconds: config.maxCallSeconds, softWrapSeconds: config.softWrapSeconds },
          runtime: config.runtime,
          tz: config.tz,
          metricsSource: config.metricsSource,
          schedulerEnabled: config.schedulerEnabled,
        })
      }

      // v3 · measured relay craft. Server-side numbers only, labelled by source
      // (local-simulator | relay | tac). Nothing is published before a real call.
      if (req.method === 'GET' && path === '/api/metrics') {
        return sendJson(res, 200, { ok: true, source: config.metricsSource, ...metrics.snapshot() })
      }

      if (req.method === 'GET' && path === '/api/onair') {
        return sendJson(res, 200, store.getOnAir())
      }

      if (req.method === 'GET' && path === '/api/memory') {
        const caller = url.searchParams.get('caller') || 'demo-caller'
        return sendJson(res, 200, {
          caller,
          memory: store.getMemory(caller),
          promise: store.getOpenPromise(caller),
          promises: store.listPromises({ callerId: caller, limit: 5 }),
          ledger: store.listLedger(caller, { limit: 20 }),
          scheduled: store.listScheduled({ callerId: caller }),
        })
      }

      if (req.method === 'POST' && (path === '/twiml' || path === '/sms' || path === '/webhook' || path === '/conversation-relay-callback')) {
        const raw = await readBody(req)
        const contentType = String(req.headers['content-type'] || '')
        const params = contentType.includes('application/json')
          ? (() => {
              try {
                return JSON.parse(raw || '{}')
              } catch {
                return {}
              }
            })()
          : parseFormBody(raw)

        // Signature verification (Twilio webhooks). Local simulator/tests can
        // turn it off with REQUIRE_TWILIO_SIGNATURE=false.
        if (config.requireTwilioSignature && path !== '/conversation-relay-callback') {
          const host = req.headers.host || `localhost:${config.port}`
          const fullUrl = config.publicDomain
            ? `https://${config.publicDomain}${req.url}`
            : `http://${host}${req.url}`
          const signature = req.headers['x-twilio-signature']
          const ok = validateTwilioSignature({
            authToken: config.twilioAuthToken,
            signature,
            url: fullUrl,
            params,
          })
          if (!ok) return sendJson(res, 403, { error: 'invalid_signature' })
        }

        if (path === '/twiml') {
          metrics.markTwiml()
          const scheduled = url.searchParams.get('scheduled') || params.scheduled || ''
          const host = req.headers.host || `localhost:${config.port}`
          const wsUrl = config.publicDomain
            ? `wss://${config.publicDomain}/ws`
            : `ws://${host}/ws`
          const caller = params.From || params.Caller || ''
          // Conversation Relay's default language profile follows the caller:
          // an explicit ?lang= param wins, otherwise the language trait Haru
          // remembered from their last call, otherwise Korean.
          const explicitLang = params.lang || params.customParameters?.lang || ''
          let lang = ''
          if (explicitLang === 'en' || explicitLang === 'ko') {
            lang = explicitLang
          } else if (caller) {
            const trait = store.peekMemory(caller)?.traits?.language
            if (trait === 'en' || trait === 'ko') lang = trait
          }
          if (!lang) lang = 'ko'
          const xml = buildConversationRelayTwiml({
            wsUrl,
            caller,
            lang,
            language: lang === 'en' ? config.languageEn : config.language,
            ttsProvider: config.ttsProvider,
            voice: lang === 'en' ? config.voiceEn || config.voice : config.voice,
            speechTimeout: config.speechTimeout,
            customParameters: scheduled ? { scheduled: String(scheduled) } : null,
          })
          res.writeHead(200, { 'content-type': 'text/xml; charset=utf-8' })
          res.end(xml)
          return
        }

        if (path === '/sms' || path === '/webhook') {
          const from = params.From || params.from || 'sms-caller'
          const bodyText = params.Body || params.body || ''
          if (bodyText.trim()) store.addObservation(from, `문자로 보냈다: ${bodyText.trim().slice(0, 80)}`)
          const lang = detectLanguage(bodyText, 'ko') === 'en' ? 'en' : 'ko'
          res.writeHead(200, { 'content-type': 'text/xml; charset=utf-8' })
          res.end(buildSmsTwiml(SMS_REPLY[lang]))
          return
        }

        // /conversation-relay-callback — call status / handoff events.
        const callSid = params.CallSid || params.callSid || params.conversationId || ''
        const callStatus = String(params.CallStatus || params.callStatus || '').toLowerCase()
        console.log('conversation_relay_callback', {
          status: params.type || params.event || params.CallStatus || 'event',
          conversationId: callSid || null,
        })
        if (callSid && callStatus) {
          await scheduler.onCallStatus({
            callSid,
            callStatus,
            callDuration: Number(params.CallDuration || params.callDuration || 0),
            isUnreached: ['busy', 'no-answer', 'failed', 'canceled'].includes(callStatus),
          })
        }
        return sendJson(res, 200, { ok: true })
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        if (path === '/' || path === '/index.html') {
          return serveStatic(res, join(config.publicDir, 'simulator', 'index.html'))
        }
        if (path === '/onair' || path === '/onair/') {
          return serveStatic(res, join(config.publicDir, 'onair', 'index.html'))
        }
        const safeRel = normalize(path).replace(/^([/\\])+/, '')
        const resolved = resolve(config.publicDir, safeRel)
        if (!resolved.startsWith(resolve(config.publicDir))) {
          res.writeHead(403, { 'content-type': 'text/plain' })
          res.end('Forbidden')
          return
        }
        if (existsSync(resolved) && statSync(resolved).isFile()) return serveStatic(res, resolved)
      }

      sendJson(res, 404, { error: 'not_found' })
    } catch (err) {
      console.error('request_error', err?.message)
      if (!res.headersSent) sendJson(res, 500, { error: 'server_error' })
      else res.end()
    }
  })

  const wss = new WebSocketServer({ noServer: true })

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
    if (url.pathname !== '/ws') {
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws._haruQuery = url.searchParams
      wss.emit('connection', ws, req)
    })
  })

  wss.on('connection', (ws, req) => {
    const q = ws._haruQuery || new URL(req.url || '/ws', 'http://x').searchParams
    const relay = createRelaySession({
      send: (obj) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj))
      },
      dj,
      config,
      sessionInfo: {
        callerId: q.get('caller') || undefined,
        lang: q.get('lang') || undefined,
        sessionId: q.get('sessionId') || undefined,
        hud: q.get('hud') === '1',
      },
      makeSilence: (opts) => createSilenceTimer(opts),
      metrics,
      logger: console,
    })

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString())
        relay.enqueue(msg)
      } catch {
        /* ignore malformed frames */
      }
    })
    ws.on('close', () => relay.close())
    ws.on('error', () => relay.close())
  })

  await new Promise((resolvePromise, reject) => {
    server.once('error', reject)
    server.listen(config.port, config.host, () => resolvePromise())
  })

  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : config.port
  if (!config.publicDomain) config.publicBaseUrl = `http://localhost:${port}`

  if (config.schedulerEnabled) scheduler.start()

  return {
    server,
    wss,
    port,
    url: `http://${config.host}:${port}`,
    config,
    store,
    dj,
    llm,
    clips,
    scheduler,
    metrics,
    outbound,
    close: () =>
      new Promise((resolvePromise) => {
        scheduler.stop()
        for (const client of wss.clients) {
          try {
            client.terminate()
          } catch {
            /* ignore */
          }
        }
        wss.close(() => server.close(() => resolvePromise()))
      }),
  }
}
