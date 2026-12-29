// Radio Haru v3 · Thread-hold — after an interruption, answer then finish the thought (T1–T5).
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createStore, createClipStore } from '../server/store.mjs'
import { createDj } from '../server/dj.mjs'
import { createRelaySession } from '../server/relay-session.mjs'
import { computeResume, resumeLine } from '../server/thread-hold.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const CALLER = '+15550090001'

test('T1 computeResume: the tail after what the caller heard (utteranceUntilInterrupt prefix)', () => {
  const full = '오늘 밤은 조금 느리게 흘러가도 괜찮아요. 하루는 여기 있을게요.'
  assert.deepEqual(computeResume(full, '오늘 밤은 조금 느리게 흘러가도 괜찮아요.'), { text: '하루는 여기 있을게요.' })
  assert.deepEqual(computeResume(full, '오늘 밤은 조금 느리게'), { text: '흘러가도 괜찮아요. 하루는 여기 있을게요.' })
})

test('T2 no utteranceUntilInterrupt → last sentence of a 2-sentence reply; 1 sentence / short tail → null', () => {
  assert.deepEqual(computeResume('반가워요. 오늘 하루는 어땠어요?', ''), { text: '오늘 하루는 어땠어요?' })
  assert.equal(computeResume('오늘 밤도 하루는 여기 있을게요.', ''), null)
  assert.equal(computeResume('반가워요. 네.', ''), null)
  assert.equal(computeResume('', ''), null)
  assert.equal(computeResume('반가워요. 짧아.', ''), null)
})

test('T3 a tail longer than 70 characters is cut at a word boundary with …', () => {
  const long =
    '오늘 밤은 조금 느리게 흘러가도 괜찮아요 그리고 내일은 더 나은 하루가 될 거예요 정말로 그래요 천천히 가도 돼요 조금만 더 힘내면 금방 괜찮아질 거예요'
  const r = computeResume(`반가워요. ${long}`, '')
  assert.ok(r && r.text)
  assert.ok(r.text.length <= 71, `length ${r.text.length}`)
  assert.ok(r.text.endsWith('…'))
  assert.ok(r.text.startsWith('오늘 밤은'))
  // word boundary: the cut happens on a space (the character before … is not glued to a new word)
  assert.ok(r.text.length > 20)
})

function makeSession(dj) {
  const msgs = []
  const session = createRelaySession({
    send: (o) => msgs.push(o),
    dj,
    config: { silenceDelays: [60000, 60000, 60000, 60000], maxCallSeconds: 0 },
    sessionInfo: { callerId: CALLER, sessionId: 's-th', hud: false },
    makeSilence: () => ({ start() {}, reset() {}, failedTurn() {}, stage: () => 0, isActive: () => false, clearAll() {} }),
    logger: { error() {}, info() {} },
  })
  return { msgs, session }
}

async function turn(msgs, session, msg) {
  const from = msgs.length
  await session.enqueue(msg)
  const slice = msgs.slice(from)
  const endIdx = slice.findIndex((m) => m.type === 'text' && m.last === true)
  const text = slice
    .slice(0, endIdx >= 0 ? endIdx : slice.length)
    .filter((m) => m.type === 'text')
    .map((m) => m.token)
    .join('')
  return text
}

test('T4 session: interrupt → next normal reply ends with "아, 그리고 아까 하던 말 — …" once, then stops', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'haru-th-'))
  try {
    const store = createStore(dir)
    const clips = createClipStore(join(root, 'public'))
    const dj = createDj({ store, clips, publicBaseUrl: 'https://radio.example' })
    const { msgs, session } = makeSession(dj)
    try {
      const greet = await turn(msgs, session, { type: 'setup', from: CALLER, sessionId: 's-th', customParameters: { lang: 'ko' } })
      assert.match(greet, /하루예요/)

      const t1 = await turn(msgs, session, { type: 'prompt', voicePrompt: '안녕하세요', last: true })
      assert.equal(t1, '반가워요. 오늘 하루는 어땠어요?')

      await session.enqueue({ type: 'interrupt' })

      const t2 = await turn(msgs, session, { type: 'prompt', voicePrompt: '신나는 노래 듣고 싶어요', last: true })
      assert.match(t2, /오늘 밤의 신청곡/)
      assert.ok(t2.includes('아, 그리고 아까 하던 말 — 오늘 하루는 어땠어요?'), t2)
      assert.ok(t2.endsWith('오늘 하루는 어땠어요?'))

      const t3 = await turn(msgs, session, { type: 'prompt', voicePrompt: '조용한 노래 듣고 싶어요', last: true })
      assert.match(t3, /신청곡/)
      assert.ok(!t3.includes('아까 하던 말'), 'thread-hold resume is one-shot')
    } finally {
      session.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('T5 a control turn (forget) drops the pending resume; English lead "Oh, and as I was saying — "', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'haru-th2-'))
  try {
    const store = createStore(dir)
    const clips = createClipStore(join(root, 'public'))
    const dj = createDj({ store, clips, publicBaseUrl: 'https://radio.example' })
    const { msgs, session } = makeSession(dj)
    try {
      await turn(msgs, session, { type: 'setup', from: CALLER, sessionId: 's-th2', customParameters: { lang: 'ko' } })
      await turn(msgs, session, { type: 'prompt', voicePrompt: '안녕하세요', last: true })
      await session.enqueue({ type: 'interrupt' })

      const forget = await turn(msgs, session, { type: 'prompt', voicePrompt: '잊어 줘', last: true })
      assert.match(forget, /방금 말씀은 적어 두지 않을게요/)
      assert.ok(!forget.includes('아까 하던 말'), 'control turn must not carry the resume line')

      const after = await turn(msgs, session, { type: 'prompt', voicePrompt: '조용한 노래 듣고 싶어요', last: true })
      assert.match(after, /신청곡/)
      assert.ok(!after.includes('아까 하던 말'), 'the pending resume is discarded after a control turn')
    } finally {
      session.close()
    }

    // EN lead
    const en = computeResume('Hello there. How has your week been so far?', '')
    assert.deepEqual(en, { text: 'How has your week been so far?' })
    assert.equal(resumeLine(en, 'en'), 'Oh, and as I was saying — How has your week been so far?')
    assert.equal(resumeLine(en, 'ko'), '아, 그리고 아까 하던 말 — How has your week been so far?')
    assert.equal(resumeLine(null, 'ko'), '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
