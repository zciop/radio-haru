import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { analyzeLanguage, detectLanguage } from '../server/language.mjs'
import { createStore, createClipStore } from '../server/store.mjs'
import { createDj, detectDueOn } from '../server/dj.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'haru-lang-'))
  const store = createStore(dir)
  const clips = createClipStore(join(root, 'public'))
  const dj = createDj({ store, clips, publicBaseUrl: 'https://radio.example', now: () => new Date(2026, 11, 16, 23, 0, 0) })
  return { dir, store, dj }
}

async function collect(gen) {
  let text = ''
  const plays = []
  const events = []
  let meta = null
  for await (const ev of gen) {
    if (ev.type === 'text') text += ev.token
    else if (ev.type === 'play') plays.push(ev)
    else events.push(ev)
    if (ev.type === 'meta') meta = ev
  }
  return { text, plays, events, meta }
}

test('language detection: Korean, English, mixed and signal-free utterances', () => {
  assert.equal(detectLanguage('금요일에 산책할게요'), 'ko')
  assert.equal(detectLanguage('오늘 좀 힘들었어요'), 'ko')
  assert.equal(detectLanguage('I will take a walk on Friday'), 'en')
  assert.equal(detectLanguage('Hello, how is your night going?'), 'en')
  // A Korean sentence with a borrowed English word stays Korean.
  assert.equal(detectLanguage('오늘 Friday에 산책할게요'), 'ko')
  // No linguistic signal -> null so the caller keeps the current language.
  assert.equal(detectLanguage(''), null)
  assert.equal(detectLanguage('12345 !!!'), null)
  assert.equal(detectLanguage('...'), null)
  assert.equal(detectLanguage('', 'ko'), 'ko')

  const a = analyzeLanguage('금요일에 산책할게요')
  assert.equal(a.lang, 'ko')
  assert.equal(a.koShare, 1)
  assert.equal(a.enShare, 0)
  assert.ok(a.hangulSyllables >= 2)
  const b = analyzeLanguage('Play something upbeat')
  assert.equal(b.lang, 'en')
  assert.equal(b.enShare, 1)
  assert.ok(b.latinLetters > 10)
})

test('detectDueOn understands English weekdays as well as Korean ones', () => {
  const wed = new Date(2026, 11, 16, 23, 0, 0) // Wednesday
  assert.equal(detectDueOn("I'll take a walk on Friday", wed), '2026-12-18')
  assert.equal(detectDueOn('I will call you tomorrow', wed), '2026-12-17')
  assert.equal(detectDueOn('see you on Sunday', wed), '2026-12-20')
  assert.equal(detectDueOn('take a walk', wed), null)
})

test('auto language switch: Korean line -> English caller -> English reply, trait and next greeting', async () => {
  const { dir, store, dj } = setup()
  try {
    const caller = '+15550010001'
    const open = dj.openCall({ callerId: caller, lang: 'ko' })
    assert.match(open.text, /하루예요/)

    const r1 = await collect(dj.stream({ callerId: caller, text: 'Hello, how is your night going?', lang: 'ko' }))
    assert.match(r1.text, /How was your day today/)
    const langEvent = r1.events.find((e) => e.type === 'language')
    assert.equal(langEvent.lang, 'en')
    assert.equal(langEvent.changed, true)
    assert.equal(langEvent.detection.lang, 'en')
    assert.equal(store.getMemory(caller).traits.language, 'en')

    const r2 = await collect(dj.stream({ callerId: caller, text: 'Tuesday was really rough', lang: 'ko' }))
    assert.match(r2.text, /That sounds heavy/)
    // Memory Permission: the observation is held until the caller says yes.
    assert.ok(!store.getMemory(caller).observations.includes('Tuesday was rough'))
    const r2b = await collect(dj.stream({ callerId: caller, text: 'Yes', lang: 'ko' }))
    assert.match(r2b.text, /keep that/i)
    assert.ok(store.getMemory(caller).observations.includes('Tuesday was rough'))

    const r3 = await collect(dj.stream({ callerId: caller, text: "I'll take a walk on Friday", lang: 'ko' }))
    assert.match(r3.text, /Take a walk on Friday/)
    assert.match(r3.text, /remember that/i)
    assert.equal(store.getOpenPromise(caller), null)
    const r3b = await collect(dj.stream({ callerId: caller, text: 'Yes', lang: 'ko' }))
    assert.match(r3b.text, /I'll keep that/)
    assert.equal(r3b.meta.savedPromise.text, 'take a walk on Friday')
    assert.equal(r3b.meta.savedPromise.due_on, '2026-12-18')
    assert.ok(store.getMemory(caller).observations.includes('made a promise: take a walk on Friday'))

    const r4 = await collect(dj.stream({ callerId: caller, text: 'Play something upbeat', lang: 'ko' }))
    assert.equal(r4.plays.length, 1)
    assert.match(r4.plays[0].source, /\/clips\/upbeat-01\.wav$/)
    assert.ok(store.getMemory(caller).observations.includes('requested an upbeat song'))

    // Switching back to Korean flips replies and the profile trait back.
    const r5 = await collect(dj.stream({ callerId: caller, text: '나 지난번에 뭐라고 했지?', lang: 'ko' }))
    assert.match(r5.text, /기억하고 있어요/)
    assert.equal(store.getMemory(caller).traits.language, 'ko')
    const ev5 = r5.events.find((e) => e.type === 'language')
    assert.equal(ev5.changed, true)
    assert.equal(ev5.lang, 'ko')

    // English again, then end the call: summary uses the call's language.
    await collect(dj.stream({ callerId: caller, text: 'What do you remember about me?', lang: 'ko' }))
    dj.endCall(caller)
    const mem = store.getMemory(caller)
    assert.match(mem.summaries[mem.summaries.length - 1], /^Call: /)

    // Next call opens in the remembered English profile even without --lang en.
    const open2 = dj.openCall({ callerId: caller, lang: 'ko' })
    assert.match(open2.text, /this is Haru|you said/i)
    assert.equal(open2.lang, 'en')
    assert.equal(open2.profileLang, 'en')
    dj.endCall(caller)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('explicit --lang ko stays compatible: Korean replies for Korean, English for English', async () => {
  const { dir, store, dj } = setup()
  try {
    const caller = '+15550010002'
    const open = dj.openCall({ callerId: caller, lang: 'ko' })
    assert.match(open.text, /하루예요/)
    assert.equal(open.lang, 'ko')

    const ko = await collect(dj.stream({ callerId: caller, text: '금요일에 산책할게요', lang: 'ko' }))
    assert.match(ko.text, /금요일에 산책하기/)
    assert.equal(store.getMemory(caller).traits.language, 'ko')

    // An explicit English session also answers Korean speech in Korean once detected,
    // and an English utterance flips it right back.
    const en = await collect(dj.stream({ callerId: caller, text: 'I am so tired tonight', lang: 'en' }))
    assert.match(en.text, /That sounds heavy/)
    assert.equal(store.getMemory(caller).traits.language, 'en')
    const back = await collect(dj.stream({ callerId: caller, text: '오늘 좀 힘들었어요', lang: 'en' }))
    assert.match(back.text, /힘드셨겠어요/)
    assert.equal(store.getMemory(caller).traits.language, 'ko')
    dj.endCall(caller)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
