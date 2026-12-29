// Radio Haru v3 · R-2 Promise Callback (C1–C12).
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createStore, createClipStore } from '../server/store.mjs'
import { createDj } from '../server/dj.mjs'
import { detectCallbackRequest, extractCallbackQuestion, classifyCallbackOptOut, classifyCallbackOutcome } from '../server/consent.mjs'
import { callbackContract, callbackGreeting, callbackDid, callbackDidnt } from '../server/persona.mjs'
import { createScheduler } from '../server/scheduler.mjs'
import { createOutboundAdapter } from '../server/outbound.mjs'
import { isQuietHours } from '../server/schedule-time.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
// Tuesday 2026-12-29 22:10 KST
const TUE_2210_KST = new Date('2026-12-29T13:10:00Z')

function setup(now = TUE_2210_KST) {
  const dir = mkdtempSync(join(tmpdir(), 'haru-callback-'))
  const store = createStore(dir)
  const clips = createClipStore(join(root, 'public'))
  const clock = { d: new Date(now.getTime()) }
  const dj = createDj({ store, clips, publicBaseUrl: 'https://radio.example', now: () => new Date(clock.d.getTime()), tz: 'Asia/Seoul' })
  return { dir, store, dj, clock }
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

test('C1 detectCallbackRequest — Korean table (now = Tue 2026-12-29 22:10 KST)', () => {
  const cases = [
    ['금요일 밤 열 시에 산책 갔는지 전화해 줘', '2027-01-01T13:00:00.000Z', false, '금요일 밤 열 시'],
    ['3분 뒤에 전화해 줘', '2026-12-29T13:13:00.000Z', false, '3분 뒤'],
    ['내일 아침 8시에 약 먹었는지 전화해 줘', '2026-12-29T23:00:00.000Z', false, '내일 아침 여덟 시'],
    ['밤 10시 반에 전화해 줘', '2026-12-29T13:30:00.000Z', false, null],
    ['22시 30분에 전화 줘', '2026-12-29T13:30:00.000Z', false, null],
    ['다음 주 월요일 오후 세 시에 전화해 줘', '2027-01-04T06:00:00.000Z', false, null],
    ['금요일 새벽 1시에 전화해 줘', '2026-12-31T23:00:00.000Z', true, '금요일 아침 여덟 시'],
    ['새벽 1시에 전화해 줘', '2026-12-29T23:00:00.000Z', true, null],
  ]
  for (const [text, iso, adjusted, label] of cases) {
    const r = detectCallbackRequest(text, TUE_2210_KST, 'Asia/Seoul')
    assert.equal(r.ok, true, text)
    assert.equal(r.dueAt.toISOString(), iso, text)
    assert.equal(Boolean(r.adjusted), adjusted, text)
    if (adjusted) assert.equal(r.adjustedFrom, 'quiet_hours', text)
    if (label) assert.equal(r.whenLabel.ko, label, text)
  }
  // Today 22:00 is already past (now 22:10) → tomorrow 22:00, label says 내일.
  const past = detectCallbackRequest('오늘 밤 10시에 전화해 줘', TUE_2210_KST, 'Asia/Seoul')
  assert.equal(past.ok, true)
  assert.equal(past.dueAt.toISOString(), '2026-12-30T13:00:00.000Z')
  assert.equal(past.whenLabel.ko, '내일 밤 열 시')
  // No time → needTime; no intent → null.
  assert.deepEqual(detectCallbackRequest('산책 갔는지 전화해 줘', TUE_2210_KST), { ok: false, needTime: true })
  assert.equal(detectCallbackRequest('신나는 노래 듣고 싶어요', TUE_2210_KST), null)
})

test('C2 detectCallbackRequest — English (4 cases)', () => {
  const a = detectCallbackRequest('call me Friday at 10 pm', TUE_2210_KST)
  assert.equal(a.ok, true)
  assert.equal(a.dueAt.toISOString(), '2027-01-01T13:00:00.000Z')
  assert.equal(a.whenLabel.en, 'Friday at 10 p.m.')
  const b = detectCallbackRequest('call me in 3 minutes', TUE_2210_KST)
  assert.equal(b.dueAt.toISOString(), '2026-12-29T13:13:00.000Z')
  assert.equal(b.whenLabel.en, 'in 3 minutes')
  const c = detectCallbackRequest('call me tomorrow at 8 am', TUE_2210_KST)
  assert.equal(c.dueAt.toISOString(), '2026-12-29T23:00:00.000Z')
  assert.equal(c.whenLabel.en, 'tomorrow at 8 a.m.')
  assert.deepEqual(detectCallbackRequest('call me to ask if I walked', TUE_2210_KST), { ok: false, needTime: true })
})

test('C3 extractCallbackQuestion: walk / medicine / sleep / general / fallback / English', () => {
  assert.equal(extractCallbackQuestion('금요일 밤 열 시에 산책 갔는지 전화해 줘'), '산책 다녀오셨어요?')
  assert.equal(extractCallbackQuestion('내일 아침 8시에 약 먹었는지 전화해 줘'), '약 챙겨 드셨어요?')
  assert.equal(extractCallbackQuestion('아침 9시에 잤는지 전화해 줘'), '푹 주무셨어요?')
  assert.equal(extractCallbackQuestion('청소했는지 물어보려고 전화해 줘'), '청소 하셨어요?')
  assert.equal(extractCallbackQuestion('3분 뒤에 전화해 줘'), '잘 지내셨어요?')
  assert.equal(extractCallbackQuestion('call me to ask if I walked', 'en'), 'Did you make your walk?')
  assert.equal(extractCallbackQuestion('call me tomorrow at 8 am', 'en'), 'How did it go?')
})

test('C4 quiet hours: "밤 11시 반" is moved to the next 08:00 and the contract says so', async () => {
  const direct = detectCallbackRequest('밤 11시 반에 전화해 줘', TUE_2210_KST, 'Asia/Seoul')
  assert.equal(direct.ok, true)
  assert.equal(direct.adjusted, true)
  assert.equal(direct.adjustedFrom, 'quiet_hours')
  assert.equal(direct.dueAt.toISOString(), '2026-12-29T23:00:00.000Z') // Wed 08:00 KST
  assert.equal(direct.whenLabel.ko, '내일 아침 여덟 시')
  assert.equal(isQuietHours(new Date('2026-12-29T14:30:00Z'), 'Asia/Seoul'), true) // 23:30 KST

  const { dir, store, dj } = setup()
  const caller = '+15550080004'
  try {
    dj.openCall({ callerId: caller, lang: 'ko' })
    const r = await collect(dj.stream({ callerId: caller, text: '밤 11시 반에 전화해 줘', lang: 'ko' }))
    assert.match(r.text, /^그 시간은 너무 늦어서, 네, 내일 아침 여덟 시에 제가 전화해서 물어볼게요\./)
    assert.match(r.text, /그만이라고 말씀하시면 다시는 먼저 걸지 않아요\.$/)
    const pending = store.listScheduled({ callerId: caller })
    assert.equal(pending.length, 0, 'nothing scheduled before 네')
    const state = dj.getCallState(caller)
    assert.equal(state.pendingCallback.adjusted, true)
    assert.equal(state.pendingCallback.dueAt, '2026-12-29T23:00:00.000Z')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('C5 flow: contract → "네" → scheduleCallback once, exact copy, HUD shows it', async () => {
  const { dir, store, dj } = setup()
  const caller = '+15550080005'
  try {
    dj.openCall({ callerId: caller, lang: 'ko' })
    const ask = await collect(dj.stream({ callerId: caller, text: '금요일 밤 열 시에 산책 갔는지 전화해 줘', lang: 'ko' }))
    assert.equal(
      ask.text,
      '네, 금요일 밤 열 시에 제가 전화해서 물어볼게요. 산책 다녀오셨어요? 받기 싫으시면 안 받으셔도 돼요. 그만이라고 말씀하시면 다시는 먼저 걸지 않아요.',
    )
    assert.equal(ask.text, callbackContract({ whenLabel: { ko: '금요일 밤 열 시', en: 'Friday at 10 p.m.' }, question: '산책 다녀오셨어요?', lang: 'ko' }))
    assert.equal(ask.meta.consent.status, 'pending')
    assert.equal(ask.meta.consent.kind, 'callback')
    assert.equal(store.listScheduled({ callerId: caller }).length, 0)

    const yes = await collect(dj.stream({ callerId: caller, text: '네', lang: 'ko' }))
    assert.equal(yes.text, '좋아요, 약속했어요. 금요일 밤 열 시에 제가 먼저 걸게요.')
    assert.ok(yes.meta.toolCalls.includes('schedule_callback'))
    assert.equal(yes.meta.scheduled.status, 'scheduled')
    const list = store.listScheduled({ callerId: caller })
    assert.equal(list.length, 1)
    assert.equal(list[0].status, 'scheduled')
    assert.equal(list[0].dueAt, '2027-01-01T13:00:00.000Z')
    assert.equal(list[0].question, '산책 다녀오셨어요?')
    assert.equal(list[0].whenLabel.ko, '금요일 밤 열 시')
    assert.equal(list[0].lang, 'ko')
    const hud = dj.getHudData(caller)
    assert.equal(hud.scheduled.length, 1)
    assert.equal(hud.scheduled[0].status, 'scheduled')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('C6 contract then "아니요" / "오늘만" / an unrelated sentence → nothing is scheduled', async () => {
  const { dir, store, dj } = setup()
  try {
    // 아니요
    const a = '+15550080006'
    dj.openCall({ callerId: a, lang: 'ko' })
    await collect(dj.stream({ callerId: a, text: '금요일 밤 열 시에 산책 갔는지 전화해 줘', lang: 'ko' }))
    const no = await collect(dj.stream({ callerId: a, text: '아니요', lang: 'ko' }))
    assert.equal(no.text, '알겠어요. 전화 안 걸게요. 필요하면 언제든 들려주세요.')
    assert.equal(store.listScheduled({ callerId: a }).length, 0)
    // 오늘만
    const b = '+15550080007'
    dj.openCall({ callerId: b, lang: 'ko' })
    await collect(dj.stream({ callerId: b, text: '내일 아침 8시에 약 먹었는지 전화해 줘', lang: 'ko' }))
    const only = await collect(dj.stream({ callerId: b, text: '오늘만', lang: 'ko' }))
    assert.equal(only.text, '알겠어요. 전화 안 걸게요. 필요하면 언제든 들려주세요.')
    assert.equal(only.meta.consent.status, 'session_only')
    assert.equal(store.listScheduled({ callerId: b }).length, 0)
    // unrelated sentence lapses the contract and then gets a normal reply
    const c = '+15550080008'
    dj.openCall({ callerId: c, lang: 'ko' })
    await collect(dj.stream({ callerId: c, text: '내일 아침 8시에 약 먹었는지 전화해 줘', lang: 'ko' }))
    const other = await collect(dj.stream({ callerId: c, text: '신나는 노래 듣고 싶어요', lang: 'ko' }))
    assert.match(other.text, /신청곡/)
    assert.equal(store.listScheduled({ callerId: c }).length, 0)
    assert.equal(dj.getCallState(c).pendingCallback, null)
    const consents = store.listConsents(c)
    assert.ok(consents.some((x) => x.kind === 'callback' && x.status === 'unanswered'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('C7 one promise per caller: a second schedule supersedes the first', async () => {
  const { dir, store, dj } = setup()
  const caller = '+15550080009'
  try {
    dj.openCall({ callerId: caller, lang: 'ko' })
    await collect(dj.stream({ callerId: caller, text: '금요일 밤 열 시에 산책 갔는지 전화해 줘', lang: 'ko' }))
    await collect(dj.stream({ callerId: caller, text: '네', lang: 'ko' }))
    await collect(dj.stream({ callerId: caller, text: '내일 아침 8시에 약 먹었는지 전화해 줘', lang: 'ko' }))
    const yes2 = await collect(dj.stream({ callerId: caller, text: '네', lang: 'ko' }))
    assert.match(yes2.text, /내일 아침 여덟 시/)
    const all = store.listScheduled({ callerId: caller })
    assert.equal(all.length, 2)
    assert.equal(all.filter((r) => r.status === 'scheduled').length, 1)
    assert.equal(all.filter((r) => r.status === 'superseded').length, 1)
    assert.equal(all.find((r) => r.status === 'scheduled').dueAt, '2026-12-29T23:00:00.000Z')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('C8 no_outbound trait: contract then "네" schedules nothing (callbackOptOut) and scheduleCallback refuses', async () => {
  const { dir, store, dj } = setup()
  const caller = '+15550080010'
  try {
    store.setTrait(caller, 'no_outbound', true)
    dj.openCall({ callerId: caller, lang: 'ko' })
    await collect(dj.stream({ callerId: caller, text: '금요일 밤 열 시에 산책 갔는지 전화해 줘', lang: 'ko' }))
    const yes = await collect(dj.stream({ callerId: caller, text: '네', lang: 'ko' }))
    assert.equal(yes.text, '네, 알겠어요. 다시는 먼저 걸지 않을게요.')
    assert.equal(store.listScheduled({ callerId: caller }).length, 0)
    const direct = store.scheduleCallback(caller, { dueAt: TUE_2210_KST, question: 'x' })
    assert.deepEqual(direct, { ok: false, error: 'outbound_opt_out' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('C9 opt-out: "그만 전화해 줘" sets no_outbound, cancels the promise and answers; "오늘은 그만" is not an opt-out', async () => {
  const { dir, store, dj } = setup()
  const caller = '+15550080011'
  try {
    dj.openCall({ callerId: caller, lang: 'ko' })
    await collect(dj.stream({ callerId: caller, text: '금요일 밤 열 시에 산책 갔는지 전화해 줘', lang: 'ko' }))
    await collect(dj.stream({ callerId: caller, text: '네', lang: 'ko' }))
    assert.equal(store.listScheduled({ callerId: caller, status: 'scheduled' }).length, 1)

    const stop = await collect(dj.stream({ callerId: caller, text: '그만 전화해 줘', lang: 'ko' }))
    assert.equal(stop.text, '네, 알겠어요. 다시는 먼저 걸지 않을게요.')
    assert.ok(stop.meta.toolCalls.includes('set_no_outbound'))
    assert.equal(store.getMemory(caller).traits.no_outbound, true)
    assert.equal(store.listScheduled({ callerId: caller }).filter((r) => r.status === 'scheduled' || r.status === 'calling').length, 0)
    assert.equal(store.listScheduled({ callerId: caller })[0].status, 'opted_out')

    assert.equal(classifyCallbackOptOut('오늘은 그만'), null)
    assert.equal(classifyCallbackOptOut('전화하지 마세요'), true)
    assert.equal(classifyCallbackOptOut("don't call me"), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('C10 scheduler tick with fake clock/outbound: before due 0 → due 1 call → unreached retry +10m → 2nd call → unreached exhausted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'haru-sched-'))
  const store = createStore(dir)
  try {
    const caller = '+15550080012'
    const clock = { d: new Date('2026-12-30T01:00:00Z') } // Wed 10:00 KST
    const calls = []
    const outbound = {
      mode: 'fake',
      async placeCall(args) {
        calls.push(args)
        return { ok: true, mode: 'fake', callSid: `CA${calls.length}` }
      },
    }
    const sched = createScheduler({ store, outbound, config: { twilioPhoneNumber: '+15550009999' }, now: () => new Date(clock.d.getTime()), tz: 'Asia/Seoul', retryDelayMs: 10 * 60_000, maxAttempts: 2, logger: {} })
    const due = new Date(clock.d.getTime() + 60_000)
    const { record } = store.scheduleCallback(caller, { dueAt: due, tz: 'Asia/Seoul', whenLabel: { ko: '수요일 낮 열 시', en: 'Wednesday at 10 a.m.' }, question: '산책 다녀오셨어요?', questionEn: 'Did you make your walk?', lang: 'ko' })

    await sched.tick() // before due
    assert.equal(calls.length, 0)
    assert.equal(store.getScheduled(record.id).attempts, 0)

    clock.d = due
    await sched.tick()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].to, caller)
    assert.equal(calls[0].scheduledId, record.id)
    assert.match(calls[0].greeting, /^여보세요, 하루예요\. 약속한 .*(이에요|예요)\. 산책 다녀오셨어요\?$/)
    let rec = store.getScheduled(record.id)
    assert.equal(rec.attempts, 1)
    assert.equal(rec.status, 'calling')
    assert.equal(rec.callSid, 'CA1')

    // No answer → scheduled again with a 10-minute retry
    await sched.onCallStatus({ callSid: 'CA1', callStatus: 'no-answer', isUnreached: true, callDuration: 0 })
    rec = store.getScheduled(record.id)
    assert.equal(rec.status, 'scheduled')
    assert.equal(rec.retryAt, new Date(due.getTime() + 10 * 60_000).toISOString())
    assert.equal(rec.callSid, '')

    clock.d = new Date(due.getTime() + 5 * 60_000)
    await sched.tick()
    assert.equal(calls.length, 1, 'retry waits for retryAt')

    clock.d = new Date(due.getTime() + 10 * 60_000)
    await sched.tick()
    assert.equal(calls.length, 2)
    rec = store.getScheduled(record.id)
    assert.equal(rec.attempts, 2)
    assert.equal(rec.status, 'calling')
    assert.equal(rec.callSid, 'CA2')

    await sched.onCallStatus({ callSid: 'CA2', callStatus: 'busy', isUnreached: true, callDuration: 0 })
    rec = store.getScheduled(record.id)
    assert.equal(rec.status, 'exhausted')
    assert.equal(calls.length, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('C11 quiet hours skip (due moves to 08:00), no_outbound → opted_out, hourly ceiling 6 skips', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'haru-sched2-'))
  const store = createStore(dir)
  try {
    const calls = []
    const outbound = { mode: 'fake', async placeCall(a) { calls.push(a); return { ok: true, callSid: `C${calls.length}` } } }
    const clock = { d: new Date('2026-12-29T14:30:00Z') } // Tue 23:30 KST — quiet hours
    const sched = createScheduler({ store, outbound, config: {}, now: () => new Date(clock.d.getTime()), tz: 'Asia/Seoul', maxCallsPerHour: 6, logger: {} })

    // 1) quiet hours: due 23:30 KST → moved to next 08:00 KST, no call, attempts untouched
    const q = store.scheduleCallback('+15550080020', { dueAt: clock.d, question: 'q', lang: 'ko' }).record
    await sched.tick()
    assert.equal(calls.length, 0)
    let rec = store.getScheduled(q.id)
    assert.equal(rec.dueAt, '2026-12-29T23:00:00.000Z') // Wed 08:00 KST
    assert.equal(rec.adjustedFrom, 'quiet_hours')
    assert.equal(rec.attempts, 0)

    // 2) no_outbound trait → opted_out, zero calls
    clock.d = new Date('2026-12-30T01:00:00Z') // Wed 10:00 KST
    const o = store.scheduleCallback('+15550080021', { dueAt: new Date(clock.d.getTime() - 1000), question: 'q', lang: 'ko' }).record
    store.setTrait('+15550080021', 'no_outbound', true)
    await sched.tick()
    assert.equal(store.getScheduled(o.id).status, 'opted_out')
    // only the quiet-hours record from step 1 fires now (08:00 KST has passed) — 1 call, never the opted-out one
    assert.equal(calls.length, 1)
    assert.equal(calls[0].to, '+15550080020')

    // 3) hourly ceiling: 6 calls per hour, the 7th is skipped and stays scheduled
    const before = calls.length
    const sched2 = createScheduler({ store, outbound, config: {}, now: () => new Date(clock.d.getTime()), tz: 'Asia/Seoul', maxCallsPerHour: 2, logger: {} })
    const ids = []
    for (let i = 0; i < 3; i++) {
      const c = `+1555008003${i}`
      ids.push(store.scheduleCallback(c, { dueAt: new Date(clock.d.getTime() - 1000), question: 'q', lang: 'ko' }).record.id)
    }
    await sched2.tick()
    const placed = calls.length - before
    assert.equal(placed, 2)
    const statuses = ids.map((id) => store.getScheduled(id).status)
    assert.equal(statuses.filter((s) => s === 'calling').length, 2)
    assert.equal(statuses.filter((s) => s === 'scheduled').length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('C12 outbound call: dj.openCall(scheduledId) greets with the promise → outcome did / didnt; forgetCaller removes promises; relay adapter builds the Twilio call', async () => {
  const { dir, store, dj } = setup()
  const caller = '+15550080040'
  try {
    const due = new Date(TUE_2210_KST.getTime() + 600_000)
    const whenLabel = { ko: '금요일 밤 열 시', en: 'Friday at 10 p.m.' }
    const r1 = store.scheduleCallback(caller, { dueAt: due, whenLabel, question: '산책 다녀오셨어요?', questionEn: 'Did you make your walk?', lang: 'ko' }).record
    const open = dj.openCall({ callerId: caller, lang: 'ko', scheduledId: r1.id })
    assert.equal(open.text, '여보세요, 하루예요. 약속한 금요일 밤 열 시예요. 산책 다녀오셨어요?')
    assert.equal(open.text, callbackGreeting(r1, 'ko'))
    assert.equal(store.getScheduled(r1.id).status, 'calling')
    const did = await collect(dj.stream({ callerId: caller, text: '다녀왔어요', lang: 'ko' }))
    assert.equal(did.text, callbackDid('ko'))
    assert.equal(did.text, '정말 잘하셨어요. 그 약속, 지켜 주셔서 고마워요.')
    assert.ok(did.meta.toolCalls.includes('callback_outcome'))
    assert.equal(did.meta.callbackOutcome, 'did')
    assert.equal(store.getScheduled(r1.id).status, 'completed')
    assert.equal(store.getScheduled(r1.id).outcome, 'did')

    // didnt
    const r2 = store.scheduleCallback(caller, { dueAt: due, whenLabel, question: '산책 다녀오셨어요?', questionEn: 'Did you make my walk?', lang: 'ko' }).record
    dj.openCall({ callerId: caller, lang: 'ko', scheduledId: r2.id })
    const didnt = await collect(dj.stream({ callerId: caller, text: '못 갔어요', lang: 'ko' }))
    assert.equal(didnt.text, callbackDidnt('ko'))
    assert.equal(didnt.meta.callbackOutcome, 'didnt')
    assert.equal(store.getScheduled(r2.id).status, 'completed')
    assert.equal(store.getScheduled(r2.id).outcome, 'didnt')

    // forgetCaller removes every scheduled call for that caller
    store.scheduleCallback(caller, { dueAt: due, whenLabel, question: 'q', lang: 'ko' })
    store.forgetCaller(caller)
    assert.equal(store.listScheduled({ callerId: caller }).length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  // outbound adapter (relay mode) builds the Twilio REST call with /twiml?scheduled=
  const seen = []
  const adapter = createOutboundAdapter({
    config: { twilioAccountSid: 'AC1', twilioAuthToken: 'tok', twilioPhoneNumber: '+15550000001', publicDomain: 'haru.example', publicBaseUrl: 'https://haru.example' },
    fetchImpl: async (url, init) => {
      seen.push({ url, init })
      return { ok: true, json: async () => ({ sid: 'CA999' }) }
    },
    logger: {},
  })
  assert.equal(adapter.mode, 'relay')
  const placed = await adapter.placeCall({ to: '+15550080040', from: '+15550000001', scheduledId: 'sc_abc', greeting: 'hi', lang: 'ko' })
  assert.equal(placed.ok, true)
  assert.equal(placed.callSid, 'CA999')
  assert.match(seen[0].url, /Accounts\/AC1\/Calls\.json$/)
  const body = String(seen[0].init.body)
  assert.match(body, /Url=https%3A%2F%2Fharu\.example%2Ftwiml%3Fscheduled%3Dsc_abc/)
  assert.equal((await adapter.placeCall({ to: 'not-a-number' })).error, 'invalid_e164')
  // mode none without credentials
  assert.equal(createOutboundAdapter({ config: {}, logger: {} }).mode, 'none')
  assert.equal(classifyCallbackOutcome('글쎄요'), 'unknown')
})
