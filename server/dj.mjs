// Radio Haru — the DJ brain.
//
// Two modes:
//   - openai: OPENAI_API_KEY is set -> stream the model's reply with tools
//     (play_song_clip, save_promise) and memory injected into the system prompt.
//   - local : no key (or LLM error) -> a deterministic rule-based Haru that
//     still greets from memory, takes song requests, saves promises, recalls
//     what the caller said, and follows the radio ritual. Used by the web/CLI
//     simulator and tests.
import {
  CONFIRM_ACK,
  GREETING,
  buildSystemPrompt,
  formatMemory,
  promiseGreeting,
  recallGreeting,
  recallLine,
  memoryQuestion,
  consentReply,
  forgetReply,
  callCapLine,
  ledgerSpeech,
  ledgerDeleted,
  ledgerNoSuch,
  callbackContract,
  callbackConfirmed,
  callbackDeclined,
  callbackAskTime,
  callbackGreeting,
  callbackDid,
  callbackDidnt,
  callbackUnknown,
  callbackOptOut,
} from './persona.mjs'
import { dtmfAnswer, extractKeyword, recoveryLine, tokenizeText } from './recovery.mjs'
import {
  classifyConsent,
  classifyForget,
  classifyLedger,
  detectCallbackRequest,
  extractCallbackQuestion,
  classifyCallbackOptOut,
  classifyCallbackOutcome,
  CONSENT_DTMF,
} from './consent.mjs'
import { analyzeLanguage } from './language.mjs'
import { HARU_TOOLS } from './llm.mjs'

const WEEKDAYS = { 일: 0, 월: 1, 화: 2, 수: 3, 목: 4, 금: 5, 토: 6 }
const WEEKDAYS_EN = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
}

function capitalise(word) {
  return word ? word[0].toUpperCase() + word.slice(1) : ''
}

function isoDate(d) {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function detectDueOn(text, now = new Date()) {
  const s = String(text || '')
  if (/내일|tomorrow/i.test(s)) {
    const d = new Date(now)
    d.setDate(d.getDate() + 1)
    return isoDate(d)
  }
  if (/모레/i.test(s)) {
    const d = new Date(now)
    d.setDate(d.getDate() + 2)
    return isoDate(d)
  }
  const m = s.match(/(월|화|수|목|금|토|일)요일/)
  if (m) {
    const target = WEEKDAYS[m[1]]
    const d = new Date(now)
    const diff = (target - d.getDay() + 7) % 7
    d.setDate(d.getDate() + diff)
    return isoDate(d)
  }
  const mEn = s.match(/\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i)
  if (mEn) {
    const target = WEEKDAYS_EN[mEn[1].toLowerCase()]
    const d = new Date(now)
    const diff = (target - d.getDay() + 7) % 7
    d.setDate(d.getDate() + diff)
    return isoDate(d)
  }
  return null
}

export function extractPromise(text) {
  let t = String(text || '')
    .trim()
    .replace(/[.!?~ㅋㅎ]+$/g, '')
    .trim()
  if (!t) return ''
  t = t.replace(/^(저는|나는)\s*/, '')
  t = t.replace(/이번\s*주에는/, '이번 주에')
  const endings = [
    [/(해\s*볼게요|해\s*볼게|해볼게요|해볼게)$/, '해 보기'],
    [/(해\s*줄게요|해\s*줄게)$/, '해 주기'],
    [/(할게요|할게|하겠습니다|하겠어요|할래요|할래)$/, '하기'],
    [/(갈게요|갈게)$/, '가기'],
    [/(먹을게요|먹을게)$/, '먹기'],
    [/(볼게요|볼게)$/, '보기'],
    [/(걸을게요|걸을게)$/, '걷기'],
    [/(잘게요|잘게)$/, '자기'],
    [/(살게요|살게)$/, '사기'],
    [/(씻을게요|씻을게)$/, '씻기'],
    [/(쉴게요|쉴게)$/, '쉬기'],
    [/(쓸게요|쓸게)$/, '쓰기'],
    [/(읽을게요|읽을게)$/, '읽기'],
  ]
  let converted = false
  for (const [re, rep] of endings) {
    if (re.test(t)) {
      t = t.replace(re, rep)
      converted = true
      break
    }
  }
  if (!converted) {
    t = t.replace(/^(i will|i'll|i'm going to)\s+/i, '')
    if (/[가-힣]$/.test(t) && !/(기|게)$/.test(t)) t = `${t} 하기`
  }
  return t.trim().slice(0, 80)
}

export function detectMood(text) {
  const s = String(text || '')
  if (/조용|잔잔|차분|quiet|calm|soft/i.test(s)) return 'quiet'
  if (/비|빗소리|rain/i.test(s)) return 'rainy'
  if (/신나|밝|활기|upbeat|happy|cheer/i.test(s)) return 'upbeat'
  if (/희망|따뜻|위로|hope|warm|comfort/i.test(s)) return 'hopeful'
  return 'quiet'
}

export function createDj({ store, clips, llm = null, publicBaseUrl = '', now = () => new Date(), logger = console, tz = 'Asia/Seoul' } = {}) {
  const histories = new Map() // callerId -> [{ role, content }]
  const callState = new Map() // callerId -> { lang, promiseMade, greetingPromised }
  const baseUrl = () => (typeof publicBaseUrl === 'function' ? publicBaseUrl() : publicBaseUrl)

  function history(callerId) {
    if (!histories.has(callerId)) histories.set(callerId, [])
    return histories.get(callerId)
  }

  function pushHistory(callerId, role, content) {
    const h = history(callerId)
    h.push({ role, content })
    while (h.length > 24) h.shift()
  }

  function clipUrl(clip) {
    if (!clip) return ''
    if (/^https?:\/\//i.test(clip.file)) return clip.file
    return `${String(baseUrl() || '').replace(/\/+$/, '')}/clips/${clip.file}`
  }

  function useLlm() {
    return Boolean(llm && llm.configured && llm.streamChat)
  }

  // ---- Memory Permission state -------------------------------------------
  function ensureState(callerId, lang) {
    let state = callState.get(callerId)
    if (!state) {
      state = {
        lang: lang === 'en' ? 'en' : 'ko',
        promiseMade: false,
        greetingPromised: false,
        pendingCallback: null,
        scheduledId: null,
        awaitingCallbackAnswer: false,
        ledgerOpenUntil: 0,
      }
      callState.set(callerId, state)
    }
    if (!Array.isArray(state.declinedTexts)) state.declinedTexts = []
    if (!Array.isArray(state.controlTexts)) state.controlTexts = []
    if (!Array.isArray(state.memoryStack)) state.memoryStack = []
    if (state.pendingConsent === undefined) state.pendingConsent = null
    if (state.lastMemory === undefined) state.lastMemory = null
    if (state.pendingCallback === undefined) state.pendingCallback = null
    if (state.scheduledId === undefined) state.scheduledId = null
    if (state.awaitingCallbackAnswer === undefined) state.awaitingCallbackAnswer = false
    if (state.ledgerOpenUntil === undefined) state.ledgerOpenUntil = 0
    return state
  }

  function scrubHistory(callerId, needles) {
    const h = histories.get(callerId)
    if (!h || !needles?.length) return
    for (let i = 0; i < h.length; i++) {
      const content = h[i]?.content
      if (typeof content === 'string' && needles.some((n) => n && content.includes(n))) {
        h[i] = { ...h[i], content: '(forgotten)' }
      }
    }
  }

  // Hold a memory candidate until the caller answers. A new candidate replaces
  // an unanswered one — the old one is never stored.
  function setPendingCandidate(callerId, state, candidate) {
    if (state.pendingConsent) {
      const old = state.pendingConsent
      store.recordConsent(callerId, { kind: old.kind, status: 'unanswered', reason: 'replaced' })
      if (old.sourceText) state.declinedTexts.push(old.sourceText)
    }
    state.pendingConsent = { ...candidate, askedAt: new Date(now()).toISOString() }
    return state.pendingConsent
  }

  function resolveConsentTurn({ callerId, state, pending, status, lang }) {
    state.pendingConsent = null
    if (status === 'granted') {
      store.recordConsent(callerId, { kind: pending.kind, status: 'granted' })
      if (pending.kind === 'promise') {
        const row = store.savePromise(callerId, { text: pending.text, due_on: pending.due_on || null, consent: 'granted' })
        store.addObservation(callerId, lang === 'en' ? `made a promise: ${pending.text}` : `약속을 했다: ${pending.text}`)
        state.promiseMade = true
        // v3 · R-1: only what the caller said yes to enters the spoken ledger.
        store.addLedgerMemory(callerId, { kind: 'promise', text: pending.text, lang, promiseId: row?.id || null })
        const item = { kind: 'promise', text: pending.text, sourceText: pending.sourceText || null, promiseId: row?.id || null }
        state.lastMemory = item
        state.memoryStack.push(item)
        return {
          reply: consentReply('granted', 'promise', lang),
          toolCalls: ['save_promise'],
          savedPromise: { text: pending.text, due_on: pending.due_on || null },
          consent: { status: 'granted', kind: 'promise', text: pending.text },
        }
      }
      store.addObservation(callerId, pending.text)
      store.addLedgerMemory(callerId, { kind: 'observation', text: pending.text, lang })
      const item = { kind: 'observation', text: pending.text, sourceText: pending.sourceText || null }
      state.lastMemory = item
      state.memoryStack.push(item)
      return {
        reply: consentReply('granted', 'observation', lang),
        toolCalls: ['save_observation'],
        consent: { status: 'granted', kind: 'observation', text: pending.text },
      }
    }
    // session_only | denied: nothing is stored and the source sentence stays out of summaries.
    store.recordConsent(callerId, { kind: pending.kind, status })
    if (pending.sourceText) state.declinedTexts.push(pending.sourceText)
    return {
      reply: consentReply(status, pending.kind, lang),
      toolCalls: [],
      consent: { status, kind: pending.kind },
    }
  }

  function handleMemoryControl({ callerId, state, text, lang }) {
    const raw = String(text || '').trim()
    if (!raw) return null

    // 1) Forget / withdraw — always checked first.
    const scope = classifyForget(raw)
    if (scope === 'all') {
      const res = store.forgetCaller(callerId)
      state.pendingConsent = null
      state.pendingCallback = null
      state.awaitingCallbackAnswer = false
      state.scheduledId = null
      state.ledgerOpenUntil = 0
      state.lastMemory = null
      state.memoryStack = []
      state.promiseMade = false
      state.declinedTexts = []
      histories.set(callerId, []) // wipe the in-call transcript too
      state.controlTexts.push(raw)
      return {
        reply: forgetReply('all', lang),
        toolCalls: ['forget_caller'],
        forgotten: { ...res, scope: 'all' },
        consent: { status: 'forgotten', kind: 'all' },
        ledger: { count: 0 },
      }
    }
    if (scope === 'last') {
      state.controlTexts.push(raw)
      state.ledgerOpenUntil = 0
      if (state.pendingConsent) {
        const pending = state.pendingConsent
        state.pendingConsent = null
        store.recordConsent(callerId, { kind: pending.kind, status: 'revoked' })
        if (pending.sourceText) state.declinedTexts.push(pending.sourceText)
        return {
          reply: forgetReply('last', lang),
          toolCalls: ['forget_pending'],
          forgotten: { forgotten: true, revokedPending: true, forgottenTexts: [] },
          consent: { status: 'revoked', kind: pending.kind },
        }
      }
      // The last granted memory of this call (with its original sentence), else the latest stored one.
      const target = state.memoryStack.length ? state.memoryStack.pop() : state.lastMemory
      const res = target
        ? store.forget(callerId, { kind: target.kind, text: target.text, sourceText: target.sourceText, promiseId: target.promiseId })
        : store.forgetLatest(callerId)
      scrubHistory(callerId, res.forgottenTexts || [])
      state.lastMemory = state.memoryStack.at(-1) || null
      state.promiseMade = Boolean(store.getOpenPromise(callerId))
      return {
        reply: forgetReply('last', lang),
        toolCalls: ['forget_memory'],
        forgotten: { ...res, scope: 'last' },
        consent: { status: 'forgotten', kind: 'memory' },
      }
    }

    // 2) v3 · "그만 전화해 줘" — permanent opt-out, cancels any scheduled callback.
    if (classifyCallbackOptOut(raw)) {
      store.setTrait(callerId, 'no_outbound', true)
      state.controlTexts.push(raw)
      const canceled = store.cancelScheduledForCaller(callerId, { reason: 'opted_out' })
      const hadPending = Boolean(state.pendingCallback)
      state.pendingCallback = null
      state.awaitingCallbackAnswer = false
      state.ledgerOpenUntil = 0
      if (hadPending) store.recordConsent(callerId, { kind: 'callback', status: 'revoked' })
      return {
        reply: callbackOptOut(lang),
        toolCalls: ['set_no_outbound'],
        consent: { status: 'granted', kind: 'callback_opt_out' },
        canceledCallbacks: canceled,
      }
    }

    // 3) v3 · the answer to a pending callback contract: only '네' schedules anything.
    if (state.pendingCallback) {
      const answer = classifyConsent(raw)
      if (answer) {
        state.controlTexts.push(raw)
        const pending = state.pendingCallback
        state.pendingCallback = null
        if (answer === 'granted') {
          const sched = store.scheduleCallback(callerId, {
            dueAt: pending.dueAt,
            tz: pending.tz || tz,
            whenLabel: pending.whenLabel,
            question: pending.question,
            questionEn: pending.questionEn,
            lang,
            adjustedFrom: pending.adjusted ? 'quiet_hours' : null,
          })
          if (!sched.ok) {
            store.recordConsent(callerId, { kind: 'callback', status: 'denied', reason: sched.error })
            return {
              reply: callbackOptOut(lang),
              toolCalls: ['set_no_outbound'],
              consent: { status: 'granted', kind: 'callback_opt_out' },
            }
          }
          store.recordConsent(callerId, { kind: 'callback', status: 'granted' })
          return {
            reply: callbackConfirmed(pending.whenLabel, lang),
            toolCalls: ['schedule_callback'],
            scheduled: { id: sched.record.id, dueAt: sched.record.dueAt, whenLabel: pending.whenLabel, status: 'scheduled' },
            consent: { status: 'granted', kind: 'callback' },
          }
        }
        store.recordConsent(callerId, { kind: 'callback', status: answer })
        return { reply: callbackDeclined(lang), toolCalls: [], consent: { status: answer, kind: 'callback' } }
      }
      // Not an answer: the contract lapses and nothing is scheduled (default: no call).
      store.recordConsent(callerId, { kind: 'callback', status: 'unanswered', reason: 'no_answer' })
      state.pendingCallback = null
    }

    // 4) An answer to the pending Memory Permission question.
    if (state.pendingConsent) {
      const answer = classifyConsent(raw)
      if (answer) {
        state.controlTexts.push(raw)
        return resolveConsentTurn({ callerId, state, pending: state.pendingConsent, status: answer, lang })
      }
      // Not an answer: the candidate lapses without being stored (privacy-safe default).
      const pending = state.pendingConsent
      state.pendingConsent = null
      store.recordConsent(callerId, { kind: pending.kind, status: 'unanswered', reason: 'no_answer' })
      if (pending.sourceText) state.declinedTexts.push(pending.sourceText)
    }

    // 5) v3 · R-1 Spoken Consent Ledger — read back by number, delete by number.
    const led = classifyLedger(raw)
    if (led?.intent === 'read') {
      const items = store.listLedger(callerId, { limit: 5 })
      state.controlTexts.push(raw)
      state.ledgerOpenUntil = now().getTime() + 15_000
      return { reply: ledgerSpeech(items, lang), toolCalls: ['read_memory_ledger'], ledger: { count: items.length } }
    }
    if (led?.intent === 'forget_index') {
      const res = store.forgetLedgerIndex(callerId, led.index)
      state.controlTexts.push(raw)
      state.ledgerOpenUntil = 0
      if (!res.ok) {
        return { reply: ledgerNoSuch(led.index, res.count, lang), toolCalls: [], ledger: { count: res.count } }
      }
      scrubHistory(callerId, res.forgetResult?.forgottenTexts || [])
      state.memoryStack = (state.memoryStack || []).filter((m) => m.text !== res.removed.text)
      state.lastMemory = state.memoryStack.at(-1) || null
      state.promiseMade = Boolean(store.getOpenPromise(callerId))
      return {
        reply: ledgerDeleted(led.index, res.left, lang),
        toolCalls: ['forget_memory'],
        forgotten: { ...res.forgetResult, scope: 'index', index: led.index },
        ledger: { count: res.left },
      }
    }

    // 6) v3 · R-2 Promise Callback — contract first, schedule only after '네'.
    const cb = detectCallbackRequest(raw, now(), tz)
    if (cb) {
      state.controlTexts.push(raw)
      state.ledgerOpenUntil = 0
      if (!cb.ok) return { reply: callbackAskTime(lang), toolCalls: [] }
      const question = extractCallbackQuestion(raw, lang)
      const questionEn = extractCallbackQuestion(raw, 'en')
      if (state.pendingCallback) store.recordConsent(callerId, { kind: 'callback', status: 'unanswered', reason: 'replaced' })
      state.pendingCallback = {
        dueAt: cb.dueAt.toISOString(),
        tz: cb.tz || tz,
        whenLabel: cb.whenLabel,
        question,
        questionEn,
        adjusted: Boolean(cb.adjusted),
        adjustedFrom: cb.adjustedFrom || null,
      }
      return {
        reply: callbackContract({ whenLabel: cb.whenLabel, question, questionEn, lang, adjusted: cb.adjusted }),
        toolCalls: ['request_callback_consent'],
        consent: { status: 'pending', kind: 'callback', dueAt: cb.dueAt.toISOString() },
      }
    }

    // 7) v3 · the first real utterance on an outbound call answers its check-in question.
    if (state.awaitingCallbackAnswer) {
      state.awaitingCallbackAnswer = false
      state.controlTexts.push(raw)
      const outcome = classifyCallbackOutcome(raw)
      const rec = state.scheduledId ? store.getScheduled(state.scheduledId) : null
      if (rec) store.updateScheduled(rec.id, { status: 'completed', outcome, completedAt: new Date(now()).toISOString() })
      state.scheduledId = null
      const reply = outcome === 'did' ? callbackDid(lang) : outcome === 'didnt' ? callbackDidnt(lang) : callbackUnknown(lang)
      return { reply, toolCalls: ['callback_outcome'], callbackOutcome: outcome }
    }
    return null
  }

  // ---- opening line -------------------------------------------------------
  function openCall({ callerId, lang, scheduledId = '' }) {
    const memory = store.getMemory(callerId)
    const traitLang = memory.traits?.language === 'en' ? 'en' : memory.traits?.language === 'ko' ? 'ko' : null
    // v3 · an outbound call made for a Promise Callback opens with the promise.
    let rec = scheduledId ? store.getScheduled(scheduledId) : null
    if (rec && rec.callerId !== callerId) rec = null
    const activeRec = rec && (rec.status === 'scheduled' || rec.status === 'calling') ? rec : null
    if (activeRec && activeRec.status === 'scheduled') store.updateScheduled(activeRec.id, { status: 'calling' })
    // An explicit English request or an English profile wins; otherwise Korean.
    const effectiveLang = lang === 'en' || traitLang === 'en' || activeRec?.lang === 'en' ? 'en' : 'ko'
    const promise = store.getOpenPromise(callerId)
    let text
    let greetingPromised = false
    if (activeRec) {
      text = callbackGreeting(activeRec, effectiveLang)
    } else if (promise) {
      store.markPromiseAsked(promise.id)
      text = promiseGreeting(promise.text, effectiveLang)
      greetingPromised = true
      store.addObservation(
        callerId,
        effectiveLang === 'en' ? `asked again about last promise (${promise.text})` : `지난 약속(${promise.text})을 다시 물어봤다`,
      )
    } else if (memory.observations.length > 0) {
      const detail = memory.observations[memory.observations.length - 1]
      text = recallGreeting(detail, effectiveLang)
    } else {
      text = GREETING[effectiveLang]
    }
    histories.set(callerId, [{ role: 'assistant', content: text }])
    const state = ensureState(callerId, effectiveLang)
    state.lang = effectiveLang
    state.promiseMade = false
    state.greetingPromised = greetingPromised
    state.pendingConsent = null
    state.pendingCallback = null
    state.lastMemory = null
    state.memoryStack = []
    state.declinedTexts = []
    state.controlTexts = []
    state.ledgerOpenUntil = 0
    state.scheduledId = activeRec ? activeRec.id : null
    state.awaitingCallbackAnswer = Boolean(activeRec)
    callState.set(callerId, state)
    const call = store.startCall(callerId)
    return {
      text,
      lang: effectiveLang,
      callNumber: call?.callNumber || 1,
      profileLang: traitLang,
    }
  }

  // ---- local rule-based reply --------------------------------------------
  function localRespond({ callerId, text, lang }) {
    const s = String(text || '')
    const memory = store.getMemory(callerId)
    const state = ensureState(callerId, lang)
    const userTurns = history(callerId).filter((m) => m.role === 'user').length + 1

    // 1. Song request
    if (/(노래|신청곡|듣고\s*싶|틀어|song|music|play\s|듣게)/i.test(s)) {
      const mood = detectMood(s)
      const clip = clips?.pick?.(mood, lang) ?? null
      if (clip) {
        const reply =
          lang === 'en'
            ? `${clip.dj_line} Tonight's request: ${clip.title}.`
            : `${clip.dj_line} 오늘 밤의 신청곡, ${clip.title}입니다.`
        store.addObservation(callerId, lang === 'en' ? `requested an ${mood} song` : `${mood} 분위기의 노래를 신청했다`)
        return {
          reply,
          play: { source: clipUrl(clip), title: clip.title, dj_line: clip.dj_line, mood: clip.mood },
          toolCalls: ['play_song_clip'],
        }
      }
      return { reply: lang === 'en' ? 'The record is hiding tonight — ask me again in a moment.' : '오늘은 레코드가 좀 숨어 있네요. 조금 있다가 다시 신청해 주세요.', toolCalls: [] }
    }

    // 2. Promise — held, never saved before the caller says yes (Memory Permission)
    if (/(약속|할게요|할게|하겠습니다|하겠어요|해볼게|해\s*볼게|먹을게|갈게요|볼게요|걸을게|잘게|i will|i'll|i'm going to|promise)/i.test(s) && !/\?$/.test(s.trim())) {
      const promiseText = extractPromise(s)
      if (promiseText) {
        const due = detectDueOn(s, now())
        setPendingCandidate(callerId, state, { kind: 'promise', text: promiseText, due_on: due, sourceText: s.trim() })
        return {
          reply: memoryQuestion('promise', promiseText, lang),
          toolCalls: [],
          consent: { status: 'pending', kind: 'promise', text: promiseText },
        }
      }
    }

    // 3. Memory question
    if (/(기억|지난번|저번|remember|last time)/i.test(s)) {
      const obs = memory.observations[memory.observations.length - 1]
      const summary = memory.summaries[memory.summaries.length - 1]
      const detail = obs || summary
      const reply = detail
        ? `${recallLine(detail, lang)} ${lang === 'en' ? 'How are you tonight?' : '오늘은 좀 어떠세요?'}`
        : lang === 'en'
          ? "This is our first call together — tell me how your day was."
          : '오늘은 처음 통화네요. 오늘 하루는 어땠어요?'
      return { reply, toolCalls: [] }
    }

    // 4. Rough day — the observation is a candidate until the caller agrees to keep it
    if (/(힘들|우울|지쳤|피곤|tired|rough|hard|exhaust|슬퍼|sad)/i.test(s)) {
      const day = s.match(/(월|화|수|목|금|토|일)요일/)
      const dayEn = s.match(/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i)
      const obs =
        lang === 'en'
          ? dayEn
            ? `${capitalise(dayEn[1].toLowerCase())} was rough`
            : 'had a hard day'
          : day
            ? `${day[1]}요일이 힘들었다`
            : '힘든 하루를 보냈다'
      setPendingCandidate(callerId, state, { kind: 'observation', text: obs, due_on: null, sourceText: s.trim() })
      return {
        reply: memoryQuestion('observation', obs, lang),
        toolCalls: [],
        consent: { status: 'pending', kind: 'observation', text: obs },
      }
    }

    // 5. Greeting / ritual progression
    if (/(안녕|여보세요|반가|하이|hello|^hi\b|good evening)/i.test(s) || userTurns === 1) {
      const reply =
        lang === 'en'
          ? 'Good to hear you. How was your day today?'
          : '반가워요. 오늘 하루는 어땠어요?'
      return { reply, toolCalls: [] }
    }

    if (userTurns === 2) {
      return {
        reply: lang === 'en' ? 'I see. What kind of song would you like to hear tonight?' : '그렇군요. 오늘은 어떤 노래가 듣고 싶으세요?',
        toolCalls: [],
      }
    }

    if (!state.promiseMade && !state.greetingPromised) {
      const reply =
        lang === 'en'
          ? 'Before you go — is there one small promise you could make to yourself this week?'
          : '마무리하기 전에, 이번 주에 스스로에게 해줄 작은 약속 하나 있어요?'
      return { reply, toolCalls: [] }
    }

    const reply =
      lang === 'en'
        ? 'I hear you. Tonight the station stays on for you.'
        : '그렇군요. 오늘 밤도 하루는 여기 있을게요.'
    return { reply, toolCalls: [] }
  }

  // ---- LLM streaming with tools ------------------------------------------
  async function* streamLlm({ callerId, text, lang, signal }) {
    const memory = store.getMemory(callerId)
    const promise = store.getOpenPromise(callerId)
    const system = buildSystemPrompt({
      memoryContext: formatMemory(memory),
      profileTraits: JSON.stringify(memory.traits || {}),
      savedPromise: promise ? JSON.stringify({ text: promise.text, due_on: promise.due_on }) : '',
    })
    const messages = [
      { role: 'system', content: system },
      ...history(callerId).map((m) => ({ role: m.role, content: m.content })),
      { role: 'user', content: text },
    ]

    const toolCallsUsed = []
    for (let round = 0; round < 3; round++) {
      let done = null
      for await (const ev of llm.streamChat({ messages, tools: HARU_TOOLS, signal })) {
        if (ev.type === 'text') yield { type: 'text', token: ev.token }
        else if (ev.type === 'done') done = ev
      }
      if (!done || done.toolCalls.length === 0) break

      messages.push({
        role: 'assistant',
        content: done.text || null,
        tool_calls: done.toolCalls.map((tc) => ({
          id: tc.id || `call_${round}_${tc.function.name}`,
          type: 'function',
          function: { name: tc.function.name, arguments: tc.function.arguments || '{}' },
        })),
      })

      for (const tc of done.toolCalls) {
        const name = tc.function.name
        let args = {}
        try {
          args = JSON.parse(tc.function.arguments || '{}')
        } catch {
          args = {}
        }
        const toolCallId = tc.id || `call_${round}_${name}`
        if (name === 'play_song_clip') {
          const clip = clips?.pick?.(args.mood || 'quiet', lang) ?? null
          if (clip) {
            toolCallsUsed.push('play_song_clip')
            store.addObservation(callerId, `${clip.mood} 분위기의 노래를 신청했다`)
            messages.push({
              role: 'tool',
              tool_call_id: toolCallId,
              content: JSON.stringify({ title: clip.title, dj_line: clip.dj_line, clip_url: clipUrl(clip) }),
            })
            yield { type: 'play', source: clipUrl(clip), title: clip.title, mood: clip.mood }
          } else {
            messages.push({ role: 'tool', tool_call_id: toolCallId, content: JSON.stringify({ error: 'no_clip' }) })
          }
        } else if (name === 'save_promise') {
          // Memory Permission: the app holds the promise and asks the caller — it
          // is written only after they say yes (handled deterministically in stream()).
          const promiseText = String(args.text || '').trim()
          if (promiseText) {
            const due = args.due_on || detectDueOn(text, now())
            const state = ensureState(callerId, lang)
            setPendingCandidate(callerId, state, { kind: 'promise', text: promiseText, due_on: due, sourceText: String(text || '').trim() })
            toolCallsUsed.push('request_memory_consent')
            messages.push({
              role: 'tool',
              tool_call_id: toolCallId,
              content: JSON.stringify({
                saved: false,
                consent: 'pending',
                question: memoryQuestion('promise', promiseText, lang),
                note: 'Not saved yet. Ask the caller for permission with this question (or closely in your own words). It is saved only if they say yes.',
              }),
            })
          } else {
            messages.push({ role: 'tool', tool_call_id: toolCallId, content: JSON.stringify({ saved: false }) })
          }
        } else {
          messages.push({ role: 'tool', tool_call_id: toolCallId, content: JSON.stringify({ error: 'unknown_tool' }) })
        }
      }
    }
    if (toolCallsUsed.length) yield { type: 'meta', toolCalls: toolCallsUsed }
  }

  // ---- public API ---------------------------------------------------------
  return {
    openCall,

    async *stream({ callerId, text, lang, signal }) {
      const state = ensureState(callerId, lang)

      // Per-utterance Korean/English auto-detection. A confident detection wins
      // over the session's current language; numbers/punct/silence keep it.
      const detection = analyzeLanguage(text)
      const previousLang = state.lang || (lang === 'en' ? 'en' : 'ko')
      const effectiveLang = detection.lang || previousLang
      const changed = Boolean(detection.lang) && detection.lang !== previousLang
      if (changed) {
        state.lang = effectiveLang
        callState.set(callerId, state)
      }
      if (detection.lang) {
        // Remember the language as a profile trait so the next call's greeting
        // and the TwiML <ConversationRelay language> follow the caller.
        if (store.getMemory(callerId).traits?.language !== effectiveLang) {
          store.setTrait(callerId, 'language', effectiveLang)
        }
        yield {
          type: 'language',
          lang: effectiveLang,
          previousLang,
          changed,
          detection: {
            lang: detection.lang,
            ko: detection.koScore,
            en: detection.enScore,
            koShare: Math.round(detection.koShare * 100) / 100,
            enShare: Math.round(detection.enShare * 100) / 100,
            hangulSyllables: detection.hangulSyllables,
            latinLetters: detection.latinLetters,
            text: String(text || '').trim().slice(0, 60),
          },
        }
      }
      pushHistory(callerId, 'user', text)

      // Memory Permission answers and forget requests are handled here, before
      // any LLM or local reply, so the rule is the same in both modes.
      const control = handleMemoryControl({ callerId, state, text, lang: effectiveLang })
      if (control) {
        for (const token of tokenizeText(control.reply)) yield { type: 'text', token }
        pushHistory(callerId, 'assistant', control.reply)
        yield {
          type: 'meta',
          toolCalls: control.toolCalls || [],
          ...(control.savedPromise ? { savedPromise: control.savedPromise } : {}),
          ...(control.consent ? { consent: control.consent } : {}),
          ...(control.forgotten ? { forgotten: control.forgotten } : {}),
          ...(control.ledger ? { ledger: control.ledger } : {}),
          ...(control.scheduled ? { scheduled: control.scheduled } : {}),
          ...(control.callbackOutcome ? { callbackOutcome: control.callbackOutcome } : {}),
          ...(control.canceledCallbacks != null ? { canceledCallbacks: control.canceledCallbacks } : {}),
        }
        return
      }

      let fallback = null
      if (useLlm()) {
        try {
          let spoken = ''
          for await (const ev of streamLlm({ callerId, text, lang: effectiveLang, signal })) {
            if (ev.type === 'text') spoken += ev.token
            yield ev
          }
          if (spoken.trim()) pushHistory(callerId, 'assistant', spoken)
          return
        } catch (err) {
          if (signal?.aborted) return
          logger.error?.('llm_error', { message: err?.message, status: err?.status })
          fallback = 'local_after_llm_error'
        }
      }

      const out = localRespond({ callerId, text, lang: effectiveLang })
      for (const token of tokenizeText(out.reply)) yield { type: 'text', token }
      if (out.play) yield { type: 'play', ...out.play }
      pushHistory(callerId, 'assistant', out.reply)
      if (out.toolCalls?.length || out.savedPromise || fallback || out.consent) {
        yield {
          type: 'meta',
          toolCalls: out.toolCalls || [],
          savedPromise: out.savedPromise,
          ...(out.consent ? { consent: out.consent } : {}),
          ...(fallback ? { fallback } : {}),
        }
      }
    },

    dtmf({ callerId, digit, lang }) {
      const state = callState.get(callerId)
      const effectiveLang = lang === 'en' ? 'en' : state?.lang || 'ko'
      const d = String(digit ?? '')
      // While Haru is waiting for a Memory Permission answer: 1 = yes · 2 = just for tonight · 3 = no.
      if (state?.pendingConsent && CONSENT_DTMF[d]) {
        state.controlTexts?.push(`[dtmf ${d}]`)
        const out = resolveConsentTurn({ callerId, state, pending: state.pendingConsent, status: CONSENT_DTMF[d], lang: effectiveLang })
        pushHistory(callerId, 'user', `[dtmf ${d}]`)
        pushHistory(callerId, 'assistant', out.reply)
        return { text: out.reply, consent: out.consent }
      }
      // v3 · R-1: right after Haru read the ledger (15 s window), 1–5 deletes that item.
      if (state?.ledgerOpenUntil && now().getTime() < state.ledgerOpenUntil && /^[1-5]$/.test(d)) {
        state.controlTexts?.push(`[dtmf ${d}]`)
        state.ledgerOpenUntil = 0
        const res = store.forgetLedgerIndex(callerId, Number(d))
        if (!res.ok) {
          const noSuch = ledgerNoSuch(Number(d), res.count, effectiveLang)
          pushHistory(callerId, 'user', `[dtmf ${d}]`)
          pushHistory(callerId, 'assistant', noSuch)
          return { text: noSuch, ledger: { count: res.count } }
        }
        scrubHistory(callerId, res.forgetResult?.forgottenTexts || [])
        state.memoryStack = (state.memoryStack || []).filter((m) => m.text !== res.removed.text)
        state.lastMemory = state.memoryStack.at(-1) || null
        state.promiseMade = Boolean(store.getOpenPromise(callerId))
        const deleted = ledgerDeleted(Number(d), res.left, effectiveLang)
        pushHistory(callerId, 'user', `[dtmf ${d}]`)
        pushHistory(callerId, 'assistant', deleted)
        return { text: deleted, ledger: { count: res.left } }
      }
      const text = dtmfAnswer(d, effectiveLang)
      if (!text) return { text: '' }
      pushHistory(callerId, 'assistant', text)
      return { text }
    },

    recovery({ stage, lang, keyword }) {
      return recoveryLine(stage, { lang, keyword })
    },

    confirmAck(lang) {
      return CONFIRM_ACK[lang === 'en' ? 'en' : 'ko']
    },

    /** Call time safety cap copy: soft wrap-up line or the warm close + end. */
    callCap({ kind = 'soft', lang = 'ko' } = {}) {
      return callCapLine(kind, lang)
    },

    /** The held memory candidate waiting for the caller's answer (if any). */
    getPendingConsent(callerId) {
      const state = callState.get(callerId)
      if (!state) return null
      if (state.pendingConsent) return state.pendingConsent
      if (state.pendingCallback) return { kind: 'callback', ...state.pendingCallback }
      if (state.awaitingCallbackAnswer) return { kind: 'callback_answer' }
      return null
    },

    /** Called when the call ends: summarise into memory and close the call log. */
    endCall(callerId, { save = true } = {}) {
      const h = histories.get(callerId) || []
      const state = callState.get(callerId)
      // No answer to a Memory Permission question = not stored (privacy-safe default).
      if (save && state?.pendingConsent) {
        store.recordConsent(callerId, { kind: state.pendingConsent.kind, status: 'unanswered', reason: 'no_answer' })
        if (state.pendingConsent.sourceText) state.declinedTexts.push(state.pendingConsent.sourceText)
        state.pendingConsent = null
      }
      if (save && state?.pendingCallback) {
        // No '네' before hang-up = no call is scheduled.
        store.recordConsent(callerId, { kind: 'callback', status: 'unanswered', reason: 'no_answer' })
        state.pendingCallback = null
      }
      const declined = state?.declinedTexts || []
      const control = state?.controlTexts || []
      const userTexts = h
        .filter((m) => m.role === 'user')
        .map((m) => m.content.replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .filter((t) => t !== '(forgotten)')
        .filter((t) => !declined.some((d) => d && (t === d || t.includes(d))))
        .filter((t) => !control.includes(t))
      const promises = store.listPromises({ callerId, limit: 1 })
      const livePromise = promises[0] && promises[0].text ? promises[0] : null
      const isEn = state?.lang === 'en'
      if (save) {
        let summary = ''
        if (userTexts.length > 0) {
          summary = isEn ? `Call: ${userTexts.join(' / ').slice(0, 140)}` : `통화: ${userTexts.join(' / ').slice(0, 140)}`
          if (state?.promiseMade && livePromise) summary += isEn ? ` · Promise: ${livePromise.text}` : ` · 약속: ${livePromise.text}`
          store.addSummary(callerId, summary)
        }
        store.endLatestCall(callerId, summary)
      }
      histories.delete(callerId)
      callState.delete(callerId)
    },

    /** Snapshot for the live simulator HUD (memory, promises, consent, call state). */
    getHudData(callerId) {
      const memory = store.getMemory(callerId)
      const state = callState.get(callerId) || null
      const promises = store.listPromises({ callerId, limit: 6 }).map((p) => ({
        id: p.id,
        text: p.text,
        due_on: p.due_on,
        status: p.status,
        consent: p.consent || null,
        created_at: p.created_at,
        asked_at: p.asked_at,
        forgotten_at: p.forgotten_at || null,
      }))
      const pending = state?.pendingConsent || null
      return {
        memory: {
          traits: memory.traits || {},
          observations: memory.observations || [],
          summaries: memory.summaries || [],
          callCount: memory.callCount || 0,
          lastCallAt: memory.lastCallAt || null,
        },
        promises,
        openPromise: promises.find((p) => p.status === 'open') || null,
        pendingConsent: pending ? { kind: pending.kind, text: pending.text, due_on: pending.due_on || null, askedAt: pending.askedAt || null } : null,
        consents: store.listConsents(callerId, { limit: 10 }),
        ledger: store.listLedger(callerId, { limit: 20 }).map((row, i) => ({ ...row, index: i + 1 })),
        scheduled: store
          .listScheduled({ callerId })
          .filter((r) => r.status === 'scheduled' || r.status === 'calling')
          .map((r) => ({ id: r.id, dueAt: r.dueAt, whenLabel: r.whenLabel, question: r.question, status: r.status, attempts: r.attempts, maxAttempts: r.maxAttempts })),
        call: state
          ? {
              lang: state.lang,
              promiseMade: Boolean(state.promiseMade),
              greetingPromised: Boolean(state.greetingPromised),
              pendingConsent: Boolean(pending),
              lastMemory: state.lastMemory || null,
            }
          : null,
      }
    },

    getHistory(callerId) {
      return [...history(callerId)]
    },

    getCallState(callerId) {
      return callState.get(callerId) || null
    },
  }
}
