import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { startServer } from '../server/app.mjs'
import { computeTwilioSignature } from '../server/twilio.mjs'

const CALLER = '+15551234567'

function openClient(url) {
  const ws = new WebSocket(url)
  const msgs = []
  ws.on('message', (d) => {
    try {
      msgs.push(JSON.parse(d.toString()))
    } catch {
      /* ignore */
    }
  })
  const ready = new Promise((resolve, reject) => {
    ws.on('open', resolve)
    ws.on('error', reject)
  })
  const send = (obj) => ws.send(JSON.stringify(obj))
  async function waitFor(predicate, { timeout = 2000, from = 0 } = {}) {
    const start = Date.now()
    while (Date.now() - start < timeout) {
      for (let i = from; i < msgs.length; i++) {
        if (predicate(msgs[i], i)) return msgs[i]
      }
      await new Promise((r) => setTimeout(r, 10))
    }
    throw new Error('waitFor timeout; msgs=' + JSON.stringify(msgs.map((m) => m.type + ':' + (m.token || m.title || ''))))
  }
  async function waitTurn(from) {
    await waitFor((m) => m.type === 'text' && m.last === true, { from })
    const slice = msgs.slice(from)
    const endIdx = slice.findIndex((m) => m.type === 'text' && m.last === true)
    const text = slice
      .slice(0, endIdx)
      .filter((m) => m.type === 'text')
      .map((m) => m.token)
      .join('')
    return { text, nextIndex: from + endIdx + 1 }
  }
  return { ws, msgs, ready, send, waitFor, waitTurn, waitForText, close: () => ws.close() }
}

async function waitForText(client, regex, { from = 0, timeout = 1500 } = {}) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const text = client.msgs
      .slice(from)
      .filter((m) => m.type === 'text')
      .map((m) => m.token || '')
      .join('')
    if (regex.test(text)) return text
    await new Promise((r) => setTimeout(r, 10))
  }
  const seen = client.msgs.slice(from).map((m) => m.type + ':' + (m.token ?? '')).join('')
  throw new Error(`waitForText timeout ${regex}; seen=${seen}`)
}

async function withServer(envOverrides, fn) {
  const dataDir = mkdtempSync(join(tmpdir(), 'haru-srv-'))
  const haru = await startServer({
    env: {
      PORT: '0',
      HOST: '127.0.0.1',
      DATA_DIR: dataDir,
      SILENCE_DELAYS_MS: '80,80,80,80',
      LLM_MODE: 'local',
      ...envOverrides,
    },
  })
  try {
    await fn(haru, dataDir)
  } finally {
    await haru.close()
    rmSync(dataDir, { recursive: true, force: true })
  }
}

test('HTTP: health, TwiML webhook, SMS webhook, static simulator and ON AIR', async () => {
  await withServer({}, async (haru) => {
    const health = await (await fetch(`${haru.url}/health`)).json()
    assert.equal(health.ok, true)
    assert.equal(health.service, 'radio-haru')
    assert.equal(health.mode, 'local')

    const twimlRes = await fetch(`${haru.url}/twiml`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ From: CALLER, To: '+15557654321', CallSid: 'CA1' }),
    })
    assert.equal(twimlRes.status, 200)
    assert.match(twimlRes.headers.get('content-type'), /text\/xml/)
    const xml = await twimlRes.text()
    assert.match(xml, /<ConversationRelay/)
    assert.match(xml, /wss?:\/\/127\.0\.0\.1:\d+\/ws/)
    assert.match(xml, new RegExp(`name="caller" value="\\+15551234567"`))

    const smsRes = await fetch(`${haru.url}/sms`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ From: CALLER, Body: '오늘도 화이팅' }),
    })
    assert.equal(smsRes.status, 200)
    assert.match(await smsRes.text(), /하루예요/)

    const page = await fetch(`${haru.url}/`)
    assert.equal(page.status, 200)
    assert.match(await page.text(), /로컬 시뮬레이터/)

    const onair = await (await fetch(`${haru.url}/api/onair`)).json()
    assert.ok(Array.isArray(onair.promises))

    const clip = await fetch(`${haru.url}/clips/manifest.json`)
    assert.equal(clip.status, 200)
    assert.ok((await clip.json()).clips.quiet.length > 0)

    const missing = await fetch(`${haru.url}/../package.json`)
    assert.ok([403, 404].includes(missing.status))

    const cb = await fetch(`${haru.url}/conversation-relay-callback`, { method: 'POST', body: '{}' })
    assert.equal(cb.status, 200)
  })
})

test('WebSocket Conversation Relay: call #1 saves promise + plays clip; call #2 opens with the promise', async () => {
  await withServer({}, async (haru, dataDir) => {
    const wsUrl = `${haru.url.replace('http', 'ws')}/ws?caller=${encodeURIComponent(CALLER)}`

    // ---- Call #1
    const c1 = openClient(wsUrl)
    await c1.ready
    c1.send({ type: 'setup', from: CALLER, sessionId: 's1', customParameters: { lang: 'ko' } })
    const greet = await c1.waitTurn(0)
    assert.match(greet.text, /하루예요/)

    const beforePromise = c1.msgs.length
    c1.send({ type: 'prompt', voicePrompt: '금요일에 산책할게요', last: true })
    const promiseAsk = await c1.waitTurn(beforePromise)
    assert.match(promiseAsk.text, /금요일에 산책하기/)
    assert.match(promiseAsk.text, /기억해 둘까요/)
    // Memory Permission: held until the caller says yes
    assert.equal(haru.store.getOpenPromise(CALLER), null)

    const beforeConsent = c1.msgs.length
    c1.send({ type: 'prompt', voicePrompt: '네', last: true })
    const consentReply = await c1.waitTurn(beforeConsent)
    assert.match(consentReply.text, /기억하고 있을게요/)
    assert.equal(haru.store.getOpenPromise(CALLER).text, '금요일에 산책하기')
    assert.equal(haru.store.getOpenPromise(CALLER).consent, 'granted')

    const beforeSong = c1.msgs.length
    c1.send({ type: 'prompt', voicePrompt: '신나는 노래 듣고 싶어요', last: true })
    const songReply = await c1.waitTurn(beforeSong)
    assert.match(songReply.text, /신청곡/)
    const play = await c1.waitFor((m) => m.type === 'play', { from: songReply.nextIndex })
    assert.match(play.source, /\/clips\/upbeat-01\.wav$/)
    assert.equal(play.interruptible, true)
    assert.equal(play.preemptible, true)
    c1.close()
    await new Promise((r) => setTimeout(r, 60))

    const onair = await (await fetch(`${haru.url}/api/onair`)).json()
    assert.equal(onair.promises[0].caller, '+1***4567')
    assert.ok(onair.calls.some((c) => c.endedAt && /금요일에 산책할게요/.test(c.summary)))

    // ---- Call #2 from the same number
    const c2 = openClient(wsUrl)
    await c2.ready
    c2.send({ type: 'setup', from: CALLER, sessionId: 's2', customParameters: { lang: 'ko' } })
    const greet2 = await c2.waitTurn(0)
    assert.match(greet2.text, /금요일에 산책하기/)
    assert.match(greet2.text, /갔다 오셨어요/)
    c2.close()

    // Memory is persisted on disk
    const memRes = await (await fetch(`${haru.url}/api/memory?caller=${encodeURIComponent(CALLER)}`)).json()
    assert.ok(memRes.memory.observations.length > 0)
    assert.ok(memRes.memory.summaries.length > 0)
  })
})

test('WebSocket: 4-stage silence recovery (1→2→3→4) ends with warm close + end message', async () => {
  await withServer({ SILENCE_DELAYS_MS: '80,80,80,80' }, async (haru) => {
    const c = openClient(`${haru.url.replace('http', 'ws')}/ws?caller=%2B15550002222`)
    await c.ready
    c.send({ type: 'setup', from: '+15550002222', sessionId: 'silence', customParameters: { lang: 'ko' } })
    const greet = await c.waitTurn(0)
    assert.match(greet.text, /하루예요/)

    // Stay silent: 80ms -> stage 1, 80ms -> stage 2 (no keyword), 80ms -> stage 3, 80ms -> stage 4 + end
    const full = await waitForText(c, /아직 거기 계세요[\s\S]*전파가 영 안 좋네요[\s\S]*오늘은 여기까지 들을게요/, { from: greet.nextIndex, timeout: 1500 })
    assert.match(full, /놓쳤어요/)
    await c.waitFor((m) => m.type === 'end', { timeout: 1200 })
    c.close()
  })
})

test('WebSocket: misrecognition jumps to recovery; DTMF digit answers and resets the timer', async () => {
  await withServer({ SILENCE_DELAYS_MS: '150,150,150,150' }, async (haru) => {
    const c = openClient(`${haru.url.replace('http', 'ws')}/ws?caller=%2B15550003333`)
    await c.ready
    c.send({ type: 'setup', from: '+15550003333', sessionId: 'mis', customParameters: { lang: 'ko' } })
    const greet = await c.waitTurn(0)

    const from = c.msgs.length
    c.send({ type: 'prompt', voicePrompt: '음...', last: true })
    await waitForText(c, /아직 거기 계세요/, { from, timeout: 500 })

    // Press DTMF 1 — Haru answers immediately and recovery resets
    const fromDtmf = c.msgs.length
    c.send({ type: 'dtmf', digit: '1' })
    const dtmfTurn = await c.waitTurn(fromDtmf)
    assert.match(dtmfTurn.text, /1번이요/)

    // Partial transcripts (last:false) are ignored
    const countBefore = c.msgs.length
    c.send({ type: 'prompt', voicePrompt: '신나는', last: false })
    await new Promise((r) => setTimeout(r, 60))
    assert.ok(!c.msgs.slice(countBefore).some((m) => m.type === 'text' && /신청곡/.test(m.token || '')))

    // Interrupt starts a fresh 3.0 s (here 150ms) clock -> stage 1 again
    const fromInt = c.msgs.length
    c.send({ type: 'interrupt' })
    await waitForText(c, /아직 거기 계세요/, { from: fromInt, timeout: 1200 })
    c.close()
  })
})

test('Twilio signature verification: unsigned requests are rejected when auth token is set', async () => {
  const token = 'test_token_abc'
  await withServer(
    {
      TWILIO_AUTH_TOKEN: token,
      TWILIO_ACCOUNT_SID: 'ACtest',
      TWILIO_VOICE_PUBLIC_DOMAIN: 'haru.ngrok.app',
      HOST: '127.0.0.1',
      PORT: '0',
    },
    async (haru) => {
      // publicBaseUrl uses the configured PORT (default 3000) for clips only; webhook url uses publicDomain
      const body = new URLSearchParams({ From: CALLER, To: '+15550000000' })
      const res = await fetch(`${haru.url}/twiml`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body,
      })
      assert.equal(res.status, 403)

      const params = { From: CALLER, To: '+15550000000' }
      const sig = computeTwilioSignature(token, 'https://haru.ngrok.app/twiml', params)
      const okRes = await fetch(`${haru.url}/twiml`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': sig },
        body: new URLSearchParams(params),
      })
      assert.equal(okRes.status, 200)
      const xml = await okRes.text()
      assert.match(xml, /url="wss:\/\/haru\.ngrok\.app\/ws"/)
    },
  )
})
