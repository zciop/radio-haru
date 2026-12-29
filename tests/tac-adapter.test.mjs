// Radio Haru v3 · Agent Connect adapter with a fake channel (A1–A4) — no TAC install needed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createStore, createClipStore } from '../server/store.mjs'
import { createDj } from '../server/dj.mjs'
import { createTacSession } from '../server/tac-session.mjs'
import { createSilenceTimer } from '../server/silence-timer.mjs'
import { startTacRuntime, loadTacModule, TAC_PACKAGE_HINT } from '../server/tac.mjs'
import { ledgerSpeech } from '../server/persona.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

function makeFakeTimers() {
  let now = 0
  let seq = 0
  const timers = new Map()
  return {
    schedule(fn, ms) {
      const id = ++seq
      timers.set(id, { fn, at: now + ms })
      return id
    },
    cancel(id) {
      timers.delete(id)
    },
    advance(ms) {
      now += ms
      for (const [id, t] of [...timers.entries()].sort((a, b) => a[1].at - b[1].at)) {
        if (t.at <= now) {
          timers.delete(id)
          t.fn()
        }
      }
    },
    pending() {
      return timers.size
    },
  }
}

function fakeChannel(id = 'c1') {
  return {
    conversationId: id,
    spoken: [],
    ended: false,
    async speak(text) {
      this.spoken.push(text)
    },
    end() {
      this.ended = true
    },
  }
}

function setup({ llm = null, config = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'haru-tac-'))
  const store = createStore(dir)
  const clips = createClipStore(join(root, 'public'))
  const dj = createDj({ store, clips, llm, publicBaseUrl: 'https://radio.example' })
  const timers = makeFakeTimers()
  return { dir, store, dj, timers, clips }
}

function makeSession({ channel, dj, store, timers, config = {} }) {
  return createTacSession({
    channel,
    dj,
    store,
    config: { silenceDelays: [3000, 3500, 3500, 3500], ...config },
    makeSilence: (opts) => createSilenceTimer({ ...opts, schedule: timers.schedule, cancel: timers.cancel }),
    logger: { error() {}, info() {} },
  })
}

test('A1 fake channel: setup → greeting; consent question → "네" saves (the deterministic gate runs before any model)', async () => {
  const { dir, store, dj, timers } = setup()
  const channel = fakeChannel()
  try {
    const s = makeSession({ channel, dj, store, timers })
    await s.onSetup({ callerId: '+15550095001', lang: 'ko' })
    assert.match(channel.spoken[0], /하루예요/)

    await s.onPrompt('화요일이 힘들었어요')
    assert.match(channel.spoken.at(-1), /기억해 둘까요/)
    assert.equal(store.listLedger('+15550095001').length, 0, 'nothing kept before 네')

    await s.onPrompt('네')
    assert.match(channel.spoken.at(-1), /기억해 둘게요/)
    assert.deepEqual(store.listLedger('+15550095001').map((x) => x.text), ['화요일이 힘들었다'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('A2 fake channel + fake LLM: a ledger read turn makes zero LLM calls', async () => {
  const { dir, store, dj, timers } = setup()
  let llmCalls = 0
  const fakeLlm = {
    configured: true,
    async *streamChat() {
      llmCalls += 1
      yield { type: 'text', token: 'LLM' }
      yield { type: 'done', text: 'LLM', toolCalls: [] }
    },
  }
  // second dj wired with the fake LLM
  const clips = createClipStore(join(root, 'public'))
  const dj2 = createDj({ store, clips, llm: fakeLlm, publicBaseUrl: 'https://radio.example' })
  const channel = fakeChannel()
  const caller = '+15550095002'
  try {
    store.addLedgerMemory(caller, { kind: 'observation', text: '화요일이 힘들었다', lang: 'ko' })
    store.addLedgerMemory(caller, { kind: 'promise', text: '금요일에 산책하기', lang: 'ko' })
    const s = makeSession({ channel, dj: dj2, store, timers })
    await s.onSetup({ callerId: caller, lang: 'ko' })
    await s.onPrompt('뭐 기억하고 있어?')
    assert.equal(channel.spoken.at(-1), ledgerSpeech(store.listLedger(caller), 'ko'))
    assert.equal(llmCalls, 0)
    await s.onPrompt('첫 번째 지워')
    assert.equal(channel.spoken.at(-1), '지웠어요. 이제 하나만 남았어요.')
    assert.equal(llmCalls, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('A3 onInterrupt → next normal turn carries the resume line once; onDtmf("1") during the ledger deletes that item', async () => {
  const { dir, store, dj, timers } = setup()
  const channel = fakeChannel()
  const caller = '+15550095003'
  try {
    store.addLedgerMemory(caller, { kind: 'observation', text: '화요일이 힘들었다', lang: 'ko' })
    store.addLedgerMemory(caller, { kind: 'promise', text: '금요일에 산책하기', lang: 'ko' })
    const s = makeSession({ channel, dj, store, timers })
    await s.onSetup({ callerId: caller, lang: 'ko' })
    await s.onPrompt('안녕하세요')
    assert.equal(channel.spoken.at(-1), '반가워요. 오늘 하루는 어땠어요?')

    s.onInterrupt({ utteranceUntilInterrupt: '반가워요.', durationUntilInterruptMs: 900 })
    assert.equal(s.pendingResume.text, '오늘 하루는 어땠어요?')

    await s.onPrompt('신나는 노래 듣고 싶어요')
    assert.ok(channel.spoken.at(-1).includes('아, 그리고 아까 하던 말 — 오늘 하루는 어땠어요?'), channel.spoken.at(-1))
    assert.equal(s.pendingResume, null)

    await s.onPrompt('조용한 노래 듣고 싶어요')
    assert.ok(!channel.spoken.at(-1).includes('아까 하던 말'), 'one-shot')

    await s.onPrompt('뭐 기억하고 있어?')
    assert.equal(channel.spoken.at(-1), ledgerSpeech(store.listLedger(caller), 'ko'))
    await s.onDtmf('1')
    assert.equal(channel.spoken.at(-1), '지웠어요. 이제 하나만 남았어요.')
    assert.deepEqual(store.listLedger(caller).map((x) => x.text), ['금요일에 산책하기'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('A4 silence: 3.0 s → stage 1 spoken, re-armed after a reply completes, stage 4 speaks the close then channel.end()', async () => {
  const { dir, store, dj, timers } = setup()
  const channel = fakeChannel()
  try {
    const s = makeSession({ channel, dj, store, timers })
    await s.onSetup({ callerId: '+15550095004', lang: 'ko' })
    assert.equal(channel.spoken.length, 1)
    assert.equal(timers.pending(), 1)

    // one second in, the caller speaks → the clock restarts from reply completion
    timers.advance(1000)
    await s.onPrompt('안녕하세요')
    assert.equal(channel.spoken.length, 2)
    timers.advance(2999)
    assert.equal(channel.spoken.length, 2, 'stage 1 not yet after a reply reset the timer')
    timers.advance(1)
    assert.equal(channel.spoken.length, 3)
    assert.match(channel.spoken.at(-1), /아직 거기 계세요/)

    // 3.5 s → stage 2, 3.5 s → stage 3, 3.5 s → stage 4 + end
    timers.advance(3500)
    assert.equal(channel.spoken.length, 4)
    assert.match(channel.spoken.at(-1), /놓쳤어요/)
    timers.advance(3500)
    assert.equal(channel.spoken.length, 5)
    assert.match(channel.spoken.at(-1), /전파가 영 안 좋네요/)
    timers.advance(3500)
    await new Promise((r) => setImmediate(r))
    assert.equal(channel.spoken.length, 6)
    assert.match(channel.spoken.at(-1), /오늘은 여기까지 들을게요/)
    assert.equal(channel.ended, true)
    assert.equal(s.closed, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('HARU_RUNTIME=tac without the package fails with a clear install hint (default relay unaffected)', async () => {
  await assert.rejects(() => loadTacModule(null), (err) => err.code === 'TAC_NOT_INSTALLED' && err.message.includes(TAC_PACKAGE_HINT) && err.message.includes('npm install twilio-agent-connect@^2.8.0'))
  // With an injected fake TAC module the runtime wires the verified 2.8.0 surface only.
  const calls = []
  class FakeTAC {
    static async create() {
      return new FakeTAC()
    }
    registerChannel(ch) {
      this.channel = ch
    }
    onMessageReady(fn) {
      this.msg = fn
    }
    onInterrupt(fn) {
      this.intr = fn
    }
    onConversationEnded(fn) {
      this.ended = fn
    }
  }
  class FakeVoiceChannel {
    constructor(tac, opts) {
      this.tac = tac
      this.opts = opts
      this.handlers = {}
    }
    onDtmf(fn) {
      this.handlers.dtmf = fn
    }
    onCallStatus(fn) {
      this.handlers.status = fn
    }
    onCallEnded(fn) {
      this.handlers.end = fn
    }
    async sendResponse(id, text) {
      calls.push({ id, text })
    }
  }
  class FakeTACServer {
    constructor(tac, opts) {
      this.opts = opts
    }
    async start() {
      this.started = true
    }
    async close() {}
  }
  const dir = mkdtempSync(join(tmpdir(), 'haru-tac-rt-'))
  try {
    const store = createStore(dir)
    const clips = createClipStore(join(root, 'public'))
    const dj = createDj({ store, clips, publicBaseUrl: 'https://radio.example' })
    const rt = await startTacRuntime({
      config: { host: '127.0.0.1', port: 0, voice: 'v', language: 'ko-KR', languageEn: 'en-US', ttsProvider: 'ElevenLabs', silenceDelays: [60000, 60000, 60000, 60000] },
      dj,
      store,
      tacModule: { TAC: FakeTAC, TACConfig: { fromEnv: () => ({}) }, VoiceChannel: FakeVoiceChannel, TACServer: FakeTACServer },
      logger: { error() {}, info() {} },
    })
    assert.equal(rt.server.started, true)
    assert.ok(rt.voiceChannel.opts.defaultTwimlOptions.dtmfDetection)
    assert.equal(rt.voiceChannel.opts.defaultTwimlOptions.interruptible, 'any')
    // A message becomes a spoken reply through sendResponse (return null → no double send)
    await rt.tac.msg({ conversationId: 'cv1', message: '안녕하세요', session: { conversationId: 'cv1', authorInfo: { address: '+15550095010' }, metadata: { lang: 'ko' } } })
    await new Promise((r) => setTimeout(r, 30))
    assert.ok(calls.length >= 1)
    assert.match(calls[0].text, /하루예요/)
    await rt.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
