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
