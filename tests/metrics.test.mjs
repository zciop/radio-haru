// Radio Haru v3 · measured relay craft (M1–M3).
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { startServer } from '../server/app.mjs'
import { summarize, createMetrics } from '../server/metrics.mjs'

const CALLER = '+15550091000'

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
  async function waitTurn(from = 0, timeout = 2000) {
    const start = Date.now()
    while (Date.now() - start < timeout) {
      const slice = msgs.slice(from)
      const endIdx = slice.findIndex((m) => m.type === 'text' && m.last === true)
      if (endIdx >= 0) {
        const text = slice
          .slice(0, endIdx)
          .filter((m) => m.type === 'text')
          .map((m) => m.token)
          .join('')
        return { text, nextIndex: from + endIdx + 1 }
      }
      await new Promise((r) => setTimeout(r, 10))
    }
    throw new Error('waitTurn timeout; msgs=' + JSON.stringify(msgs.map((m) => m.type + ':' + (m.token || ''))))
  }
  return { ws, msgs, ready, send, waitTurn, close: () => ws.close() }
}

async function withServer(envOverrides, fn) {
  const dataDir = mkdtempSync(join(tmpdir(), 'haru-metrics-'))
  const haru = await startServer({
    env: {
      PORT: '0',
      HOST: '127.0.0.1',
      DATA_DIR: dataDir,
      SILENCE_DELAYS_MS: '60000,60000,60000,60000',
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

test('M1 summarize: nearest-rank p50 / p95 / min / max', () => {
  assert.deepEqual(summarize([5, 1, 3, 2, 4]), { n: 5, p50: 3, p95: 5, min: 1, max: 5 })
  assert.deepEqual(summarize([]), { n: 0, p50: null, p95: null, min: null, max: null })
  assert.deepEqual(summarize([10, 20]), { n: 2, p50: 10, p95: 20, min: 10, max: 20 })
  const m = createMetrics({ nowMs: () => 1000 })
  m.beginTurn()
  m.firstToken()
  assert.equal(m.endTurn().firstTokenMs, 0)
  assert.equal(m.snapshot().turns, 1)
})

test('M2 relay-session WS simulator: 3 turns → GET /api/metrics turns:3, promptToFirstTokenMs.n:3, source local-simulator', async () => {
  await withServer({}, async (haru) => {
    const c = openClient(`${haru.url.replace('http', 'ws')}/ws?caller=${encodeURIComponent(CALLER)}`)
    await c.ready
    c.send({ type: 'setup', from: CALLER, sessionId: 'm2', customParameters: { lang: 'ko' } })
    const greet = await c.waitTurn(0)
    assert.match(greet.text, /하루예요/)

    let from = c.msgs.length
    c.send({ type: 'prompt', voicePrompt: '안녕하세요', last: true })
    let t = await c.waitTurn(from)
    from = t.nextIndex
    c.send({ type: 'prompt', voicePrompt: '신나는 노래 듣고 싶어요', last: true })
    t = await c.waitTurn(from)
    from = t.nextIndex
    c.send({ type: 'prompt', voicePrompt: '조용한 노래 듣고 싶어요', last: true })
    await c.waitTurn(from)
    c.close()

    const res = await fetch(`${haru.url}/api/metrics`)
    assert.equal(res.status, 200)
    const m = await res.json()
    assert.equal(m.ok, true)
    assert.equal(m.source, 'local-simulator')
    assert.equal(m.turns, 3)
    assert.equal(m.promptToFirstTokenMs.n, 3)
    assert.equal(m.promptToLastTokenMs.n, 3)
    assert.equal(typeof m.promptToFirstTokenMs.p50, 'number')
    assert.equal(typeof m.promptToFirstTokenMs.p95, 'number')
    assert.equal(typeof m.callConnectMs.n, 'number')
    assert.equal(typeof m.interruptToNextTokenMs.n, 'number')
    assert.ok(m.recoveries['1'] >= 0)
  })
})

test('M3 interrupt frame → interrupts:1, and the next reply records interruptToNextTokenMs n:1', async () => {
  await withServer({}, async (haru) => {
    const c = openClient(`${haru.url.replace('http', 'ws')}/ws?caller=${encodeURIComponent(CALLER)}`)
    await c.ready
    c.send({ type: 'setup', from: CALLER, sessionId: 'm3', customParameters: { lang: 'ko' } })
    const greet = await c.waitTurn(0)

    let from = c.msgs.length
    c.send({ type: 'prompt', voicePrompt: '안녕하세요', last: true })
    let t = await c.waitTurn(from)
    assert.match(t.text, /반가워요/)

    await new Promise((r) => setTimeout(r, 20))
    c.send({ type: 'interrupt' })
    await new Promise((r) => setTimeout(r, 30))

    from = c.msgs.length
    c.send({ type: 'prompt', voicePrompt: '조용한 노래 듣고 싶어요', last: true })
    await c.waitTurn(from)
    c.close()
    await new Promise((r) => setTimeout(r, 30))

    const m = await (await fetch(`${haru.url}/api/metrics`)).json()
    assert.equal(m.interrupts, 1)
    assert.equal(m.interruptToNextTokenMs.n, 1)
    assert.ok(m.interruptToNextTokenMs.p50 >= 0)
    assert.equal(m.turns, 2)
  })
})
