// Radio Haru v3 · R-1 Spoken Consent Ledger (L1–L8).
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createStore, createClipStore } from '../server/store.mjs'
import { createDj } from '../server/dj.mjs'
import { classifyLedger } from '../server/consent.mjs'
import { ledgerSpeech, ledgerNone, ledgerNoSuch, ledgerDeleted } from '../server/persona.mjs'
import { dtmfAnswer } from '../server/recovery.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const T0 = new Date('2026-12-29T12:00:00Z')

function setup(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'haru-ledger-'))
  const store = createStore(dir)
  const clips = createClipStore(join(root, 'public'))
  const clock = { t: T0.getTime() }
  const dj = createDj({ store, clips, publicBaseUrl: 'https://radio.example', now: () => new Date(clock.t), ...extra })
  return { dir, store, clips, dj, clock }
}

async function collect(gen) {
  let text = ''
  let meta = null
  for await (const ev of gen) {
    if (ev.type === 'text') text += ev.token
    if (ev.type === 'meta') meta = ev
  }
  return { text, meta }
}

async function grantObservation(dj, caller) {
  await collect(dj.stream({ callerId: caller, text: '화요일이 힘들었어요', lang: 'ko' }))
  return collect(dj.stream({ callerId: caller, text: '네', lang: 'ko' }))
}

async function grantPromise(dj, caller) {
  await collect(dj.stream({ callerId: caller, text: '금요일에 산책할게요', lang: 'ko' }))
  return collect(dj.stream({ callerId: caller, text: '네', lang: 'ko' }))
}

test('classifyLedger: read vs numbered delete (KO/EN); plain "다 잊어 줘" is not a numbered delete', () => {
  assert.deepEqual(classifyLedger('뭐 기억하고 있어?'), { intent: 'read' })
  assert.deepEqual(classifyLedger('기억 목록 말해 줘'), { intent: 'read' })
  assert.deepEqual(classifyLedger('what do you remember'), { intent: 'read' })
  assert.deepEqual(classifyLedger('read me your memory'), { intent: 'read' })
  assert.deepEqual(classifyLedger('첫 번째 지워.'), { intent: 'forget_index', index: 1 })
  assert.deepEqual(classifyLedger('첫째 거 잊어줘'), { intent: 'forget_index', index: 1 })
  assert.deepEqual(classifyLedger('2번 삭제'), { intent: 'forget_index', index: 2 })
  assert.deepEqual(classifyLedger('네 번째 지워'), { intent: 'forget_index', index: 4 })
  assert.deepEqual(classifyLedger('delete the first one'), { intent: 'forget_index', index: 1 })
  assert.deepEqual(classifyLedger('forget number two'), { intent: 'forget_index', index: 2 })
  assert.equal(classifyLedger('다 잊어 줘'), null)
  assert.equal(classifyLedger('신나는 노래 듣고 싶어요'), null)
})

test('L1 empty ledger: "뭐 기억하고 있어?" → ledgerNone, read_memory_ledger, count 0', async () => {
  const { dir, dj } = setup()
  const caller = '+15550070001'
  try {
    dj.openCall({ callerId: caller, lang: 'ko' })
    const r = await collect(dj.stream({ callerId: caller, text: '뭐 기억하고 있어?', lang: 'ko' }))
    assert.equal(r.text, ledgerNone('ko'))
    assert.equal(r.text, '지금은 기억하고 있는 게 없어요.')
    assert.deepEqual(r.meta.toolCalls, ['read_memory_ledger'])
    assert.equal(r.meta.ledger.count, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('L2 granted observation + promise are read back oldest→new in exact spoken form', async () => {
  const { dir, store, dj } = setup()
  const caller = '+15550070002'
  try {
    dj.openCall({ callerId: caller, lang: 'ko' })
    const o = await grantObservation(dj, caller)
    assert.equal(o.meta.consent.status, 'granted')
    const p = await grantPromise(dj, caller)
    assert.equal(p.meta.savedPromise.text, '금요일에 산책하기')
    const ledger = store.listLedger(caller)
    assert.deepEqual(ledger.map((x) => x.text), ['화요일이 힘들었다', '금요일에 산책하기'])
    assert.deepEqual(ledger.map((x) => x.kind), ['observation', 'promise'])

    const read = await collect(dj.stream({ callerId: caller, text: '뭐 기억하고 있어?', lang: 'ko' }))
    assert.equal(
      read.text,
      "네가 '네'라고 해 준 것만 들려줄게요. 지금 두 개예요. 첫째, 화요일이 힘들었다. 둘째, 금요일에 산책하기. 이게 전부예요. 지우고 싶으면 번호로 말해요.",
    )
    assert.equal(read.text, ledgerSpeech(ledger, 'ko'))
    assert.equal(read.meta.toolCalls.includes('read_memory_ledger'), true)
    assert.equal(read.meta.ledger.count, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('L3 "첫 번째 지워." deletes item 1: ledger 1 left, promise/observation/summary/call log scrubbed', async () => {
  const { dir, store, dj } = setup()
  const caller = '+15550070003'
  try {
    dj.openCall({ callerId: caller, lang: 'ko' })
    await grantObservation(dj, caller)
    await grantPromise(dj, caller)
    // Summaries and a call-log line quoting the observation (as endCall writes them).
    store.addSummary(caller, '통화: 화요일이 힘들었어요')
    store.addSummary(caller, '통화: 금요일에 산책할게요 · 약속: 금요일에 산책하기')
    const callRow = store.startCall(caller)
    store.endLatestCall(caller, '통화: 화요일이 힘들었어요')
    assert.ok(callRow)

    const del = await collect(dj.stream({ callerId: caller, text: '첫 번째 지워.', lang: 'ko' }))
    assert.equal(del.text, '지웠어요. 이제 하나만 남았어요.')
    assert.equal(del.text, ledgerDeleted(1, 1, 'ko'))
    assert.deepEqual(del.meta.toolCalls, ['forget_memory'])
    assert.equal(del.meta.forgotten.scope, 'index')
    assert.equal(del.meta.ledger.count, 1)

    const ledger = store.listLedger(caller)
    assert.deepEqual(ledger.map((x) => x.text), ['금요일에 산책하기'])
    const mem = store.getMemory(caller)
    assert.ok(!mem.observations.includes('화요일이 힘들었다'))
    assert.ok(!mem.summaries.some((s) => s.includes('화요일')))
    assert.ok(mem.summaries.some((s) => s.includes('금요일')))
    const onair = store.getOnAir()
    assert.ok(!onair.calls.some((c) => (c.summary || '').includes('화요일')))
    // The promise survived: it is still the open promise.
    assert.equal(store.getOpenPromise(caller).text, '금요일에 산책하기')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('L4 "네 번째 지워" with 2 items → ledgerNoSuch, ledger untouched', async () => {
  const { dir, store, dj } = setup()
  const caller = '+15550070004'
  try {
    dj.openCall({ callerId: caller, lang: 'ko' })
    await grantObservation(dj, caller)
    await grantPromise(dj, caller)
    const r = await collect(dj.stream({ callerId: caller, text: '네 번째 지워', lang: 'ko' }))
    assert.equal(r.text, '지금은 2개뿐이에요. 1번부터 2번까지 중에서 말해 주세요.')
    assert.equal(r.text, ledgerNoSuch(4, 2, 'ko'))
    assert.equal(store.listLedger(caller).length, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('L5 only "네" enters the ledger: session_only · denied · unanswered leave it empty', async () => {
  const { dir, store, dj } = setup()
  try {
    // session_only
    const a = '+15550070005'
    dj.openCall({ callerId: a, lang: 'ko' })
    await collect(dj.stream({ callerId: a, text: '화요일이 힘들었어요', lang: 'ko' }))
    const only = await collect(dj.stream({ callerId: a, text: '오늘만', lang: 'ko' }))
    assert.equal(only.meta.consent.status, 'session_only')
    assert.equal(store.listLedger(a).length, 0)
    // denied
    const b = '+15550070006'
    dj.openCall({ callerId: b, lang: 'ko' })
    await collect(dj.stream({ callerId: b, text: '금요일에 산책할게요', lang: 'ko' }))
    const no = await collect(dj.stream({ callerId: b, text: '아니요', lang: 'ko' }))
    assert.equal(no.meta.consent.status, 'denied')
    assert.equal(store.listLedger(b).length, 0)
    // unanswered (a different sentence lapses the candidate)
    const c = '+15550070007'
    dj.openCall({ callerId: c, lang: 'ko' })
    await collect(dj.stream({ callerId: c, text: '화요일이 힘들었어요', lang: 'ko' }))
    await collect(dj.stream({ callerId: c, text: '신나는 노래 듣고 싶어요', lang: 'ko' }))
    assert.equal(store.listLedger(c).length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('L6 "다 잊어 줘" wipes ledger, promises, observations and summaries', async () => {
  const { dir, store, dj } = setup()
  const caller = '+15550070008'
  try {
    dj.openCall({ callerId: caller, lang: 'ko' })
    await grantObservation(dj, caller)
    await grantPromise(dj, caller)
    const wipe = await collect(dj.stream({ callerId: caller, text: '다 잊어 줘', lang: 'ko' }))
    assert.equal(wipe.meta.consent.status, 'forgotten')
    assert.equal(store.listLedger(caller).length, 0)
    assert.equal(store.listPromises({ callerId: caller }).length, 0)
    const mem = store.getMemory(caller)
    assert.equal(mem.observations.length, 0)
    assert.equal(mem.summaries.length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('L7 DTMF 1–5 right after the ledger is read deletes that item; after 15 s the key is a normal DTMF answer', async () => {
  const { dir, store, dj, clock } = setup()
  const caller = '+15550070009'
  try {
    dj.openCall({ callerId: caller, lang: 'ko' })
    await grantObservation(dj, caller)
    await grantPromise(dj, caller)
    const read = await collect(dj.stream({ callerId: caller, text: '뭐 기억하고 있어?', lang: 'ko' }))
    assert.equal(read.meta.ledger.count, 2)

    const press = dj.dtmf({ callerId: caller, digit: '1', lang: 'ko' })
    assert.equal(press.text, '지웠어요. 이제 하나만 남았어요.')
    assert.equal(press.ledger.count, 1)
    assert.deepEqual(store.listLedger(caller).map((x) => x.text), ['금요일에 산책하기'])

    // Window expired → the same digit is just the regular keypad answer.
    clock.t += 20_000
    const later = dj.dtmf({ callerId: caller, digit: '1', lang: 'ko' })
    assert.equal(later.text, dtmfAnswer('1', 'ko'))
    assert.deepEqual(store.listLedger(caller).map((x) => x.text), ['금요일에 산책하기'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('L8 LLM mode: ledger read, numbered delete and consent answer never touch the model (deterministic gate) + EN copy', async () => {
  const { dir, store, dj } = setup()
  const caller = '+15550070010'
  try {
    store.addLedgerMemory(caller, { kind: 'observation', text: '화요일이 힘들었다', lang: 'ko' })
    store.addLedgerMemory(caller, { kind: 'promise', text: '금요일에 산책하기', lang: 'ko' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  const dir2 = mkdtempSync(join(tmpdir(), 'haru-ledger-llm-'))
  const store2 = createStore(dir2)
  const clips = createClipStore(join(root, 'public'))
  let llmCalls = 0
  const fakeLlm = {
    configured: true,
    async *streamChat() {
      llmCalls += 1
      yield { type: 'text', token: 'LLM' }
      yield { type: 'done', text: 'LLM', toolCalls: [] }
    },
  }
  const dj2 = createDj({ store: store2, clips, llm: fakeLlm, publicBaseUrl: 'https://radio.example', now: () => new Date(T0.getTime()) })
  const c = '+15550070011'
  try {
    store2.addLedgerMemory(c, { kind: 'observation', text: '화요일이 힘들었다', lang: 'ko' })
    store2.addLedgerMemory(c, { kind: 'promise', text: '금요일에 산책하기', lang: 'ko' })
    dj2.openCall({ callerId: c, lang: 'ko' })

    const read = await collect(dj2.stream({ callerId: c, text: '뭐 기억하고 있어?', lang: 'ko' }))
    assert.match(read.text, /첫째, 화요일이 힘들었다\. 둘째, 금요일에 산책하기\./)
    assert.equal(llmCalls, 0)

    const del = await collect(dj2.stream({ callerId: c, text: '첫 번째 지워', lang: 'ko' }))
    assert.equal(del.text, '지웠어요. 이제 하나만 남았어요.')
    assert.equal(llmCalls, 0)

    // Consent answer turn: pending candidate answered deterministically.
    const state = dj2.getCallState(c)
    state.pendingConsent = { kind: 'observation', text: '목요일이 힘들었다', sourceText: null, askedAt: new Date().toISOString() }
    const yes = await collect(dj2.stream({ callerId: c, text: '네', lang: 'ko' }))
    assert.equal(yes.meta.consent.status, 'granted')
    assert.equal(llmCalls, 0)

    // English ledger copy
    const en = await collect(dj2.stream({ callerId: c, text: 'what do you remember', lang: 'en' }))
    assert.match(en.text, /^Only what you said yes to\. Two things\./)
    assert.match(en.text, /First: 금요일에 산책하기\. Second: 목요일이 힘들었다\./)
    assert.match(en.text, /That's all\. To erase one, say its number\.$/)
    assert.equal(llmCalls, 0)
  } finally {
    rmSync(dir2, { recursive: true, force: true })
  }
})
