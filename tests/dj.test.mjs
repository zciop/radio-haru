import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createStore, createClipStore } from '../server/store.mjs'
import { createDj, extractPromise, detectDueOn, detectMood } from '../server/dj.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'haru-dj-'))
  const store = createStore(dir)
  const clips = createClipStore(join(root, 'public'))
  const dj = createDj({ store, clips, publicBaseUrl: 'https://radio.example', now: () => new Date('2026-12-16T15:00:00Z') })
  return { dir, store, clips, dj }
}

async function collect(gen) {
  let text = ''
  const plays = []
  let meta = null
  for await (const ev of gen) {
    if (ev.type === 'text') text += ev.token
    if (ev.type === 'play') plays.push(ev)
    if (ev.type === 'meta') meta = ev
  }
  return { text, plays, meta }
}

test('helper parsers: extractPromise, detectDueOn, detectMood', () => {
  assert.equal(extractPromise('금요일에 산책할게요'), '금요일에 산책하기')
  assert.equal(extractPromise('오늘은 저녁에 따뜻한 거 먹을게요'), '오늘은 저녁에 따뜻한 거 먹기')
  assert.equal(extractPromise('주말에 청소해 볼게요'), '주말에 청소해 보기')

  // 2026-12-16 is a Wednesday
  const now = new Date(2026, 11, 16, 23, 0, 0)
  assert.equal(detectDueOn('금요일에 산책할게요', now), '2026-12-18')
  assert.equal(detectDueOn('내일 할게요', now), '2026-12-17')
  assert.equal(detectDueOn('약속할게요', now), null)

  assert.equal(detectMood('조용하고 잔잔한 거 틀어줘'), 'quiet')
  assert.equal(detectMood('비 오는 날 노래'), 'rainy')
  assert.equal(detectMood('신나는 노래 듣고 싶어'), 'upbeat')
  assert.equal(detectMood('따뜻한 위로가 되는 노래'), 'hopeful')
})

test('first call: introduces Haru; rough day is saved as observation after consent; call summary saved at end', async () => {
  const { dir, store, dj } = setup()
  try {
    const open = dj.openCall({ callerId: '+15550000001', lang: 'ko' })
    assert.match(open.text, /하루예요/)

    const r1 = await collect(dj.stream({ callerId: '+15550000001', text: '화요일이 힘들었어요', lang: 'ko' }))
    assert.match(r1.text, /힘드셨겠어요/)
    // Memory Permission: the observation is held — nothing is stored until the caller agrees.
    assert.match(r1.text, /기억해 둘까요/)
    assert.ok(!store.getMemory('+15550000001').observations.some((o) => o.includes('화요일')))
    const r1b = await collect(dj.stream({ callerId: '+15550000001', text: '네', lang: 'ko' }))
    assert.match(r1b.text, /기억해 둘게요/)
    assert.ok(store.getMemory('+15550000001').observations.some((o) => o.includes('화요일')))

    const r2 = await collect(dj.stream({ callerId: '+15550000001', text: '신나는 노래 듣고 싶어요', lang: 'ko' }))
    assert.equal(r2.plays.length, 1)
    assert.equal(r2.plays[0].source, 'https://radio.example/clips/upbeat-01.wav')
    assert.match(r2.text, /신청곡/)
    assert.ok(r2.meta.toolCalls.includes('play_song_clip'))

    dj.endCall('+15550000001')
    const mem = store.getMemory('+15550000001')
    assert.ok(mem.summaries.some((s) => s.includes('화요일이 힘들었어요')))
    const onair = store.getOnAir()
    assert.ok(onair.calls[0].endedAt)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('promise is asked with Memory Permission, saved after 네, and call #2 opens by asking about it', async () => {
  const { dir, store, dj } = setup()
  try {
    dj.openCall({ callerId: '+15550000002', lang: 'ko' })
    const ask = await collect(dj.stream({ callerId: '+15550000002', text: '금요일에 산책할게요', lang: 'ko' }))
    assert.match(ask.text, /금요일에 산책하기/)
    assert.match(ask.text, /기억해 둘까요/)
    assert.equal(store.getOpenPromise('+15550000002'), null)
    assert.deepEqual(store.getMemory('+15550000002').observations, [])

    const r = await collect(dj.stream({ callerId: '+15550000002', text: '네', lang: 'ko' }))
    assert.match(r.text, /기억하고 있을게요/)
    assert.ok(r.meta.toolCalls.includes('save_promise'))
    const saved = store.getOpenPromise('+15550000002')
    assert.equal(saved.text, '금요일에 산책하기')
    assert.equal(saved.due_on, '2026-12-18')
    assert.equal(saved.consent, 'granted')
    dj.endCall('+15550000002')

    // Second call, same caller
    const open2 = dj.openCall({ callerId: '+15550000002', lang: 'ko' })
    assert.match(open2.text, /금요일에 산책하기/)
    assert.match(open2.text, /갔다 오셨어요/)
    assert.ok(store.getOpenPromise('+15550000002').asked_at)
    dj.endCall('+15550000002')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('memory question recalls what the caller said last time', async () => {
  const { dir, store, dj } = setup()
  try {
    store.addObservation('+15550000003', '화요일이 힘들었다')
    dj.openCall({ callerId: '+15550000003', lang: 'ko' })
    const r = await collect(dj.stream({ callerId: '+15550000003', text: '나 지난번에 뭐라고 했지?', lang: 'ko' }))
    assert.match(r.text, /화요일이 힘들었다/)
    dj.endCall('+15550000003')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('English caller gets English greeting, the English permission question, and replies', async () => {
  const { dir, store, dj } = setup()
  try {
    const open = dj.openCall({ callerId: '+15550000004', lang: 'en' })
    assert.match(open.text, /this is Haru/i)
    const ask = await collect(dj.stream({ callerId: '+15550000004', text: 'I will take a walk on Friday', lang: 'en' }))
    assert.match(ask.text, /remember that/i)
    assert.equal(store.getOpenPromise('+15550000004'), null)
    const r = await collect(dj.stream({ callerId: '+15550000004', text: 'Yes', lang: 'en' }))
    assert.match(r.text, /keep that/i)
    assert.equal(store.getOpenPromise('+15550000004').text, 'take a walk on Friday')
    dj.endCall('+15550000004')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('dtmf answers and recovery copy are delegated to the persona', () => {
  const { dir, dj } = setup()
  try {
    dj.openCall({ callerId: '+15550000005', lang: 'ko' })
    assert.match(dj.dtmf({ callerId: '+15550000005', digit: '2', lang: 'ko' }).text, /2번이요/)
    assert.match(dj.recovery({ stage: 3, lang: 'ko' }), /전파가 영 안 좋네요/)
    assert.match(dj.confirmAck('en'), /Got it/)
    dj.endCall('+15550000005')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
