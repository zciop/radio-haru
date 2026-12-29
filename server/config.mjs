// Radio Haru — runtime configuration loaded from environment variables.
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function parseDelays(raw) {
  if (!raw) return [3000, 3500, 3500, 3500]
  const parts = String(raw)
    .split(',')
    .map((x) => Number(x.trim()))
    .filter((x) => Number.isFinite(x) && x >= 0)
  return parts.length === 4 ? parts : [3000, 3500, 3500, 3500]
}

function stripProto(domain) {
  return String(domain || '')
    .replace(/^https?:\/\//i, '')
    .replace(/^wss?:\/\//i, '')
    .replace(/\/+$/, '')
}

function parseSeconds(raw, fallback) {
  if (raw == null || raw === '') return fallback
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

export function loadConfig(env = process.env) {
  const publicDomain = stripProto(env.TWILIO_VOICE_PUBLIC_DOMAIN || env.PUBLIC_DOMAIN || '')
  return {
    port: Number(env.PORT || 3000),
    host: env.HOST || '127.0.0.1',
    dataDir: env.DATA_DIR ? resolve(env.DATA_DIR) : join(ROOT_DIR, 'data'),
    publicDir: env.PUBLIC_DIR ? resolve(env.PUBLIC_DIR) : join(ROOT_DIR, 'public'),
    publicDomain,
    publicBaseUrl: publicDomain ? `https://${publicDomain}` : `http://localhost:${Number(env.PORT || 3000)}`,
    twilioAccountSid: env.TWILIO_ACCOUNT_SID || '',
    twilioAuthToken: env.TWILIO_AUTH_TOKEN || '',
    twilioPhoneNumber: env.TWILIO_PHONE_NUMBER || '',
    // When true (default in production with an auth token set) Twilio webhook
    // signatures are verified. Tests can set REQUIRE_TWILIO_SIGNATURE=false.
    requireTwilioSignature:
      env.REQUIRE_TWILIO_SIGNATURE != null
        ? env.REQUIRE_TWILIO_SIGNATURE === 'true'
        : Boolean(env.TWILIO_AUTH_TOKEN),
    // LLM: OpenAI or any OpenAI-compatible endpoint. Without a key, Haru uses
    // the built-in local rule-based DJ brain (full conversation, tools, memory).
    openaiApiKey: env.OPENAI_API_KEY || '',
    openaiModel: env.OPENAI_MODEL || 'gpt-4o-mini',
    openaiBaseUrl: env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
    llmMode: (env.LLM_MODE || 'auto').toLowerCase(), // auto | local | openai
    // Voice settings for the TwiML <ConversationRelay> element
    voice: env.HARU_VOICE || 'cgSgspJ2msm6clMCkdW9',
    ttsProvider: env.HARU_TTS_PROVIDER || 'ElevenLabs',
    language: env.HARU_LANGUAGE || 'ko-KR',
    languageEn: env.HARU_LANGUAGE_EN || 'en-US',
    speechTimeout: env.HARU_SPEECH_TIMEOUT || '1800',
    // Recovery timings in ms: [after speech, stage1, stage2, stage3]
    silenceDelays: parseDelays(env.SILENCE_DELAYS_MS),
    // Call time safety cap in seconds: a soft wrap-up line at softWrapSeconds,
    // a warm close + { type: 'end' } at maxCallSeconds. 0 disables the cap.
    maxCallSeconds: parseSeconds(env.MAX_CALL_SECONDS, 300),
    softWrapSeconds: parseSeconds(env.SOFT_WRAP_SECONDS, 240),
    // ---- v3 ----
    // HARU_RUNTIME=relay (default, Conversation Relay + 15 s song clips) | tac (Agent Connect adapter)
    runtime: String(env.HARU_RUNTIME || 'relay').toLowerCase() === 'tac' ? 'tac' : 'relay',
    // Quiet hours (23:00–08:00) and callback times follow this zone.
    tz: env.HARU_TZ || 'Asia/Seoul',
    schedulerEnabled: env.SCHEDULER_ENABLED !== 'false',
    schedulerIntervalMs: Number(env.SCHEDULER_INTERVAL_MS || 30000),
    voiceEn: env.HARU_VOICE_EN || env.HARU_VOICE || 'cgSgspJ2msm6clMCkdW9',
    // /api/metrics label: never claim a real call before one is measured.
    metricsSource: env.METRICS_SOURCE || (publicDomain ? 'relay' : 'local-simulator'),
  }
}
