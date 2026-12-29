// Radio Haru — outbound call adapter (v3).
//
//   mode 'relay' — Twilio REST Calls.json + /twiml?scheduled=<id> (Conversation Relay)
//   mode 'tac'   — Agent Connect VoiceChannel.initiateOutboundConversation
//   mode 'none'  — no Twilio credentials: the scheduler can be tested with fakes only
//
// No public "call any number" trigger exists in this server.
export function createOutboundAdapter({
  config = {},
  fetchImpl = (...a) => globalThis.fetch(...a),
  tacVoiceChannel = null,
  logger = console,
} = {}) {
  const mode = tacVoiceChannel
    ? 'tac'
    : config.twilioAccountSid && config.twilioAuthToken && config.twilioPhoneNumber && config.publicDomain
      ? 'relay'
      : 'none'

  async function placeCall({ to, from, scheduledId, greeting, lang = 'ko' }) {
    if (!/^\+[1-9]\d{7,14}$/.test(String(to || ''))) return { ok: false, error: 'invalid_e164' }
    if (mode === 'none') return { ok: false, error: 'outbound_not_configured' }
    if (mode === 'tac') {
      try {
        const r = await tacVoiceChannel.initiateOutboundConversation({
          to,
          from: from || config.twilioPhoneNumber,
          twimlOptions: {
            welcomeGreeting: greeting,
            customParameters: { scheduledId, lang },
            dtmfDetection: true,
            interruptible: 'any',
          },
        })
        return { ok: true, mode: 'tac', callSid: r?.callSid || '' }
      } catch (err) {
        logger.error?.('outbound_tac_error', err?.message)
        return { ok: false, mode: 'tac', error: 'tac_error', detail: String(err?.message || err) }
      }
    }
    // relay: Twilio REST Calls.json
    const url = `https://api.twilio.com/2010-04-01/Accounts/${config.twilioAccountSid}/Calls.json`
    const base = String(config.publicBaseUrl || '').replace(/\/+$/, '')
    const body = new URLSearchParams({
      From: from || config.twilioPhoneNumber,
      To: to,
      Url: `${base}/twiml?scheduled=${encodeURIComponent(scheduledId)}`,
      Method: 'POST',
      StatusCallback: `${base}/conversation-relay-callback`,
      StatusCallbackEvent: 'completed',
    })
    let res
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          authorization: 'Basic ' + Buffer.from(`${config.twilioAccountSid}:${config.twilioAuthToken}`).toString('base64'),
          'content-type': 'application/x-www-form-urlencoded',
        },
        body,
      })
    } catch (err) {
      return { ok: false, mode: 'relay', error: 'network_error', detail: String(err?.message || err) }
    }
    const json = await res.json().catch(() => ({}))
    if (!res.ok) return { ok: false, mode: 'relay', error: 'twilio_error', status: res.status, detail: json?.message || '' }
    return { ok: true, mode: 'relay', callSid: json.sid || '' }
  }

  return { mode, placeCall }
}
