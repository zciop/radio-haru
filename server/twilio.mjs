// Radio Haru — Twilio helpers: request signature validation and TwiML for
// <ConversationRelay> (the element that opens the WebSocket voice stream).
import crypto from 'node:crypto'

/** Twilio request signature: HMAC-SHA1(authToken, url + sorted(key+value)). */
export function computeTwilioSignature(authToken, url, params = {}) {
  const keys = Object.keys(params).sort()
  let data = url
  for (const k of keys) data += k + params[k]
  return crypto.createHmac('sha1', authToken).update(Buffer.from(data, 'utf8')).digest('base64')
}

export function validateTwilioSignature({ authToken, signature, url, params = {} }) {
  if (!authToken || !signature) return false
  const expected = computeTwilioSignature(authToken, url, params)
  const a = Buffer.from(expected)
  const b = Buffer.from(String(signature))
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

export function parseFormBody(raw) {
  const out = {}
  const usp = new URLSearchParams(String(raw || ''))
  for (const [k, v] of usp.entries()) out[k] = v
  return out
}

export function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/**
 * Incoming call TwiML: <Connect><ConversationRelay .../></Connect>.
 * Haru's first line is sent on the WebSocket right after the relay's `setup`
 * message, so the TwiML only carries connection settings.
 */
export function buildConversationRelayTwiml({
  wsUrl,
  caller = '',
  lang = 'ko',
  language = 'ko-KR',
  ttsProvider = 'ElevenLabs',
  voice = 'cgSgspJ2msm6clMCkdW9',
  turnDetection = 'true',
  speechTimeout = '1800',
  interruptible = 'any',
  customParameters = null,
}) {
  const params = []
  if (caller) params.push(`      <Parameter name="caller" value="${escapeXml(caller)}" />`)
  params.push(`      <Parameter name="lang" value="${escapeXml(lang)}" />`)
  if (customParameters && typeof customParameters === 'object') {
    for (const [name, value] of Object.entries(customParameters)) {
      if (value === '' || value == null) continue
      if (name === 'caller' || name === 'lang') continue
      params.push(`      <Parameter name="${escapeXml(name)}" value="${escapeXml(value)}" />`)
    }
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    '  <Connect>',
    `    <ConversationRelay url="${escapeXml(wsUrl)}" language="${escapeXml(language)}" ttsProvider="${escapeXml(ttsProvider)}" voice="${escapeXml(voice)}" turnDetection="${escapeXml(turnDetection)}" speechTimeout="${escapeXml(speechTimeout)}" interruptible="${escapeXml(interruptible)}">`,
    ...params,
    '    </ConversationRelay>',
    '  </Connect>',
    '</Response>',
  ].join('\n')
}

export function buildSmsTwiml(message) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    `  <Message>${escapeXml(message)}</Message>`,
    '</Response>',
  ].join('\n')
}
