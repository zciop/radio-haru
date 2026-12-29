// Radio Haru — Memory Permission consent & forget intent classification.
//
// Haru asks before she keeps a memory ("이거 기억해 둘까요? 다음에 물어봐도 돼요?").
// The caller answers in one of three ways:
//
//   granted       "네" / "응" / "기억해 줘" / "yes"          -> saved
//   session_only  "오늘만" / "그냥 여기까지" / "just for tonight" -> NOT saved
//   denied        "아니요" / "됐어" / "no"                   -> NOT saved
//
// No answer (silence, a different sentence, hang-up) is the privacy-safe
// default: the candidate is NOT stored (session_only).
//
// "잊어 주세요" / "forget that" withdraws a pending candidate or deletes the
// last memory; "다 잊어 줘" / "forget everything" wipes the caller.
//
// Conversation Relay gives us plain text (no intent labels), so — like
// recovery.mjs — this is a small, testable rule classifier over the normalized
// transcript.
import { normalize } from './recovery.mjs'

const SESSION_ONLY = [
  /(^|\s)오늘만(\s|$)/,
  /오늘만\s*(기억|얘기|이야기|말|남기|남길|해|할|해요|둘|두)/,
  /(그냥|그럼)\s*여기까지/,
  /여기까지\s*(할게|할래|해|해요|하자|하죠)/,
  /\bjust for tonight\b/,
  /\bjust tonight\b/,
  /\btonight only\b/,
  /\bonly tonight\b/,
  /\bfor tonight only\b/,
  /\bjust for today\b/,
  /\bjust this once\b/,
]

const DENIED = [
  /^(아니|아니요|아니야|아냐|아뇨|됐어|됐어요|됐습니다|안돼|안 돼|안돼요|안 돼요|싫어|싫어요|하지마|하지 마|하지 마세요|그만)(\s|$)/,
  /^(no|nope|nah|don t|dont|do not|never mind|no thanks|no thank you)$/,
  /^(no|nope|nah)\b/,
  /\b(no thanks|no thank you)\b/,
]

const GRANTED = [
  /^(네|예|응|그래|좋아|좋아요)(\s|$)/,
  /기억해\s*(줘|줘요|주세요|둬|둬요|두세요|놔|놔요|둘게요|줄게요|둘까|두자)/,
  /기억해줘/,
  /(저장|적어)\s*(해|해요|해줘|해 줘|해 주세요|둬|둬요|주세요|놔)/,
  /\bremember (it|that|this)\b/,
  /^remember$/,
  /\byes\b/,
  /\byeah\b/,
  /\byep\b/,
  /\byup\b/,
  /\bsure\b/,
  /\bok(ay)?\b/,
  /\bplease do\b/,
  /\bgo ahead\b/,
  /\bsave (it|that)\b/,
  /\bkeep (it|that)\b/,
  /\bof course\b/,
]

const FORGET_ALL = [
  /(^|\s)(다|전부|모두|전체)\s*(잊어|잊어줘|잊어줘요|잊어주세요|잊어버려|잊어버려줘|지워|지워줘|지워줘요|지워주세요|지워버려|삭제해|삭제해줘|삭제해주세요|없애|없애줘)(\s|$)/,
  /(다|전부|모두)\s*지워/,
  /(기억|기록|정보|내\s*이야기)\s*(다|전부|모두)\s*(지워|잊어|삭제)/,
  /\bforget everything\b/,
  /\bforget all( of (it|me))?\b/,
  /\b(erase|delete|wipe|clear) (everything|all of it|it all)\b/,
  /\bforget me\b/,
]

const FORGET_LAST = [
  /^(잊어|잊어줘|잊어줘요|잊어주세요|잊어버려|잊어버려줘|잊어버려주세요|지워|지워줘|지워줘요|지워주세요|지워버려|지워버려줘|삭제해|삭제해줘|삭제해주세요|삭제|없애|없애줘|없애주세요)(\s|$)/,
  /(^|\s)(잊어줘|잊어줘요|잊어주세요|잊어버려|잊어버려줘|잊어버려주세요)(\s|$)/,
  /(^|\s)(지워줘|지워줘요|지워주세요|지워버려)(\s|$)/,
  /(그거|그것|그\s*말|그말|그\s*얘기|그\s*이야기|방금|아까|지난번|그\s*약속|그\s*기억|기억|약속|내용)\s*(은|는|를|을|도|좀|다)?\s*(잊어|잊어줘|잊어줘요|잊어주세요|지워|지워줘|지워줘요|지워주세요|삭제|삭제해|삭제해줘|없애|없애줘)/,
  /(거|것)\s*(잊어|지워|삭제)/,
  /\bforget (that|this|it|what i said|my promise|the promise|about that|about it)\b/,
  /\b(delete|erase|remove) (that|this|it|my promise|the promise)\b/,
]

/**
 * Classify a caller's answer to Haru's Memory Permission question.
 * @param {string} text
 * @returns {'granted'|'session_only'|'denied'|null}
 */
export function classifyConsent(text) {
  const n = normalize(text)
  if (!n) return null
  if (SESSION_ONLY.some((re) => re.test(n))) return 'session_only'
  if (DENIED.some((re) => re.test(n))) return 'denied'
  if (GRANTED.some((re) => re.test(n))) return 'granted'
  return null
}

/**
 * Classify a forget request.
 *   'all'  -> "다 잊어 줘" / "forget everything"  (wipe the caller)
 *   'last' -> "잊어 주세요" / "forget that"       (withdraw pending / delete last)
 * @param {string} text
 * @returns {'all'|'last'|null}
 */
export function classifyForget(text) {
  const n = normalize(text)
  if (!n) return null
  if (FORGET_ALL.some((re) => re.test(n))) return 'all'
  if (FORGET_LAST.some((re) => re.test(n))) return 'last'
  return null
}

/** DTMF digits while Haru is waiting for a Memory Permission answer. */
export const CONSENT_DTMF = { 1: 'granted', 2: 'session_only', 3: 'denied' }

// ===========================================================================
// v3 · R-1 Spoken Consent Ledger — read it back / delete by number
// ===========================================================================
const LEDGER_READ = /(뭐|무엇|뭘|어떤\s*거)\s*(들을\s*수\s*있|기억하고\s*있|알고\s*있|기억해|기억나)|기억하고\s*(있는|있어|계신|있나)|기억\s*(목록|리스트|전부|다\s*말해|꺼내)|what\s+do\s+you\s+(remember|know|have|keep)|list\s+(your\s+)?memor|read\s+(me\s+)?(your\s+)?memor/i
const DELETE_VERB = /(지워|잊어|삭제|없애|delete|erase|forget|remove)/i

const ORDINAL_WORDS = {
  first: 1, '1st': 1, one: 1,
  second: 2, '2nd': 2, two: 2,
  third: 3, '3rd': 3, three: 3,
  fourth: 4, '4th': 4, four: 4,
  fifth: 5, '5th': 5, five: 5,
}

function extractOrdinal(n) {
  const ko = n.match(/(첫\s*번째|첫째|첫\s*번|두\s*번째|둘째|두\s*번|세\s*번째|셋째|세\s*번|네\s*번째|넷째|네\s*번|다섯\s*번째|다섯째|다섯\s*번|([1-9])\s*(?:번째|번))/)
  if (ko) {
    if (ko[2]) return Number(ko[2])
    const t = ko[1]
    if (/^첫/.test(t)) return 1
    if (/^(두|둘)/.test(t)) return 2
    if (/^(세|셋)/.test(t)) return 3
    if (/^(네|넷)/.test(t)) return 4
    if (/^다섯/.test(t)) return 5
  }
  const en = n.match(/\b(first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th)\b/) || n.match(/\bnumber\s+(one|two|three|four|five)\b/) || n.match(/\b(one|two|three|four|five)\b/)
  if (en) return ORDINAL_WORDS[en[1]] || null
  return null
}

/**
 * R-1: classify ledger read / numbered delete.
 *   { intent: 'read' } | { intent: 'forget_index', index: 1..9 } | null
 */
export function classifyLedger(text) {
  const n = normalize(text)
  if (!n) return null
  if (LEDGER_READ.test(n)) return { intent: 'read' }
  if (DELETE_VERB.test(n)) {
    const index = extractOrdinal(n)
    if (index) return { intent: 'forget_index', index }
  }
  return null
}

// ===========================================================================
// v3 · R-2 Promise Callback — time parsing, question, opt-out, outcome
// ===========================================================================
import { zonedParts, zonedTimeToUtc, isQuietHours, nextQuietEnd, formatWhenLabel, DEFAULT_TZ } from './schedule-time.mjs'

const CB_INTENT = /(전화|콜)\s*(해|줘|주세요|달라|걸어|부탁)|다시\s*걸어|call\s+me|phone\s+me|ring\s+me|call\s+back/i

const KO_NUMBERS = {
  한: 1, 하나: 1, 두: 2, 둘: 2, 세: 3, 셋: 3, 네: 4, 넷: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10,
  열한: 11, 열하나: 11, 열두: 12, 열둘: 12,
}
const EN_NUMBERS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
}
const KO_WEEKDAYS = { 일: 0, 월: 1, 화: 2, 수: 3, 목: 4, 금: 5, 토: 6 }
const EN_WEEKDAYS = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 }

/** '열한' → 11, '두' → 2, '10' → 10, else null. */
export function parseKoreanNumber(token) {
  const t = String(token ?? '').trim()
  if (!t) return null
  if (/^\d{1,2}$/.test(t)) return Number(t)
  return KO_NUMBERS[t] ?? null
}

function parseTime(raw) {
  const s = String(raw || '')
  const low = s.toLowerCase()

  // Relative: "3분 뒤", "in 3 minutes", "2시간 후"
  let m = s.match(/(\d{1,3})\s*분\s*(?:뒤|후|있다가|이따가|뒤에)/)
  if (m) return { relativeMs: Number(m[1]) * 60000 }
  m = s.match(/(\d{1,2})\s*시간\s*(?:뒤|후|있다가|이따가|뒤에)/)
  if (m) return { relativeMs: Number(m[1]) * 3600000 }
  m = low.match(/\bin\s+(\d{1,3})\s*(minute|minutes|min|hour|hours)\b/)
  if (m) return { relativeMs: Number(m[1]) * (m[2].startsWith('h') ? 3600000 : 60000) }

  // ---- day
  let day = null // { mode: 'today'|'tomorrow'|'afterTomorrow'|'weekday', weekday?, nextWeek? }
  const nextWeek = /다음\s*주|next\s+week/i.test(s)
  const wdKo = s.match(/(월|화|수|목|금|토|일)\s*요일/)
  const wdEn = low.match(/\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/)
  if (wdKo) day = { mode: 'weekday', weekday: KO_WEEKDAYS[wdKo[1]], nextWeek }
  else if (wdEn) day = { mode: 'weekday', weekday: EN_WEEKDAYS[wdEn[1]], nextWeek }
  else if (/모레/.test(s)) day = { mode: 'afterTomorrow' }
  else if (/내일|tomorrow/i.test(s)) day = { mode: 'tomorrow' }
  else if (/오늘|today/i.test(s)) day = { mode: 'today' }

  // ---- period + hour + minute
  let period = null // 'am' | 'pm' | 'night12' | 'sakyeok'
  const koPeriod = s.match(/(새벽|아침|오전|낮|점심|저녁|오후|밤)\s*(?=(?:\d{1,2}|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*시|\d{1,2}:\d{2})/)
  if (koPeriod) {
    const w = koPeriod[1]
    if (w === '새벽') period = 'sakyeok'
    else if (w === '아침' || w === '오전') period = 'am'
    else if (w === '밤') period = 'night12'
    else period = 'pm' // 오후, 저녁, 낮, 점심
  }

  let hour = null
  let minute = 0
  // 22시 30분 / 10시 반 / 8시
  m = s.match(/(\d{1,2})\s*시\s*(?:(\d{1,2})\s*분|(반))?/)
  if (m) {
    hour = Number(m[1])
    if (m[2]) minute = Number(m[2])
    else if (m[3]) minute = 30
  }
  // 22:30
  if (hour == null) {
    m = s.match(/(\d{1,2}):(\d{2})/)
    if (m) {
      hour = Number(m[1])
      minute = Number(m[2])
    }
  }
  // 열 시 / 열한 시 반 / 두 시 30분
  if (hour == null) {
    m = s.match(/(열한|열두|다섯|여섯|일곱|여덟|아홉|열|한|두|세|네)\s*시\s*(?:(\d{1,2})\s*분|(반))?/)
    if (m) {
      hour = KO_NUMBERS[m[1]]
      if (m[2]) minute = Number(m[2])
      else if (m[3]) minute = 30
    }
  }
  // English: "Friday at 10 pm", "at eight thirty"? -> digits with am/pm or implicit
  if (hour == null) {
    m = low.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)/)
    if (m) {
      hour = Number(m[1])
      minute = m[2] ? Number(m[2]) : 0
      period = m[3].startsWith('p') ? 'pm' : 'am'
    }
  }
  if (hour == null) {
    m = low.match(/\b(?:at|@)\s*(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/)
    if (m) {
      hour = EN_NUMBERS[m[1]]
      const after = low.slice(m.index + m[0].length)
      const ap = after.match(/^\s*(am|pm|a\.m\.|p\.m\.)/)
      if (ap) period = ap[1].startsWith('p') ? 'pm' : 'am'
    }
  }
  if (hour == null) {
    m = low.match(/(?:^|\s)(\d{1,2})\s*(am|pm|a\.m\.|p\.m\.)/)
    if (m) {
      hour = Number(m[1])
      period = m[2].startsWith('p') ? 'pm' : 'am'
    }
  }
  if (hour == null) return null
  if (hour > 23 || minute > 59) return null

  // Apply period to a 12-hour value.
  if (period === 'sakyeok') {
    if (hour === 12) hour = 0
  } else if (period === 'am') {
    if (hour === 12) hour = 0
  } else if (period === 'night12') {
    if (hour === 12) hour = 0
    else if (hour < 12) hour += 12
  } else if (period === 'pm') {
    if (hour < 12) hour += 12
  } else if (hour < 12) {
    // No period: natural spoken Korean "열 시" usually means evening on the night show.
    hour = hour < 8 ? hour : hour + 12
  }
  return { hour, minute, day }
}

/**
 * R-2: does the caller ask for a callback, and when?
 * @returns {null | {ok:false, needTime:true} | {ok:true, dueAt:Date, whenLabel:{ko,en}, adjusted:boolean, adjustedFrom?:string, tz:string}}
 */
export function detectCallbackRequest(text, now = new Date(), tz = DEFAULT_TZ) {
  const raw = String(text || '').trim()
  if (!raw) return null
  if (!CB_INTENT.test(raw)) return null
  const parsed = parseTime(raw)
  if (!parsed) return { ok: false, needTime: true }
  const nowDate = now instanceof Date ? now : new Date(now)
  if (parsed.relativeMs != null) {
    const due = new Date(nowDate.getTime() + parsed.relativeMs)
    const whenLabel = { ko: formatWhenLabel(due, tz, 'ko', { now: nowDate }), en: formatWhenLabel(due, tz, 'en', { now: nowDate }) }
    return { ok: true, dueAt: due, whenLabel, adjusted: false, tz }
  }
  const np = zonedParts(nowDate, tz)
  let offsetDays = 0
  let pastAdjustable = true
  if (parsed.day) {
    if (parsed.day.mode === 'tomorrow') { offsetDays = 1; pastAdjustable = false }
    else if (parsed.day.mode === 'afterTomorrow') { offsetDays = 2; pastAdjustable = false }
    else if (parsed.day.mode === 'today') offsetDays = 0
    else if (parsed.day.mode === 'weekday') {
      const diff = (parsed.day.weekday - np.weekday + 7) % 7
      offsetDays = parsed.day.nextWeek && diff === 0 ? 7 : diff
      if (parsed.day.nextWeek && diff === 0) offsetDays = 7
    }
  }
  let due = zonedTimeToUtc(np.y, np.mo, np.d + offsetDays, parsed.hour, parsed.minute, tz)
  if (pastAdjustable && due.getTime() <= nowDate.getTime() + 60000) {
    if (parsed.day?.mode === 'weekday') offsetDays += 7
    else offsetDays += 1
    due = zonedTimeToUtc(np.y, np.mo, np.d + offsetDays, parsed.hour, parsed.minute, tz)
  }
  let adjusted = false
  let adjustedFrom
  if (isQuietHours(due, tz)) {
    due = nextQuietEnd(due, tz)
    adjusted = true
    adjustedFrom = 'quiet_hours'
  }
  const whenLabel = { ko: formatWhenLabel(due, tz, 'ko', { now: nowDate }), en: formatWhenLabel(due, tz, 'en', { now: nowDate }) }
  return { ok: true, dueAt: due, whenLabel, adjusted, ...(adjusted ? { adjustedFrom } : {}), tz }
}

/** R-2: turn the caller's "…갔는지" clause into one warm check-in question. */
export function extractCallbackQuestion(text, lang = 'ko') {
  const s = String(text || '')
  if (lang === 'en') {
    if (/walk|walked|walking/i.test(s)) return 'Did you make your walk?'
    if (/medicine|meds|pill|vitamin/i.test(s)) return 'Did you take your medicine?'
    if (/sleep|slept/i.test(s)) return 'Did you sleep well?'
    const m = s.match(/\bif (?:i|you|she|he) ([a-z]+)/i)
    if (m) return `Did you ${m[1]}?`
    return 'How did it go?'
  }
  if (/(산책|걷기|걸음)/.test(s) && /(갔|걸었|다녀왔|나갔|했)/.test(s)) return '산책 다녀오셨어요?'
  if (/(약|영양제|비타민)/.test(s) && /(먹|드셨|챙겼|복용|챙기)/.test(s)) return '약 챙겨 드셨어요?'
  if (/(잠|잤|주무셨|잠들)/.test(s)) return '푹 주무셨어요?'
  const m = s.match(/([가-힣]{1,6}?)(?:했|하고)는지/)
  if (m) return `${m[1]} 하셨어요?`
  return '잘 지내셨어요?'
}

/** R-2 opt-out: "그만 전화해 줘" / "don't call me" (never triggered by a bare "그만"). */
export function classifyCallbackOptOut(text) {
  const n = normalize(text)
  if (!n) return null
  if (/(전화|콜|연락|call).{0,6}(그만|하지\s*마|하지마|하지\s*말|말아|말아줘|말아주세요|no more|stop|don\s*t|do not)/i.test(n)) return true
  if (/(그만|하지\s*마|하지마|no more).{0,6}(전화|콜|연락|call)/i.test(n)) return true
  if (/(don\s*t|do not|stop|no more)\s+(call|phone|ring)/i.test(n)) return true
  return null
}

/** R-2: the caller's answer to the callback's check-in question. */
export function classifyCallbackOutcome(text) {
  const n = normalize(text)
  if (!n) return 'unknown'
  if (/(못\s*갔|못\s*했|못\s*먹|못\s*잤|못\s*자|안\s*갔|안\s*했|안\s*먹|안\s*잤|안\s*자|아직|아니|didn\s*t|did not|didnt|couldn\s*t|forgot|까먹|no\b)/.test(n)) return 'didnt'
  if (/^(네|예|응|맞아|맞아요|yes|yeah|yep)$/.test(n)) return 'did'
  if (/(다녀왔|갔다\s*왔|갔어|했어|했어요|먹었|드셨|챙겼|잤|잤어|주무셨|지켰|i did|yes|done|walked|went)/.test(n)) return 'did'
  return 'unknown'
}
