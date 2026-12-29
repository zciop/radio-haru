#!/usr/bin/env node
// sim-measure — send 12 short turns over the local Conversation Relay WebSocket
// (HUD on) and save the server-side /api/metrics snapshot as evidence.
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
  for (const text of TURNS.slice(0, 9)) {
    const from = msgs.length
    send({ type: 'prompt', voicePrompt: text, last: true })
    await waitTurn(msgs, from)
  }
  ws.close()
  const metrics = await (await fetch(`${base}/api/metrics`)).json()
  const evidence = {
    kind: 'server-side-metrics',
    source: metrics.source,
    note: 'Server-side prompt→first/last token and interrupt→next-token only. Twilio STT/TTS is outside the server. Local simulator — not end-to-end call latency.',
    capturedAt: new Date().toISOString(),
    turnsSent: 9,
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
