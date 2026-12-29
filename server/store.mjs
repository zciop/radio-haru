// Radio Haru — listener memory and promise store.
//
// Two small JSON files under data/:
//   memory.json   profiles keyed by caller id: language, traits, observations, summaries, consents
//   promises.json one small promise per call ("금요일에 산책하기")
//   calls.json    recent call log shown on the ON AIR page (caller id masked)
//
// Memory Permission: a promise is only written after the caller says yes
// (`savePromise(..., { consent: 'granted' })`). `consents` is a content-free
// decision log — it records what kind of decision was made (granted /
// session_only / denied / unanswered / revoked / forgotten) and never stores
// the text of a declined or forgotten memory. `forget()` / `forgetCaller()`
// erase the content immediately: promise rows lose their text and become
// `forgotten`, observations/summaries mentioning the content are removed, and
// call summaries are scrubbed.
//
// This is our own structured store (the equivalent of Twilio Conversation
// Memory's profiles / observations / summaries / traits). It is intentionally
// tiny and human-readable so the demo is inspectable, and every method is
// synchronous with atomic writes.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const MAX_OBSERVATIONS = 20
const MAX_SUMMARIES = 10
const MAX_CALLS = 30
const MAX_CONSENTS = 50

function readJson(file, fallback) {
  try {
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    /* corrupt file — use fallback */
  }
  return fallback
}

function writeJson(file, data) {
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2))
  renameSync(tmp, file)
}

export function maskCaller(callerId) {
  const s = String(callerId || 'unknown')
  if (s.length <= 4) return '***'
  if (s.startsWith('+')) return `${s.slice(0, 2)}***${s.slice(-4)}`
  return `***${s.slice(-4)}`
}

export function createStore(dataDir) {
  mkdirSync(dataDir, { recursive: true })
  const files = {
    memory: join(dataDir, 'memory.json'),
    promises: join(dataDir, 'promises.json'),
    calls: join(dataDir, 'calls.json'),
  }

  let memoryCache = null
  let promisesCache = null
  let callsCache = null

  function loadMemory() {
    if (!memoryCache) memoryCache = readJson(files.memory, { profiles: {} })
    if (!memoryCache.profiles) memoryCache.profiles = {}
    return memoryCache
  }
  function saveMemory() {
    writeJson(files.memory, memoryCache)
  }
  function loadPromises() {
    if (!promisesCache) promisesCache = readJson(files.promises, { promises: [] })
    if (!promisesCache.promises) promisesCache.promises = []
    return promisesCache
  }
  function savePromises() {
    writeJson(files.promises, promisesCache)
  }
  function loadCalls() {
    if (!callsCache) callsCache = readJson(files.calls, { calls: [] })
    if (!callsCache.calls) callsCache.calls = []
    return callsCache
  }
  function saveCalls() {
    writeJson(files.calls, callsCache)
  }

  function ensureProfile(callerId) {
    const db = loadMemory()
    if (!db.profiles[callerId]) {
      db.profiles[callerId] = {
        callerId,
        language: 'ko',
        traits: {},
        observations: [],
        summaries: [],
        consents: [],
        callCount: 0,
        createdAt: new Date().toISOString(),
        lastCallAt: null,
      }
    }
    if (!Array.isArray(db.profiles[callerId].consents)) db.profiles[callerId].consents = []
    return db.profiles[callerId]
  }

  function emptyForgetResult() {
    return { forgotten: false, promisesForgotten: 0, observationsRemoved: 0, summariesRemoved: 0, callsScrubbed: 0, forgottenTexts: [] }
  }

  // An observation is stored in a short past-tense form ("화요일이 힘들었다") while
  // the call summary keeps the caller's sentence ("화요일이 힘들었어요"). A stem
  // needle lets a later "forget that" scrub the summary line as well.
  function stemNeedles(text) {
    const s = String(text || '').trim()
    if (/[가-힣](했|았|었)다$/.test(s)) return [s.replace(/다$/, '')]
    return []
  }

  function pushConsent(callerId, { kind = 'memory', status = 'granted', reason = null } = {}) {
    const p = ensureProfile(callerId)
    const row = {
      id: `c_${Date.now()}_${Math.floor(Math.random() * 1e4)}`,
      kind,
      status,
      ...(reason ? { reason } : {}),
      at: new Date().toISOString(),
    }
    p.consents.push(row)
    while (p.consents.length > MAX_CONSENTS) p.consents.shift()
    saveMemory()
    return { ...row }
  }

  // Erase one memory (a promise and/or observations matching the text) and
  // scrub every place the content could resurface (summaries, call log).
  function forgetMemory(callerId, { kind = null, text = null, sourceText = null, promiseId = null } = {}) {
    const res = emptyForgetResult()
    const needles = [...new Set([text, sourceText].filter((x) => typeof x === 'string' && x.trim()))]
    const p = ensureProfile(callerId)

    // 1) promises — content is replaced with an empty tombstone
    const pdb = loadPromises()
    let promiseChanged = false
    for (const row of pdb.promises) {
      if (row.callerId !== callerId || row.status === 'forgotten') continue
      const match =
        (promiseId && row.id === promiseId) ||
        (text && row.text === text) ||
        (kind === 'promise' && !text && !promiseId)
      if (!match) continue
      if (row.text) needles.push(row.text)
      row.text = ''
      row.due_on = null
      row.asked_at = null
      row.status = 'forgotten'
      row.forgotten_at = new Date().toISOString()
      res.promisesForgotten += 1
      promiseChanged = true
    }
    if (promiseChanged) savePromises()

    // 2) observations
    const before = p.observations.length
    if (needles.length) {
      p.observations = p.observations.filter((o) => !needles.some((n) => o === n || o.includes(n)))
    } else if (kind === 'observation') {
      if (p.observations.length) {
        const popped = p.observations.pop()
        if (popped) needles.push(popped, ...stemNeedles(popped))
      }
    } else if (!kind && !promiseId && !promiseChanged && p.observations.length) {
      const popped = p.observations.pop()
      if (popped) needles.push(popped, ...stemNeedles(popped))
    }
    res.observationsRemoved = before - p.observations.length

    // 3) summaries — a line that mentions the content is dropped
    const sBefore = p.summaries.length
    if (needles.length) p.summaries = p.summaries.filter((s) => !needles.some((n) => s.includes(n)))
    res.summariesRemoved = sBefore - p.summaries.length

    // 4) call log summaries (calls.json)
    if (needles.length) {
      const cdb = loadCalls()
      let cChanged = false
      for (const c of cdb.calls) {
        if (c.callerIdMasked !== maskCaller(callerId) || !c.summary) continue
        if (needles.some((n) => c.summary.includes(n))) {
          c.summary = ''
          res.callsScrubbed += 1
          cChanged = true
        }
      }
      if (cChanged) saveCalls()
    }

    res.forgottenTexts = needles
    res.forgotten = res.promisesForgotten > 0 || res.observationsRemoved > 0 || res.summariesRemoved > 0 || res.callsScrubbed > 0
    saveMemory()
    return res
  }

  function forget(callerId, opts = {}) {
    const res = forgetMemory(callerId, opts)
    if (res.forgotten) pushConsent(callerId, { kind: opts.kind || 'memory', status: 'forgotten' })
    return res
  }

  function forgetLatest(callerId) {
    const db = loadPromises()
    const live = db.promises.filter((p) => p.callerId === callerId && p.status !== 'forgotten')
    if (live.length) {
      const last = live[live.length - 1]
      return forget(callerId, { kind: 'promise', promiseId: last.id, text: last.text })
    }
    const p = ensureProfile(callerId)
    if (p.observations.length) return forget(callerId, { kind: 'observation' })
    return emptyForgetResult()
  }

  return {
    dataDir,

    getMemory(callerId) {
      const p = ensureProfile(callerId)
      return JSON.parse(JSON.stringify(p))
    },

    /** Read-only lookup: returns null for an unknown caller without creating a profile. */
    peekMemory(callerId) {
      const db = loadMemory()
      const p = db.profiles[callerId]
      return p ? JSON.parse(JSON.stringify(p)) : null
    },

    setTrait(callerId, key, value) {
      const p = ensureProfile(callerId)
      p.traits[key] = value
      saveMemory()
      return p.traits
    },

    addObservation(callerId, text) {
      const clean = String(text || '').trim()
      if (!clean) return
      const p = ensureProfile(callerId)
      if (p.observations[p.observations.length - 1] === clean) return
      p.observations.push(clean)
      while (p.observations.length > MAX_OBSERVATIONS) p.observations.shift()
      saveMemory()
    },

    addSummary(callerId, text) {
      const clean = String(text || '').trim()
      if (!clean) return
      const p = ensureProfile(callerId)
      p.summaries.push(clean)
      while (p.summaries.length > MAX_SUMMARIES) p.summaries.shift()
      saveMemory()
    },

    touchCall(callerId) {
      const p = ensureProfile(callerId)
      p.lastCallAt = new Date().toISOString()
      saveMemory()
    },

    // ---- Memory Permission: consent decisions (content-free) ------------
    recordConsent(callerId, { kind = 'memory', status = 'granted', reason = null } = {}) {
      return pushConsent(callerId, { kind, status, reason })
    },

    listConsents(callerId, { limit = 12 } = {}) {
      const db = loadMemory()
      const p = db.profiles[callerId]
      const rows = Array.isArray(p?.consents) ? p.consents : []
      return rows.slice(-limit).map((r) => ({ ...r }))
    },

    // ---- promises -------------------------------------------------------
    getOpenPromise(callerId) {
      const db = loadPromises()
      const open = db.promises.filter((p) => p.callerId === callerId && p.status === 'open')
      return open.length ? JSON.parse(JSON.stringify(open[open.length - 1])) : null
    },

    savePromise(callerId, { text, due_on = null, consent = null }) {
      const clean = String(text || '').trim()
      if (!clean) return null
      const db = loadPromises()
      for (const p of db.promises) {
        if (p.callerId === callerId && p.status === 'open') p.status = 'superseded'
      }
      const row = {
        id: `p_${Date.now()}_${Math.floor(Math.random() * 1e4)}`,
        callerId,
        text: clean,
        due_on: due_on || null,
        status: 'open',
        consent: consent || null,
        created_at: new Date().toISOString(),
        asked_at: null,
      }
      db.promises.push(row)
      savePromises()
      return { ...row }
    },

    markPromiseAsked(id) {
      const db = loadPromises()
      const row = db.promises.find((p) => p.id === id)
      if (!row) return null
      row.asked_at = new Date().toISOString()
      savePromises()
      return { ...row }
    },

    resolvePromise(callerId) {
      const db = loadPromises()
      let changed = false
      for (const p of db.promises) {
        if (p.callerId === callerId && p.status === 'open') {
          p.status = 'done'
          changed = true
        }
      }
      if (changed) savePromises()
    },

    // ---- forget ("잊어 주세요" / "다 잊어 줘") ---------------------------
    /**
     * Erase the matching memory content now: a promise (by id or text), the
     * observations mentioning it and any summary/call-log line quoting it.
     * Records a content-free `forgotten` consent entry.
     */
    forget(callerId, opts = {}) {
      return forget(callerId, opts)
    },

    /** Forget the most recent memory: the latest live promise, else the last observation. */
    forgetLatest(callerId) {
      return forgetLatest(callerId)
    },

    /** "다 잊어 줘" — wipe everything Haru keeps about this caller. */
    forgetCaller(callerId) {
      const res = emptyForgetResult()
      const p = ensureProfile(callerId)
      const pdb = loadPromises()
      const kept = []
      for (const row of pdb.promises) {
        if (row.callerId === callerId) {
          res.promisesForgotten += 1
          continue
        }
        kept.push(row)
      }
      pdb.promises = kept
      savePromises()

      res.observationsRemoved = p.observations.length
      res.summariesRemoved = p.summaries.length
      res.forgottenTexts = [...new Set([...p.observations, ...p.summaries])]
      p.observations = []
      p.summaries = []
      p.traits = {}
      p.language = 'ko'
      p.callCount = 0
      p.lastCallAt = null
      // only a content-free tombstone remains in the consent log
      p.consents = [{ id: `c_${Date.now()}_${Math.floor(Math.random() * 1e4)}`, kind: 'all', status: 'forgotten', at: new Date().toISOString() }]

      const cdb = loadCalls()
      const masked = maskCaller(callerId)
      const before = cdb.calls.length
      cdb.calls = cdb.calls.filter((c) => c.callerIdMasked !== masked)
      res.callsScrubbed = before - cdb.calls.length
      saveCalls()
      saveMemory()
      res.forgotten = true
      return res
    },

    listPromises({ limit = 20, callerId = null } = {}) {
      const db = loadPromises()
      let rows = db.promises
      if (callerId) rows = rows.filter((p) => p.callerId === callerId)
      return rows.slice(-limit).reverse().map((p) => ({ ...p }))
    },

    // ---- calls ----------------------------------------------------------
    startCall(callerId) {
      const db = loadCalls()
      const row = {
        id: `c_${Date.now()}_${Math.floor(Math.random() * 1e4)}`,
        callerIdMasked: maskCaller(callerId),
        startedAt: new Date().toISOString(),
        endedAt: null,
        summary: '',
      }
      db.calls.push(row)
      while (db.calls.length > MAX_CALLS) db.calls.shift()
      saveCalls()
      const profile = ensureProfile(callerId)
      profile.callCount = (profile.callCount || 0) + 1
      profile.lastCallAt = new Date().toISOString()
      saveMemory()
      return { ...row, callNumber: profile.callCount }
    },

    endLatestCall(callerId, summary) {
      const db = loadCalls()
      for (let i = db.calls.length - 1; i >= 0; i--) {
        const c = db.calls[i]
        if (c.callerIdMasked === maskCaller(callerId) && !c.endedAt) {
          c.endedAt = new Date().toISOString()
          c.summary = summary || ''
          saveCalls()
          return { ...c }
        }
      }
      return null
    },

    // ---- ON AIR snapshot (demo page, redacted) --------------------------
    getOnAir({ limit = 6 } = {}) {
      const db = loadPromises()
      const calls = loadCalls()
      const promises = db.promises
        .filter((p) => p.status !== 'forgotten' && p.text)
        .slice(-limit)
        .reverse()
        .map((p) => ({
          text: p.text,
          due_on: p.due_on,
          status: p.status,
          consent: p.consent || null,
          created_at: p.created_at,
          asked_at: p.asked_at,
          caller: maskCaller(p.callerId),
        }))
      const recentCalls = calls.calls
        .filter((c) => c.endedAt)
        .slice(-limit)
        .reverse()
        .map((c) => ({
          caller: c.callerIdMasked,
          startedAt: c.startedAt,
          endedAt: c.endedAt,
          summary: c.summary,
        }))
      return { promises, calls: recentCalls, generatedAt: new Date().toISOString() }
    },

    _resetForTests() {
      memoryCache = null
      promisesCache = null
      callsCache = null
    },
  }
}

export function createClipStore(publicDir) {
  const manifestPath = join(publicDir, 'clips', 'manifest.json')
  let manifest = { clips: {} }
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch {
    manifest = { clips: {} }
  }
  const moods = Object.keys(manifest.clips || {})

  return {
    manifest,
    moods,
    pick(mood, lang = 'ko') {
      const key = manifest.clips?.[mood] && manifest.clips[mood].length ? mood : moods[0]
      if (!key) return null
      const list = manifest.clips[key]
      const clip = list[Math.floor(Math.random() * list.length)] || list[0]
      return {
        mood: key,
        title: clip.title,
        file: clip.file,
        dj_line: lang === 'en' ? clip.dj_line_en || clip.dj_line_ko : clip.dj_line_ko || clip.dj_line_en,
      }
    },
  }
}
