// Radio Haru — time-zone aware scheduling helpers for Promise Callback (v3).
//
// Times are parsed and printed in the caller's local zone (HARU_TZ, default
// Asia/Seoul). The quiet-hours rule lives here: Haru never calls between
// 23:00 and 08:00 local time — a due time that lands there is moved to the
// next 08:00 and the contract says the moved time out loud.
//
// Zero dependencies (Intl only).

export const DEFAULT_TZ = 'Asia/Seoul'

const partsFmtCache = new Map()
function partsFormatter(tz) {
  if (!partsFmtCache.has(tz)) {
    partsFmtCache.set(
      tz,
      new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hour12: false,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }),
    )
  }
  return partsFmtCache.get(tz)
}

/** Calendar parts of `date` in `tz`. weekday: 0 = Sunday. */
export function zonedParts(date, tz = DEFAULT_TZ) {
  const d = date instanceof Date ? date : new Date(date)
  const out = {}
  for (const p of partsFormatter(tz).formatToParts(d)) {
    if (p.type !== 'literal') out[p.type] = p.value
  }
  const y = Number(out.year)
  const mo = Number(out.month)
  const day = Number(out.day)
  let h = Number(out.hour)
  if (h === 24) h = 0
  const mi = Number(out.minute)
  const sec = Number(out.second)
  const weekday = new Date(Date.UTC(y, mo - 1, day)).getUTCDay()
  const dateStr = `${y}-${String(mo).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  return { y, mo, d: day, h, mi, sec, weekday, dateStr }
}

/** Timezone offset in ms (east positive), measured at `date`. */
function tzOffsetMs(date, tz) {
  const p = zonedParts(date, tz)
  const asUtc = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.sec)
  return asUtc - Math.floor(date.getTime() / 1000) * 1000
}

/** Convert a wall-clock time in `tz` to a UTC Date (two-pass, DST-safe). */
export function zonedTimeToUtc(y, mo, d, h = 0, mi = 0, tz = DEFAULT_TZ) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, 0)
  const off1 = tzOffsetMs(new Date(guess), tz)
  let ts = guess - off1
  const off2 = tzOffsetMs(new Date(ts), tz)
  if (off2 !== off1) ts = guess - off2
  return new Date(ts)
}

/** Add n days to a Date, keeping the local wall-clock time. */
export function addDays(date, n, tz = DEFAULT_TZ) {
  const p = zonedParts(date, tz)
  return zonedTimeToUtc(p.y, p.mo, p.d + n, p.h, p.mi, tz)
}

/** Quiet hours: 23:00–08:00 local (end exclusive). */
export function isQuietHours(date, tz = DEFAULT_TZ, { start = 23, end = 8 } = {}) {
  const h = zonedParts(date, tz).h
  if (start > end) return h >= start || h < end
  return h >= start && h < end
}

/** Next 08:00 local after (or at the end of) a quiet-hours moment. */
export function nextQuietEnd(date, tz = DEFAULT_TZ, { end = 8 } = {}) {
  const p = zonedParts(date, tz)
  if (p.h >= end && p.h < 23) return new Date(date)
  const addDay = p.h >= 23 ? 1 : 0
  return zonedTimeToUtc(p.y, p.mo, p.d + addDay, end, 0, tz)
}

const KO_HOURS = ['', '한', '두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉', '열', '열한', '열두']
const EN_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const KO_DAYS = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일']

function koPeriod(h) {
  if (h < 5) return '새벽'
  if (h < 12) return '아침'
  if (h < 18) return '낮'
  if (h < 21) return '저녁'
  return '밤'
}

/**
 * Human label for a due time.
 *   ko: '금요일 밤 열 시' / '내일 아침 여덟 시' / '3분 뒤'
 *   en: 'Friday at 10 p.m.' / 'tomorrow at 8 a.m.' / 'in 3 minutes'
 */
export function formatWhenLabel(date, tz = DEFAULT_TZ, lang = 'ko', { now = null } = {}) {
  const d = date instanceof Date ? date : new Date(date)
  const p = zonedParts(d, tz)
  const en = lang === 'en'
  if (now) {
    const diffMs = d.getTime() - (now instanceof Date ? now.getTime() : now)
    if (diffMs > 0 && diffMs <= 30 * 60 * 1000) {
      const mins = Math.max(1, Math.round(diffMs / 60000))
      return en ? `in ${mins} minute${mins === 1 ? '' : 's'}` : `${mins}분 뒤`
    }
  }
  let dayKo = KO_DAYS[p.weekday]
  let dayEn = EN_DAYS[p.weekday]
  if (now) {
    const np = zonedParts(now instanceof Date ? now : new Date(now), tz)
    const todayUtc = Date.UTC(np.y, np.mo - 1, np.d)
    const dueUtc = Date.UTC(p.y, p.mo - 1, p.d)
    const diffDays = Math.round((dueUtc - todayUtc) / 86400000)
    if (diffDays === 0) {
      dayKo = '오늘'
      dayEn = 'today'
    } else if (diffDays === 1) {
      dayKo = '내일'
      dayEn = 'tomorrow'
    } else if (diffDays === 2) {
      dayKo = '모레'
      dayEn = 'the day after tomorrow'
    }
  }
  const h12 = p.h % 12 || 12
  const half = p.mi === 30
  if (en) {
    const ampm = p.h >= 12 ? 'p.m.' : 'a.m.'
    const minText = p.mi && !half ? `:${String(p.mi).padStart(2, '0')}` : half ? ':30' : ''
    return `${dayEn} at ${h12}${minText} ${ampm}`
  }
  const minText = half ? ' 반' : p.mi ? ` ${p.mi}분` : ''
  return `${dayKo} ${koPeriod(p.h)} ${KO_HOURS[h12]} 시${minText}`
}

export function nowInZone(now = new Date(), tz = DEFAULT_TZ) {
  const d = now instanceof Date ? now : new Date(now)
  return { ...zonedParts(d, tz), iso: d.toISOString() }
}
