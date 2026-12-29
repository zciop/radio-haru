// Radio Haru — measured relay craft (v3).
//
// Server-side numbers only, each with its definition written out:
//   promptToFirstTokenMs   final `prompt` WS frame received → first `text` token sent
//   promptToLastTokenMs    final `prompt` → `last:true`
//   callConnectMs          POST /twiml received → WS `setup` received
//   interruptToNextTokenMs `interrupt` frame received → first token of the next reply
//
// These are NOT end-to-end call latency (Twilio STT/TTS sits outside the server)
// and nothing is published before a real call is measured. The simulator label
// is always `local-simulator`.

export function summarize(values) {
  const list = (values || []).filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b)
  const n = list.length
  if (n === 0) return { n: 0, p50: null, p95: null, min: null, max: null }
  const rank = (p) => list[Math.min(n - 1, Math.max(0, Math.ceil((p / 100) * n) - 1))]
  return { n, p50: rank(50), p95: rank(95), min: list[0], max: list[n - 1] }
}

export function createMetrics({ maxTurns = 200, nowMs = () => Date.now() } = {}) {
  const turns = []
  let current = null
  const connectSamples = []
  const interruptSamples = []
  let twimlAt = null
  let setupAt = null
  const recoveries = { 1: 0, 2: 0, 3: 0, 4: 0 }
  let interrupts = 0
  let resumes = 0
  let pendingInterruptAt = null
  let greetingMs = null
  const since = new Date(nowMs()).toISOString()

  function pushTurn(turn) {
    turns.push(turn)
    while (turns.length > maxTurns) turns.shift()
  }

  return {
    beginTurn() {
      current = { promptAt: nowMs(), firstTokenAt: null, lastTokenAt: null, interrupted: false, resumed: false }
      return current
    },
    firstToken() {
      const t = nowMs()
      if (pendingInterruptAt != null) {
        interruptSamples.push(Math.max(0, t - pendingInterruptAt))
        pendingInterruptAt = null
        if (current) current.resumed = true
      }
      if (current && current.firstTokenAt == null) current.firstTokenAt = t
    },
    endTurn() {
      if (!current) return null
      const t = nowMs()
      current.lastTokenAt = t
      const turn = {
        promptAt: current.promptAt,
        firstTokenMs: current.firstTokenAt != null ? Math.max(0, current.firstTokenAt - current.promptAt) : null,
        lastTokenMs: Math.max(0, t - current.promptAt),
        interrupted: current.interrupted,
        resumed: current.resumed,
      }
      pushTurn(turn)
      current = null
      return turn
    },
    /** Close an interrupted turn without a last token (counts as interrupted). */
    endInterruptedTurn() {
      if (!current) return null
      current.interrupted = true
      const turn = {
        promptAt: current.promptAt,
        firstTokenMs: current.firstTokenAt != null ? Math.max(0, current.firstTokenAt - current.promptAt) : null,
        lastTokenMs: current.lastTokenAt != null ? Math.max(0, current.lastTokenAt - current.promptAt) : null,
        interrupted: true,
        resumed: current.resumed,
      }
      pushTurn(turn)
      current = null
      return turn
    },
    markInterrupt() {
      interrupts += 1
      pendingInterruptAt = nowMs()
    },
    markResume() {
      resumes += 1
    },
    markRecovery(stage) {
      const s = Number(stage)
      if (recoveries[s] != null) recoveries[s] += 1
    },
    markTwiml() {
      twimlAt = nowMs()
    },
    markSetup() {
      setupAt = nowMs()
      if (twimlAt != null) connectSamples.push(Math.max(0, setupAt - twimlAt))
      twimlAt = null
    },
    markGreeting() {
      if (setupAt != null) greetingMs = Math.max(0, nowMs() - setupAt)
    },
    snapshot() {
      return {
        since,
        turns: turns.length,
        promptToFirstTokenMs: summarize(turns.map((t) => t.firstTokenMs)),
        promptToLastTokenMs: summarize(turns.map((t) => t.lastTokenMs)),
        callConnectMs: summarize(connectSamples),
        interruptToNextTokenMs: summarize(interruptSamples),
        greetingMs,
        interrupts,
        resumes,
        recoveries: { ...recoveries },
      }
    },
  }
}
