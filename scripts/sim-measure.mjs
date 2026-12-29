#!/usr/bin/env node
// sim-measure — drive the local Conversation Relay WebSocket simulator (HUD on)
// through a scripted call and save the server-side /api/metrics snapshot as evidence.
//
//   1. POST /twiml          (what Twilio does when the phone rings) → then WS `setup`
//   2. 9 conversation turns (`prompt` frames, waited to `last:true`)
//   3. 5 interrupt cycles   prompt → reply → {type:'interrupt'} → next prompt
//      (records interrupt→next-token for every cycle)
//
//   npm start            (in another terminal)
//   npm run sim:measure  → evidence/latency-sim-<YYYY-MM-DD>.json
//
// The saved file is labelled `local-simulator`: these are server-side numbers
// from the local simulator, NOT end-to-end call latency. Never publish them as
// "average call latency" — a real call must be measured first.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const base = process.argv[2] || process.env.HARU_URL || 'http://127.0.0.1:3000'
const outPath = process.argv[3] || join(root, 'evidence', `latency-sim-${new Date().toISOString().slice(0, 10)}.json`)
const CALLER = '+15550000001'
const TURNS = [
  '안녕하세요',
  '오늘 좀 힘들었어요',
  '네',
  '신나는 노래 듣고 싶어요',
  '조용한 노래 듣고 싶어요',
  '뭐 기억하고 있어?',
  '안녕하세요',
  '이번 주는 좀 나아졌어요',
  '금요일 밤 열 시에 산책 갔는지 전화해 줘',
  '아니요',
  '신나는 노래 듣고 싶어요',
  '조용한 노래 듣고 싶어요',
]
// Each cycle: a prompt (waited to completion) → `interrupt` → wait gap → next prompt.
// The gap varies so the 5 samples are not all the same number.
const INTERRUPT_PROMPTS = ['신나는 노래 듣고 싶어요', '조용한 노래 듣고 싶어요', '이번 주는 좀 나아졌어요', '안녕하세요', '오늘 좀 힘들었어요']
const NEXT_PROMPTS = ['잠깐만요, 다시 말해 줄래요?', '방금 뭐라고 했어요?', '노래 하나만 더 들려줘요', '오늘 얘기 더 하고 싶어요', '안녕하세요']
const INTERRUPT_GAPS_MS = [25, 40, 55, 70, 85]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function waitTurn(msgs, from) {
  return new Promise((resolvePromise, reject) => {
    const start = Date.now()
    const tick = () => {
      const slice = msgs.slice(from)
      if (slice.some((m) => m.type === 'text' && m.last === true)) return resolvePromise()
      if (Date.now() - start > 8000) return reject(new Error('turn timeout'))
      setTimeout(tick, 10)
    }
    tick()
  })
}

async function main() {
  // 1. Ring the phone (POST /twiml) just before the WS `setup`, so callConnectMs
  //    has a sample: TwiML received → Conversation Relay setup received.
  let twimlStatus = null
  try {
    const tw = await fetch(`${base}/twiml`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ From: CALLER, To: '+15550000000', CallSid: 'CAsimmeasure0001' }).toString(),
    })
    twimlStatus = tw.status
    await tw.text()
  } catch {
    twimlStatus = null
  }

  const wsUrl = `${base.replace(/^http/, 'ws')}/ws?hud=1&caller=${encodeURIComponent(CALLER)}&sessionId=sim-measure`
  const ws = new WebSocket(wsUrl)
  const msgs = []
  ws.on('message', (d) => {
    try {
      msgs.push(JSON.parse(d.toString()))
    } catch {
      /* ignore */
    }
  })
  await new Promise((resolvePromise, reject) => {
    ws.once('open', resolvePromise)
    ws.once('error', reject)
  })
  const send = (obj) => ws.send(JSON.stringify(obj))
  send({ type: 'setup', from: CALLER, sessionId: 'sim-measure', customParameters: { lang: 'ko' } })
  await waitTurn(msgs, 0)

  // 2. Conversation turns. The first 9 end on the callback-contract question;
  //    the next one ("아니요") declines it and the last two play the clips.
  for (const text of TURNS.slice(0, 12)) {
    const from = msgs.length
    send({ type: 'prompt', voicePrompt: text, last: true })
    await waitTurn(msgs, from)
  }

  // 3. Interrupt cycles: reply → interrupt → gap → next reply (first token
  //    after the interrupt is the sample for interruptToNextTokenMs).
  let interruptCycles = 0
  for (let i = 0; i < INTERRUPT_PROMPTS.length; i++) {
    const from = msgs.length
    send({ type: 'prompt', voicePrompt: INTERRUPT_PROMPTS[i], last: true })
    await waitTurn(msgs, from)
    await sleep(20)
    send({ type: 'interrupt' })
    await sleep(INTERRUPT_GAPS_MS[i])
    const nextFrom = msgs.length
    send({ type: 'prompt', voicePrompt: NEXT_PROMPTS[i], last: true })
    await waitTurn(msgs, nextFrom)
    interruptCycles += 1
  }
  ws.close()
  await sleep(100)

  const metrics = await (await fetch(`${base}/api/metrics`)).json()
  const evidence = {
    kind: 'server-side-metrics',
    source: metrics.source,
    note: 'Server-side prompt→first/last token and interrupt→next-token only. Twilio STT/TTS is outside the server. Local simulator — not end-to-end call latency.',
    definitions: {
      promptToFirstTokenMs: 'final prompt WS frame received → first text token sent (server-side)',
      promptToLastTokenMs: 'final prompt WS frame received → last:true sent',
      interruptToNextTokenMs: 'interrupt WS frame received → first token of the next reply',
      callConnectMs: 'POST /twiml received → WS setup received',
    },
    capturedAt: new Date().toISOString(),
    twimlStatus,
    turnsSent: TURNS.length,
    interruptCycles,
    metrics,
  }
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, JSON.stringify(evidence, null, 2) + '\n')
  console.log(`saved ${outPath}`)
  console.log(JSON.stringify(metrics, null, 2))
}

main().catch((err) => {
  console.error('sim-measure failed:', err?.message || err)
  process.exit(1)
})
