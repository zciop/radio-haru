// Memory Permission & immediate forget — the winning 5-patterns gate.
//   \"네\" / \"오늘만\" / \"아니요\" (three-way consent), no answer = not stored,
//   DTMF 1/2/3 during the question, \"잊어 주세요\" / \"다 잊어 줘\".
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createStore, createClipStore } from '../server/store.mjs'
import { createDj } from '../server/dj.mjs'
import { classifyConsent, classifyForget, CONSENT_DTMF } from '../server/consent.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'haru-consent-'))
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

test('classifyConsent: three-way answer (네 / 오늘만 / 아니요) in Korean and English', () => {
  for (const u of ['네', '네, 기억해 줘요', '응', '기억해 줘', '기억해 둬요', 'Yes', 'Yes, remember it', 'sure']) {
    assert.equal(classifyConsent(u), 'granted', `expected granted for ${u}`)
  }
  for (const u of ['오늘만', '오늘만 얘기할래요', '오늘만 기억해요', '그냥 여기까지', 'just for tonight', 'Tonight only']) {
    assert.equal(classifyConsent(u), 'session_only', `expected session_only for ${u}`)
  }
  for (const u of ['아니요', '아니', '됐어요', '안 돼요', 'no', 'No thanks', 'nope']) {
    assert.equal(classifyConsent(u), 'denied', `expected denied for ${u}`)
  }
  for (const u of ['신나는 노래 듣고 싶어요', '금요일에 산책할게요', '어... 그 저기', '']) {
    assert.equal(classifyConsent(u), null, `expected null for ${u}`)
  }
  assert.deepEqual(CONSENT_DTMF, { 1: 'granted', 2: 'session_only', 3: 'denied' })
})

test('classifyForget: 잊어 주세요 (last) vs 다 잊어 줘 (all), Korean and English', () => {
  for (const u of ['잊어 주세요', '잊어줘', '그거 지워', '방금 말한 거 잊어줘', 'forget that', 'Forget that']) {
    assert.equal(classifyForget(u), 'last', `expected last for ${u}`)
  }
  for (const u of ['다 잊어 줘', '전부 지워', '모두 잊어버려', 'forget everything', 'forget all of it']) {
    assert.equal(classifyForget(u), 'all', `expected all for ${u}`)
  }
  for (const u of ['기억해 둘까요', '오늘만', '금요일에 산책할게요', '']) {
    assert.equal(classifyForget(u), null, `expected null for ${u}`)
  }
})

test('consent granted: promise is held at the question and saved only after 네 (기억 허가 ✓)', async () => {
  const { dir, store, dj } = setup()
  const caller = '+15550020001'
  try {
    dj.openCall({ callerId: caller, lang: 'ko' })
    const ask = await collect(dj.stream({ callerId: caller, text: '금요일에 산책할게요', lang: 'ko' }))
    assert.match(ask.text, /금요일에 산책하기\. 이거 기억해 둘까요\? 다음에 물어봐도 돼요\?/)
    assert.equal(ask.meta.consent.status, 'pending')
    assert.equal(store.getOpenPromise(caller), null)
    assert.deepEqual(store.getMemory(caller).observations, [])
    const hudAsk = dj.getHudData(caller)
    assert.equal(hudAsk.pendingConsent.kind, 'promise')
    assert.equal(hudAsk.pendingConsent.text, '금요일에 산책하기')
    assert.deepEqual(hudAsk.consents, [])

    const yes = await collect(dj.stream({ callerId: caller, text: '네', lang: 'ko' }))
    assert.equal(yes.text, '제가 기억하고 있을게요. 다음에 또 들려주세요.')
    assert.equal(yes.meta.consent.status, 'granted')
    assert.equal(yes.meta.savedPromise.text, '금요일에 산책하기')
    assert.ok(yes.meta.toolCalls.includes('save_promise'))
    const saved = store.getOpenPromise(caller)
    assert.equal(saved.text, '금요일에 산책하기')
    assert.equal(saved.due_on, '2026-12-18')
    assert.equal(saved.consent, 'granted')
    assert.ok(store.getMemory(caller).observations.includes('약속을 했다: 금요일에 산책하기'))
    const hud = dj.getHudData(caller)
    assert.equal(hud.pendingConsent, null)
    assert.equal(hud.openPromise.consent, 'granted')
    assert.equal(hud.consents.at(-1).status, 'granted')
    assert.equal(hud.consents.at(-1).kind, 'promise')
    // The consent log is content-free (no promise text stored in it)
    assert.ok(!JSON.stringify(hud.consents).includes('산책'))
    dj.endCall(caller)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('consent session_only (오늘만): not stored, summary excludes it, call #2 does not bring it up', async () => {
  const { dir, store, dj } = setup()
  const caller = '+15550020002'
  try {
    dj.openCall({ callerId: caller, lang: 'ko' })
    await collect(dj.stream({ callerId: caller, text: '금요일에 산책할게요', lang: 'ko' }))
    const only = await collect(dj.stream({ callerId: caller, text: '오늘만', lang: 'ko' }))
    assert.match(only.text, /그건 오늘만 기억할게요\. 다음에는 안 물어볼게요\./)
    assert.equal(only.meta.consent.status, 'session_only')
    assert.equal(store.getOpenPromise(caller), null)
    assert.deepEqual(store.getMemory(caller).observations, [])
    assert.equal(store.listConsents(caller).at(-1).status, 'session_only')
    assert.ok(!JSON.stringify(store.listConsents(caller)).includes('산책'))
    dj.endCall(caller)
    const mem = store.getMemory(caller)
    assert.ok(!mem.summaries.some((s) => s.includes('산책')), 'declined promise stays out of the summary')

    const call2 = dj.openCall({ callerId: caller, lang: 'ko' })
    assert.match(call2.text, /여보세요, 하루예요/)
    assert.ok(!call2.text.includes('산책'))
    dj.endCall(caller)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('consent denied (아니요): not stored and call #2 does not bring it up', async () => {
  const { dir, store, dj } = setup()
  const caller = '+15550020003'
  try {
    dj.openCall({ callerId: caller, lang: 'ko' })
    await collect(dj.stream({ callerId: caller, text: '금요일에 산책할게요', lang: 'ko' }))
    const no = await collect(dj.stream({ callerId: caller, text: '아니요', lang: 'ko' }))
    assert.match(no.text, /네, 알겠어요\. 적어 두지 않을게요\./)
    assert.equal(no.meta.consent.status, 'denied')
    assert.equal(store.getOpenPromise(caller), null)
    assert.deepEqual(store.getMemory(caller).observations, [])
    assert.equal(store.listConsents(caller).at(-1).status, 'denied')
    dj.endCall(caller)
    const mem = store.getMemory(caller)
    assert.ok(!mem.summaries.some((s) => s.includes('산책')))

    const call2 = dj.openCall({ callerId: caller, lang: 'ko' })
    assert.match(call2.text, /여보세요, 하루예요/)
    assert.ok(!call2.text.includes('산책'))
    dj.endCall(caller)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('no answer defaults to not stored: hang-up or an unrelated sentence never saves the candidate', async () => {
  const { dir, store, dj } = setup()
  try {
    // (a) The caller hangs up while the question is pending.
    const a = '+15550020004'
    dj.openCall({ callerId: a, lang: 'ko' })
    await collect(dj.stream({ callerId: a, text: '금요일에 산책할게요', lang: 'ko' }))
    dj.endCall(a)
    assert.equal(store.getOpenPromise(a), null)
    assert.deepEqual(store.getMemory(a).observations, [])
    assert.equal(store.listConsents(a).at(-1).status, 'unanswered')
    assert.ok(!store.getMemory(a).summaries.some((s) => s.includes('산책')))
    const call2 = dj.openCall({ callerId: a, lang: 'ko' })
    assert.ok(!call2.text.includes('산책'))
    dj.endCall(a)

    // (b) The next sentence is unrelated -> the held candidate lapses (unanswered) and is not stored.
    const b = '+15550020005'
    dj.openCall({ callerId: b, lang: 'ko' })
    await collect(dj.stream({ callerId: b, text: '금요일에 산책할게요', lang: 'ko' }))
    const song = await collect(dj.stream({ callerId: b, text: '신나는 노래 듣고 싶어요', lang: 'ko' }))
    assert.equal(song.plays.length, 1)
    assert.equal(store.getOpenPromise(b), null)
    assert.equal(store.listConsents(b).at(-1).status, 'unanswered')
    assert.equal(store.listConsents(b).at(-1).reason, 'no_answer')
    dj.endCall(b)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('observation consent: rough day is asked; 네 keeps it for call #2, 오늘만 does not', async () => {
  const { dir, store, dj } = setup()
  try {
    const a = '+15550020006'
    dj.openCall({ callerId: a, lang: 'ko' })
    const ask = await collect(dj.stream({ callerId: a, text: '화요일이 힘들었어요', lang: 'ko' }))
    assert.match(ask.text, /많이 힘드셨겠어요/)
    assert.match(ask.text, /화요일이 힘들었다는 말, 기억해 둘까요/)
    assert.ok(!store.getMemory(a).observations.includes('화요일이 힘들었다'))
    const yes = await collect(dj.stream({ callerId: a, text: '네', lang: 'ko' }))
    assert.match(yes.text, /기억해 둘게요/)
    assert.ok(store.getMemory(a).observations.includes('화요일이 힘들었다'))
    dj.endCall(a)
    const call2 = dj.openCall({ callerId: a, lang: 'ko' })
    assert.match(call2.text, /화요일이 힘들었다고 하셨죠/)
    dj.endCall(a)

    const b = '+15550020007'
    dj.openCall({ callerId: b, lang: 'ko' })
    await collect(dj.stream({ callerId: b, text: '화요일이 힘들었어요', lang: 'ko' }))
    const only = await collect(dj.stream({ callerId: b, text: '오늘만', lang: 'ko' }))
    assert.match(only.text, /오늘만 기억할게요/)
    assert.ok(!store.getMemory(b).observations.includes('화요일이 힘들었다'))
    dj.endCall(b)
    assert.ok(!store.getMemory(b).summaries.some((s) => s.includes('화요일')))
    const b2 = dj.openCall({ callerId: b, lang: 'ko' })
    assert.match(b2.text, /여보세요, 하루예요/)
    assert.ok(!b2.text.includes('화요일'))
    dj.endCall(b)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('DTMF during the consent question: 1 = yes, 2 = just for tonight, 3 = no', async () => {
  const { dir, store, dj } = setup()
  try {
    const a = '+15550020008'
    dj.openCall({ callerId: a, lang: 'ko' })
    await collect(dj.stream({ callerId: a, text: '금요일에 산책할게요', lang: 'ko' }))
    const one = dj.dtmf({ callerId: a, digit: '1', lang: 'ko' })
    assert.match(one.text, /기억하고 있을게요/)
    assert.equal(store.getOpenPromise(a).text, '금요일에 산책하기')
    dj.endCall(a)

    const b = '+15550020009'
    dj.openCall({ callerId: b, lang: 'ko' })
    await collect(dj.stream({ callerId: b, text: '금요일에 산책할게요', lang: 'ko' }))
    const two = dj.dtmf({ callerId: b, digit: '2', lang: 'ko' })
    assert.match(two.text, /오늘만 기억할게요/)
    assert.equal(store.getOpenPromise(b), null)
    dj.endCall(b)

    const c = '+15550020010'
    dj.openCall({ callerId: c, lang: 'ko' })
    await collect(dj.stream({ callerId: c, text: '금요일에 산책할게요', lang: 'ko' }))
    const three = dj.dtmf({ callerId: c, digit: '3', lang: 'ko' })
    assert.match(three.text, /적어 두지 않을게요/)
    assert.equal(store.getOpenPromise(c), null)
    // Outside a pending question the DTMF answers are the Stage-3 menu again.
    assert.match(dj.dtmf({ callerId: c, digit: '2', lang: 'ko' }).text, /2번이요/)
    dj.endCall(c)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('잊어 주세요 withdraws a pending question and deletes the last stored memory on the spot', async () => {
  const { dir, store, dj } = setup()
  const caller = '+15550020011'
  try {
    dj.openCall({ callerId: caller, lang: 'ko' })
    // 1) pending question -> "잊어 주세요" withdraws it (nothing stored)
    await collect(dj.stream({ callerId: caller, text: '금요일에 산책할게요', lang: 'ko' }))
    const revoked = await collect(dj.stream({ callerId: caller, text: '잊어 주세요', lang: 'ko' }))
    assert.equal(revoked.text, '네, 방금 말씀은 적어 두지 않을게요. 다시는 안 꺼낼게요.')
    assert.equal(revoked.meta.consent.status, 'revoked')
    assert.equal(store.getOpenPromise(caller), null)
    assert.equal(store.listConsents(caller).at(-1).status, 'revoked')

    // 2) granted observation + granted promise, then "잊어 주세요" deletes the last one (the promise)
    await collect(dj.stream({ callerId: caller, text: '화요일이 힘들었어요', lang: 'ko' }))
    await collect(dj.stream({ callerId: caller, text: '네', lang: 'ko' }))
    await collect(dj.stream({ callerId: caller, text: '금요일에 산책할게요', lang: 'ko' }))
    const granted = await collect(dj.stream({ callerId: caller, text: '네', lang: 'ko' }))
    assert.equal(granted.meta.consent.status, 'granted')
    assert.ok(store.getOpenPromise(caller))
    assert.ok(store.getMemory(caller).observations.includes('화요일이 힘들었다'))

    const forget1 = await collect(dj.stream({ callerId: caller, text: '잊어 주세요', lang: 'ko' }))
    assert.match(forget1.text, /다시는 안 꺼낼게요/)
    assert.equal(forget1.meta.consent.status, 'forgotten')
    assert.equal(forget1.meta.forgotten.promisesForgotten, 1)
    assert.equal(store.getOpenPromise(caller), null)
    const row = store.listPromises({ callerId: caller })[0]
    assert.equal(row.status, 'forgotten')
    assert.equal(row.text, '', 'the promise text is erased, only a content-free tombstone remains')
    const obs = store.getMemory(caller).observations
    assert.ok(!obs.some((o) => o.includes('금요일에 산책하기')), 'promise observation is erased')
    assert.ok(obs.includes('화요일이 힘들었다'), 'older memory is untouched until it is the last one')
    // The in-call transcript entry that quoted the promise is scrubbed too.
    const hist = dj.getHistory(caller)
    assert.ok(hist.some((m) => m.content === '(forgotten)'))
    assert.ok(!hist.some((m) => m.content.includes('금요일에 산책')))
    // The consent log never carries content.
    assert.ok(!JSON.stringify(store.listConsents(caller)).includes('산책'))
    assert.equal(store.listConsents(caller).at(-1).status, 'forgotten')

    // 3) a second "잊어 주세요" removes the remaining observation
    const forget2 = await collect(dj.stream({ callerId: caller, text: '잊어 주세요', lang: 'ko' }))
    assert.equal(forget2.meta.forgotten.observationsRemoved, 1)
    assert.deepEqual(store.getMemory(caller).observations, [])

    dj.endCall(caller)
    const mem = store.getMemory(caller)
    assert.ok(!mem.summaries.some((s) => s.includes('산책')))
    assert.ok(!mem.summaries.some((s) => s.includes('화요일')))
    const onair = store.getOnAir()
    assert.ok(!onair.promises.some((p) => p.caller === '+1***0011'))

    const call2 = dj.openCall({ callerId: caller, lang: 'ko' })
    assert.match(call2.text, /여보세요, 하루예요/)
    assert.ok(!call2.text.includes('산책'))
    assert.ok(!call2.text.includes('화요일'))
    dj.endCall(caller)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('다 잊어 줘 wipes the whole caller: profile cleared, promises gone, next call is like the first', async () => {
  const { dir, store, dj } = setup()
  const caller = '+15550020012'
  try {
    dj.openCall({ callerId: caller, lang: 'ko' })
    await collect(dj.stream({ callerId: caller, text: '화요일이 힘들었어요', lang: 'ko' }))
    await collect(dj.stream({ callerId: caller, text: '네', lang: 'ko' }))
    await collect(dj.stream({ callerId: caller, text: '금요일에 산책할게요', lang: 'ko' }))
    await collect(dj.stream({ callerId: caller, text: '네', lang: 'ko' }))
    dj.endCall(caller)
    assert.ok(store.getOpenPromise(caller))
    assert.ok(store.getMemory(caller).summaries.length > 0)
    assert.equal(store.getMemory(caller).traits.language, 'ko')

    // Call #2 opens with the promise; the caller then says "다 잊어 줘".
    const call2 = dj.openCall({ callerId: caller, lang: 'ko' })
    assert.match(call2.text, /금요일에 산책하기/)
    const wipe = await collect(dj.stream({ callerId: caller, text: '다 잊어 줘', lang: 'ko' }))
    assert.equal(wipe.text, '알겠어요. 오늘 처음 전화하신 것처럼 있을게요.')
    assert.equal(wipe.meta.consent.status, 'forgotten')
    assert.equal(wipe.meta.consent.kind, 'all')

    const mem = store.getMemory(caller)
    assert.deepEqual(mem.observations, [])
    assert.deepEqual(mem.summaries, [])
    assert.deepEqual(mem.traits, {})
    assert.equal(mem.callCount, 0)
    assert.equal(mem.lastCallAt, null)
    assert.deepEqual(store.listPromises({ callerId: caller }), [])
    assert.equal(store.getOpenPromise(caller), null)
    assert.deepEqual(mem.consents.map((c) => `${c.kind}:${c.status}`), ['all:forgotten'])
    assert.ok(!JSON.stringify(mem).includes('산책'))
    assert.ok(!JSON.stringify(mem).includes('화요일'))
    const onair = store.getOnAir()
    assert.ok(!onair.promises.some((p) => p.caller === '+1***0012'))
    assert.ok(!onair.calls.some((c) => c.caller === '+1***0012'))
    dj.endCall(caller)

    // Call #3: first-time caller again.
    const call3 = dj.openCall({ callerId: caller, lang: 'ko' })
    assert.equal(call3.text, '여보세요, 하루예요. 오늘 밤은 좀 어떠세요?')
    assert.equal(call3.callNumber, 1)
    dj.endCall(caller)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('English Memory Permission: Just for tonight / No / Yes and "Forget that"', async () => {
  const { dir, store, dj } = setup()
  const caller = '+15550020013'
  try {
    dj.openCall({ callerId: caller, lang: 'en' })
    const ask = await collect(dj.stream({ callerId: caller, text: "I'll take a walk on Friday", lang: 'en' }))
    assert.match(ask.text, /Take a walk on Friday\. Want me to remember that\? I can ask you next time\./)
    const ton = await collect(dj.stream({ callerId: caller, text: 'Just for tonight', lang: 'en' }))
    assert.match(ton.text, /Just for tonight — I won't bring it up next time\./)
    assert.equal(store.getOpenPromise(caller), null)

    await collect(dj.stream({ callerId: caller, text: "I'll take a walk on Friday", lang: 'en' }))
    const no = await collect(dj.stream({ callerId: caller, text: 'No', lang: 'en' }))
    assert.match(no.text, /Okay — I won't write that down\./)
    assert.equal(store.getOpenPromise(caller), null)

    await collect(dj.stream({ callerId: caller, text: "I'll take a walk on Friday", lang: 'en' }))
    const yes = await collect(dj.stream({ callerId: caller, text: 'Yes', lang: 'en' }))
    assert.match(yes.text, /I'll keep that for you\. See you next time\./)
    assert.equal(store.getOpenPromise(caller).text, 'take a walk on Friday')

    const gone = await collect(dj.stream({ callerId: caller, text: 'Forget that', lang: 'en' }))
    assert.equal(gone.text, "Done — it's gone. I won't bring it up again.")
    assert.equal(store.getOpenPromise(caller), null)
    dj.endCall(caller)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
