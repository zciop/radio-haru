import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { startServer } from '../server/app.mjs'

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
    throw new Error('waitFor timeout; msgs=' + JSON.stringify(msgs.map((m) => m.type + ':' + (m.event || m.token || m.title || ''))))
  }
  async function waitTurn(from) {
    const end = await waitFor((m) => m.type === 'text' && m.last === true, { from })
    const endIdx = msgs.indexOf(end)
    const text = msgs
      .slice(from, endIdx)
      .filter((m) => m.type === 'text')
      .map((m) => m.token)
      .join('')
    return { text, nextIndex: endIdx + 1 }
  }
  return { ws, msgs, ready, send, waitFor, waitTurn, close: () => ws.close() }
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
  const dataDir = mkdtempSync(join(tmpdir(), 'haru-hud-'))
  const haru = await startServer({
    env: {
      PORT: '0',
      HOST: '127.0.0.1',
      DATA_DIR: dataDir,
      SILENCE_DELAYS_MS: '90,90,90,90',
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

const wsBase = (haru) => haru.url.replace('http', 'ws')

test('HUD snapshot: memory, promises, language and countdown update live; Twilio clients never receive hud frames', async () => {
  await withServer({ SILENCE_DELAYS_MS: '600,600,600,600' }, async (haru) => {
    const caller = '+15550004444'
    const hud = openClient(`${wsBase(haru)}/ws?caller=${encodeURIComponent(caller)}&lang=ko&hud=1`)
    await hud.ready
    hud.send({ type: 'setup', from: caller, sessionId: 'hud1', customParameters: { lang: 'ko', caller } })

    const greet = await hud.waitTurn(0)
    assert.match(greet.text, /하루예요/)
    const started = await hud.waitFor((m) => m.type === 'hud' && m.event === 'call_started')
    assert.equal(started.snapshot.mic, 'listening')
    assert.equal(started.snapshot.callNumber, 1)
    assert.equal(started.snapshot.stage, 0)
    assert.equal(started.snapshot.lang, 'ko')
    assert.equal(started.snapshot.recovery.countdown.nextStage, 1)
    assert.equal(started.snapshot.recovery.countdown.totalMs, 600)
    assert.ok(started.snapshot.recovery.countdown.remainingMs > 0)
    assert.deepEqual(started.snapshot.memory.observations, [])
    assert.deepEqual(started.snapshot.promises, [])

    // A promise is held for Memory Permission -> the HUD shows the pending question, nothing is saved yet.
    const before = hud.msgs.length
    hud.send({ type: 'prompt', voicePrompt: '금요일에 산책할게요', last: true })
    const ask = await hud.waitTurn(before)
    assert.match(ask.text, /금요일에 산책하기/)
    assert.match(ask.text, /기억해 둘까요/)
    const pendingEnded = await hud.waitFor((m) => m.type === 'hud' && m.event === 'turn_ended', { from: before })
    assert.equal(pendingEnded.snapshot.openPromise, null)
    assert.deepEqual(pendingEnded.snapshot.promises, [])
    assert.equal(pendingEnded.snapshot.pendingConsent.kind, 'promise')
    assert.equal(pendingEnded.snapshot.pendingConsent.text, '금요일에 산책하기')
    assert.deepEqual(pendingEnded.snapshot.consents, [])
    const speaking = hud.msgs.slice(before).find((m) => m.type === 'hud' && m.event === 'haru_speaking')
    assert.ok(speaking, 'a haru_speaking HUD event was emitted')

    // The caller says yes -> saved; HUD shows the promise card, the consent chip and the decision log.
    const beforeYes = hud.msgs.length
    hud.send({ type: 'prompt', voicePrompt: '네', last: true })
    const reply = await hud.waitTurn(beforeYes)
    assert.match(reply.text, /기억하고 있을게요/)
    const ended = await hud.waitFor((m) => m.type === 'hud' && m.event === 'turn_ended', { from: beforeYes })
    assert.equal(ended.snapshot.openPromise.text, '금요일에 산책하기')
    assert.equal(ended.snapshot.openPromise.status, 'open')
    assert.equal(ended.snapshot.openPromise.consent, 'granted')
    assert.equal(ended.snapshot.pendingConsent, null)
    assert.equal(ended.snapshot.consents.at(-1).status, 'granted')
    assert.equal(ended.snapshot.promises.length, 1)
    assert.ok(ended.snapshot.memory.observations.some((o) => o.includes('금요일에 산책하기')))
    assert.deepEqual(ended.snapshot.memory.traits, { language: 'ko' })
    assert.equal(ended.snapshot.recovery.countdown.nextStage, 1)
    assert.equal(ended.snapshot.recovery.countdown.totalMs, 600)

    // Misrecognition ladder: 1 -> 2 -> 3 without waiting for silence.
    const fromMis = hud.msgs.length
    hud.send({ type: 'prompt', voicePrompt: '음...', last: true })
    const rec1 = await hud.waitFor((m) => m.type === 'hud' && m.event === 'recovery' && m.snapshot.stage === 1, { from: fromMis })
    assert.equal(rec1.snapshot.recovery.reason, 'misrecognition')
    assert.equal(rec1.snapshot.recoveryLog.at(-1).stage, 1)
    assert.equal(rec1.snapshot.recoveryLog.at(-1).reason, 'misrecognition')

    hud.send({ type: 'prompt', voicePrompt: '음...', last: true })
    const rec2 = await hud.waitFor((m) => m.type === 'hud' && m.event === 'recovery' && m.snapshot.stage === 2, { from: fromMis })
    assert.equal(rec2.snapshot.recovery.reason, 'misrecognition')

    hud.send({ type: 'prompt', voicePrompt: '음...', last: true })
    const rec3 = await hud.waitFor((m) => m.type === 'hud' && m.event === 'recovery' && m.snapshot.stage === 3, { from: fromMis })
    assert.equal(rec3.snapshot.recovery.reason, 'misrecognition')
    assert.equal(rec3.snapshot.recovery.countdown.nextStage, 4)
    hud.close()
    await new Promise((r) => setTimeout(r, 60))

    // A plain Conversation Relay connection (no ?hud=1) gets protocol frames only.
    const plain = openClient(`${wsBase(haru)}/ws?caller=%2B15550004445`)
    await plain.ready
    plain.send({ type: 'setup', from: '+15550004445', sessionId: 'plain1', customParameters: { lang: 'ko' } })
    const g2 = await plain.waitTurn(0)
    assert.match(g2.text, /하루예요/)
    const b2 = plain.msgs.length
    plain.send({ type: 'prompt', voicePrompt: '오늘 좀 힘들었어요', last: true })
    await plain.waitTurn(b2)
    assert.ok(plain.msgs.every((m) => ['text', 'play', 'end'].includes(m.type)), 'no hud frames for Twilio-style clients')
    plain.close()
  })
})

test('HUD recovery by silence: stages 1 -> 2 -> 3 -> 4 with reasons and a call_ended snapshot', async () => {
  await withServer({ SILENCE_DELAYS_MS: '90,90,90,90' }, async (haru) => {
    const caller = '+15550006666'
    const c = openClient(`${wsBase(haru)}/ws?caller=${encodeURIComponent(caller)}&lang=ko&hud=1`)
    await c.ready
    c.send({ type: 'setup', from: caller, sessionId: 'silence-hud', customParameters: { lang: 'ko' } })
    const greet = await c.waitTurn(0)
    const from = greet.nextIndex

    const full = await waitForText(c, /아직 거기 계세요[\s\S]*전파가 영 안 좋네요[\s\S]*오늘은 여기까지 들을게요/, { from, timeout: 2000 })
    assert.match(full, /놓쳤어요/)
    await c.waitFor((m) => m.type === 'end', { from, timeout: 1500 })
    const ended = await c.waitFor((m) => m.type === 'hud' && m.event === 'call_ended', { from })
    assert.equal(ended.snapshot.stage, 4)
    assert.equal(ended.snapshot.mic, 'ended')
    const stages = ended.snapshot.recoveryLog.map((r) => r.stage)
    assert.deepEqual(stages, [1, 2, 3, 4])
    assert.ok(ended.snapshot.recoveryLog.every((r) => r.reason === 'silence'))
    c.close()
  })
})

test('bilingual live call: English utterance flips the reply, the HUD badge and the next call TwiML profile; explicit lang=ko wins', async () => {
  await withServer({ SILENCE_DELAYS_MS: '120,120,120,120' }, async (haru) => {
    const caller = '+15550005555'
    const c = openClient(`${wsBase(haru)}/ws?caller=${encodeURIComponent(caller)}&lang=ko&hud=1`)
    await c.ready
    c.send({ type: 'setup', from: caller, sessionId: 'bi-hud', customParameters: { lang: 'ko' } })
    const greet = await c.waitTurn(0)
    assert.match(greet.text, /하루예요/)

    const before = c.msgs.length
    c.send({ type: 'prompt', voicePrompt: 'Hello, how is your night going?', last: true })
    const turn = await c.waitTurn(before)
    assert.match(turn.text, /How was your day today/)

    const langEv = await c.waitFor((m) => m.type === 'hud' && m.event === 'language', { from: before })
    assert.equal(langEv.snapshot.lang, 'en')
    assert.equal(langEv.snapshot.langSource, 'auto')
    assert.equal(langEv.snapshot.detection.lang, 'en')
    assert.equal(langEv.snapshot.memory.traits.language, 'en')

    // Silence after the English turn -> Stage 1 recovery is spoken in English.
    const enRecovery = await waitForText(c, /Are you still there/, { from: before, timeout: 800 })
    assert.match(enRecovery, /Are you still there/)
    const recHud = await c.waitFor((m) => m.type === 'hud' && m.event === 'recovery' && m.snapshot.stage === 1, { from: before })
    assert.equal(recHud.snapshot.lang, 'en')
    c.close()
    await new Promise((r) => setTimeout(r, 60))

    const memRes = await (await fetch(`${haru.url}/api/memory?caller=${encodeURIComponent(caller)}`)).json()
    assert.equal(memRes.memory.traits.language, 'en')

    // The next call's TwiML (Conversation Relay default language profile) follows the stored trait.
    const twimlRes = await fetch(`${haru.url}/twiml`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ From: caller, To: '+15557654321' }),
    })
    const xml = await twimlRes.text()
    assert.match(xml, /language="en-US"/)
    assert.match(xml, /<Parameter name="lang" value="en" \/>/)

    // Explicit --lang ko stays compatible.
    const koRes = await fetch(`${haru.url}/twiml`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ From: caller, lang: 'ko' }),
    })
    const koXml = await koRes.text()
    assert.match(koXml, /language="ko-KR"/)
    assert.match(koXml, /<Parameter name="lang" value="ko" \/>/)

    // Call #2 with no explicit language: opens in English from the remembered profile.
    const c2 = openClient(`${wsBase(haru)}/ws?caller=${encodeURIComponent(caller)}&hud=1`)
    await c2.ready
    c2.send({ type: 'setup', from: caller, sessionId: 'bi-hud-2' })
    const greet2 = await c2.waitTurn(0)
    assert.match(greet2.text, /this is Haru/i)
    const hud2 = await c2.waitFor((m) => m.type === 'hud' && m.event === 'call_started')
    assert.equal(hud2.snapshot.lang, 'en')
    assert.equal(hud2.snapshot.langSource, 'profile')
    assert.equal(hud2.snapshot.callNumber, 2)
    c2.close()
  })
})

test('the simulator page ships the split HUD and the one-click two-call replay', async () => {
  await withServer({}, async (haru) => {
    const html = await (await fetch(`${haru.url}/`)).text()
    assert.match(html, /로컬 시뮬레이터|Live Call HUD/)
    for (const needle of ['기억', 'MEMORY', '약속', 'PROMISES', '복구', 'RECOVERY 1→2→3', 'id="replayKo"', 'id="replayEn"', 'hud: \'1\'', 'id="langMeterText"', 'id="promises"', 'id="steps"', 'id="consentBox"', 'MEMORY PERMISSION', '기억 허가 ✓', 'id="callCapText"', '통화 시간 캡']) {
      assert.ok(html.includes(needle), `simulator page is missing ${needle}`)
    }
  })
})
