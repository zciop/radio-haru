// Call time safety cap (300 s hard / 240 s soft wrap-up) and the 4-stage
// recovery ladder (1 → 2 → 3 → 4: three recovery steps + warm close), driven
// by a fake clock so the exact timings are tested.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { startServer } from '../server/app.mjs'
import { loadConfig } from '../server/config.mjs'
import { createStore, createClipStore } from '../server/store.mjs'
import { createDj } from '../server/dj.mjs'
import { createSilenceTimer } from '../server/silence-timer.mjs'
import { createRelaySession } from '../server/relay-session.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const CALLER = '+15550030001'

function fakeClock() {
  let now = 0
  let seq = 1
  const tasks = new Map()
  return {
    now: () => now,
    schedule(fn, ms) {
      const id = seq++
      tasks.set(id, { fn, at: now + ms, ms })
      return id
    },
    cancel(id) {
      tasks.delete(id)
    },
    advance(ms) {
      const target = now + ms
      while (true) {
        const due = [...tasks.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)
        if (due.length === 0) break
        const [id, t] = due[0]
        tasks.delete(id)
        now = t.at
        t.fn()
      }
      now = target
    },
    pending() {
      return [...tasks.values()].sort((a, b) => a.at - b.at).map((t) => t.ms)
    },
  }
}

function textTurns(frames) {
  const out = []
  let cur = ''
  for (const f of frames) {
    if (f.type !== 'text') continue
    cur += f.token || ''
    if (f.last) {
      if (cur) out.push(cur)
      cur = ''
    }
  }
  return out
}

function harness(env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'haru-cap-'))
  const store = createStore(dir)
  const clips = createClipStore(join(root, 'public'))
  const dj = createDj({ store, clips, publicBaseUrl: 'https://radio.example', now: () => new Date(2026, 11, 16, 23, 0, 0) })
  const clock = fakeClock()
  const config = loadConfig(env)
  const frames = []
  const session = createRelaySession({
    send: (obj) => frames.push(obj),
    dj: { ...dj },
    config,
    sessionInfo: { callerId: CALLER, lang: 'ko', sessionId: 'cap-test', hud: true },
    makeSilence: (opts) => createSilenceTimer({ ...opts, schedule: clock.schedule, cancel: clock.cancel }),
    now: clock.now,
    schedule: clock.schedule,
    cancel: clock.cancel,
    logger: { error: () => {} },
  })
  const flush = () => session.enqueue({ type: '_flush' })
  const cleanup = () => rmSync(dir, { recursive: true, force: true })
  return { dir, store, dj, clock, config, frames, session, flush, cleanup }
}

test('default config: soft wrap-up at 240 s and hard warm close + end at 300 s', async () => {
  const defaults = loadConfig({})
  assert.equal(defaults.maxCallSeconds, 300)
  assert.equal(defaults.softWrapSeconds, 240)

  const h = harness({ SILENCE_DELAYS_MS: '999000,999000,999000,999000' })
  try {
    const setup = h.session.enqueue({ type: 'setup', from: CALLER, sessionId: 'cap', customParameters: { lang: 'ko' } })
    await setup
    assert.match(textTurns(h.frames)[0], /하루예요/)
    // soft (240 s) and hard (300 s) timers are armed alongside the silence clock
    assert.deepEqual(h.clock.pending().slice(0, 2), [240000, 300000])

    h.clock.advance(239_999)
    await h.flush()
    assert.equal(textTurns(h.frames).length, 1)
    assert.ok(!h.frames.some((f) => f.type === 'hud' && f.event === 'call_soft_wrap'))

    h.clock.advance(1)
    await h.flush()
    assert.match(textTurns(h.frames).at(-1), /오늘은 이 정도면 충분할 것 같아요\. 다음에 또 들려주세요\./)
    const softHud = h.frames.find((f) => f.type === 'hud' && f.event === 'call_soft_wrap')
    assert.ok(softHud, 'a call_soft_wrap HUD event is emitted')
    assert.equal(softHud.snapshot.callTime.softWarned, true)
    assert.equal(softHud.snapshot.callTime.hardCapSec, 300)
    assert.equal(h.session.mic, 'listening')
    assert.ok(!h.frames.some((f) => f.type === 'end'), 'the soft line does not hang up')

    h.clock.advance(59_999)
    await h.flush()
    assert.ok(!h.frames.some((f) => f.type === 'end'))

    h.clock.advance(1)
    await h.flush()
    assert.match(textTurns(h.frames).at(-1), /오늘은 여기까지 들을게요\. 늦은 밤, 잘 쉬세요\. 하루는 내일 밤에 또 여기 있을게요\./)
    assert.equal(h.frames.filter((f) => f.type === 'end').length, 1)
    const capHud = h.frames.filter((f) => f.type === 'hud').at(-1)
    assert.equal(capHud.event, 'call_cap')
    assert.equal(capHud.snapshot.mic, 'ended')
    assert.equal(capHud.snapshot.stage, 4)
    assert.equal(capHud.snapshot.recoveryLog.at(-1).reason, 'call_cap')
    assert.equal(h.session.mic, 'ended')
    // The call was closed through endCall (call log ended, no pending timers left)
    assert.equal(h.store.getOnAir().calls[0].endedAt !== null, true)
    assert.deepEqual(h.clock.pending(), [])
    // No further turns are sent after the cap ended the call
    const countAtEnd = h.frames.length
    h.clock.advance(600000)
    await h.flush()
    assert.equal(h.frames.length, countAtEnd)
  } finally {
    h.cleanup()
  }
})

test('hard cap resolves a pending Memory Permission question without storing it', async () => {
  const h = harness({ SILENCE_DELAYS_MS: '999000,999000,999000,999000', MAX_CALL_SECONDS: '10', SOFT_WRAP_SECONDS: '4' })
  try {
    await h.session.enqueue({ type: 'setup', from: CALLER, sessionId: 'cap2', customParameters: { lang: 'ko' } })
    await h.session.enqueue({ type: 'prompt', voicePrompt: '금요일에 산책할게요', last: true })
    assert.match(textTurns(h.frames).at(-1), /기억해 둘까요/)
    assert.ok(h.dj.getPendingConsent(CALLER))

    h.clock.advance(4000)
    await h.flush()
    assert.match(textTurns(h.frames).at(-1), /충분할 것 같아요/)

    h.clock.advance(6000)
    await h.flush()
    assert.match(textTurns(h.frames).at(-1), /오늘은 여기까지 들을게요/)
    assert.ok(h.frames.some((f) => f.type === 'end'))
    // No answer = not stored (privacy-safe default); the declined sentence stays out of the summary.
    assert.equal(h.store.getOpenPromise(CALLER), null)
    assert.deepEqual(h.store.getMemory(CALLER).observations, [])
    assert.equal(h.store.listConsents(CALLER).at(-1).status, 'unanswered')
    assert.ok(!JSON.stringify(h.store.getMemory(CALLER).summaries).includes('산책'))
  } finally {
    h.cleanup()
  }
})

test('cap configuration: MAX_CALL_SECONDS=0 disables it; a custom cap is honoured in seconds', async () => {
  const off = harness({ SILENCE_DELAYS_MS: '999000,999000,999000,999000', MAX_CALL_SECONDS: '0' })
  try {
    assert.equal(off.config.maxCallSeconds, 0)
    await off.session.enqueue({ type: 'setup', from: CALLER, sessionId: 'nocap', customParameters: { lang: 'ko' } })
    assert.deepEqual(off.clock.pending(), [999000]) // only the silence clock
    off.clock.advance(900_000)
    await off.flush()
    assert.ok(!off.frames.some((f) => f.type === 'end'))
    assert.ok(!off.frames.some((f) => f.type === 'hud' && /call_soft_wrap|call_cap/.test(f.event)))
  } finally {
    off.cleanup()
  }

  const custom = harness({ SILENCE_DELAYS_MS: '999000,999000,999000,999000', MAX_CALL_SECONDS: '1.5', SOFT_WRAP_SECONDS: '0.5' })
  try {
    assert.equal(custom.config.maxCallSeconds, 1.5)
    assert.equal(custom.config.softWrapSeconds, 0.5)
    await custom.session.enqueue({ type: 'setup', from: CALLER, sessionId: 'custom', customParameters: { lang: 'ko' } })
    assert.deepEqual(custom.clock.pending().slice(0, 2), [500, 1500])
    custom.clock.advance(500)
    await custom.flush()
    assert.match(textTurns(custom.frames).at(-1), /충분할 것 같아요/)
    custom.clock.advance(1000)
    await custom.flush()
    assert.ok(custom.frames.some((f) => f.type === 'end'))
  } finally {
    custom.cleanup()
  }
})

test('4-stage ladder: silence walks 1 → 2 → 3 → 4 (three recovery steps + warm close) then ends', async () => {
  const h = harness({ MAX_CALL_SECONDS: '0' })
  try {
    await h.session.enqueue({ type: 'setup', from: CALLER, sessionId: 'ladder', customParameters: { lang: 'ko' } })
    assert.match(textTurns(h.frames)[0], /하루예요/)
    assert.deepEqual(h.clock.pending(), [3000])

    h.clock.advance(3000)
    await h.flush()
    assert.match(textTurns(h.frames).at(-1), /아직 거기 계세요/)
    assert.equal(h.session.stage, 1)
    assert.deepEqual(h.clock.pending(), [3500])

    h.clock.advance(3500)
    await h.flush()
    assert.match(textTurns(h.frames).at(-1), /제가 놓쳤어요\. 미안해요\./)
    assert.equal(h.session.stage, 2)

    h.clock.advance(3500)
    await h.flush()
    assert.match(textTurns(h.frames).at(-1), /전파가 영 안 좋네요/)
    assert.equal(h.session.stage, 3)

    h.clock.advance(3500)
    await h.flush()
    assert.match(textTurns(h.frames).at(-1), /오늘은 여기까지 들을게요\. 늦은 밤, 잘 쉬세요\. 하루는 내일 밤에 또 여기 있을게요\./)
    assert.equal(h.session.stage, 4)
    assert.equal(h.frames.filter((f) => f.type === 'end').length, 1)
    const ended = h.frames.filter((f) => f.type === 'hud').at(-1)
    assert.equal(ended.event, 'call_ended')
    assert.deepEqual(ended.snapshot.recoveryLog.map((r) => r.stage), [1, 2, 3, 4])
    assert.ok(ended.snapshot.recoveryLog.every((r) => r.reason === 'silence'))
    // 4 stages = three recovery lines before the warm close
    assert.equal(textTurns(h.frames).length, 5) // greeting + stages 1, 2, 3, 4
  } finally {
    h.cleanup()
  }
})

test('4-stage ladder: misrecognition jumps 1 → 2 → 3 → 4 immediately and keeps timing', async () => {
  const h = harness({ MAX_CALL_SECONDS: '0' })
  try {
    await h.session.enqueue({ type: 'setup', from: CALLER, sessionId: 'ladder2', customParameters: { lang: 'ko' } })
    await h.session.enqueue({ type: 'prompt', voicePrompt: '음...', last: true })
    assert.equal(h.session.stage, 1)
    assert.match(textTurns(h.frames).at(-1), /아직 거기 계세요/)

    await h.session.enqueue({ type: 'prompt', voicePrompt: '음...', last: true })
    assert.equal(h.session.stage, 2)
    assert.match(textTurns(h.frames).at(-1), /놓쳤어요/)

    await h.session.enqueue({ type: 'prompt', voicePrompt: '음...', last: true })
    assert.equal(h.session.stage, 3)
    assert.match(textTurns(h.frames).at(-1), /전파가 영 안 좋네요/)

    h.clock.advance(3500)
    await h.flush()
    assert.equal(h.session.stage, 4)
    assert.match(textTurns(h.frames).at(-1), /오늘은 여기까지 들을게요/)
    assert.equal(h.frames.filter((f) => f.type === 'end').length, 1)
    const reasons = h.frames.filter((f) => f.type === 'hud' && f.event === 'call_ended').at(-1).snapshot.recoveryLog.map((r) => r.reason)
    assert.deepEqual(reasons, ['misrecognition', 'misrecognition', 'misrecognition', 'silence'])
  } finally {
    h.cleanup()
  }
})

test('WebSocket end-to-end: a short call cap sends the soft line, then the warm close + end', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'haru-cap-srv-'))
  const haru = await startServer({
    env: {
      PORT: '0',
      HOST: '127.0.0.1',
      DATA_DIR: dataDir,
      SILENCE_DELAYS_MS: '60000,60000,60000,60000',
      LLM_MODE: 'local',
      MAX_CALL_SECONDS: '0.45',
      SOFT_WRAP_SECONDS: '0.15',
    },
  })
  try {
    const health = await (await fetch(`${haru.url}/health`)).json()
    assert.deepEqual(health.callCap, { maxCallSeconds: 0.45, softWrapSeconds: 0.15 })

    const msgs = []
    const ws = new WebSocket(`${haru.url.replace('http', 'ws')}/ws?caller=${encodeURIComponent(CALLER)}&lang=ko&hud=1`)
    ws.on('message', (d) => msgs.push(JSON.parse(d.toString())))
    await new Promise((resolve, reject) => {
      ws.on('open', resolve)
      ws.on('error', reject)
    })
    ws.send(JSON.stringify({ type: 'setup', from: CALLER, sessionId: 'cap-ws', customParameters: { lang: 'ko' } }))

    const deadline = Date.now() + 3000
    while (Date.now() < deadline) {
      const full = msgs.filter((m) => m.type === 'text').map((m) => m.token || '').join('')
      if (/충분할 것 같아요/.test(full) && /오늘은 여기까지 들을게요/.test(full) && msgs.some((m) => m.type === 'end')) break
      await new Promise((r) => setTimeout(r, 20))
    }
    const full = msgs.filter((m) => m.type === 'text').map((m) => m.token || '').join('')
    assert.match(full, /하루예요/)
    assert.match(full, /오늘은 이 정도면 충분할 것 같아요\. 다음에 또 들려주세요\./)
    assert.match(full, /오늘은 여기까지 들을게요\. 늦은 밤, 잘 쉬세요\./)
    assert.ok(msgs.some((m) => m.type === 'hud' && m.event === 'call_soft_wrap'))
    assert.ok(msgs.some((m) => m.type === 'hud' && m.event === 'call_cap'))
    assert.ok(msgs.some((m) => m.type === 'end'))
    ws.close()
  } finally {
    await haru.close()
    rmSync(dataDir, { recursive: true, force: true })
  }
})
