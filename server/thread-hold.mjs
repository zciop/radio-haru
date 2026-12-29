// Radio Haru — thread-hold (v3): after the caller cuts in, answer first, then
// finish the thought that was interrupted. Pure, deterministic, testable.
//
//   computeResume(fullText, utteranceUntilInterrupt, lang) → { text } | null
//   resumeLine(resume, lang) → resumeLead(lang) + resume.text
import { resumeLead } from './persona.mjs'

function norm(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
}

function clip(text, max = 70) {
  const s = String(text || '')
  if (s.length <= max) return s
  const cut = s.slice(0, max)
  const atWord = Math.max(cut.lastIndexOf(' '), cut.lastIndexOf(','), cut.lastIndexOf('·'))
  const head = (atWord > 20 ? cut.slice(0, atWord) : cut).replace(/[\s,·—–-]+$/, '')
  return `${head}…`
}

function longEnough(text) {
  const s = String(text || '')
  const hangul = (s.match(/[\uac00-\ud7a3]/g) || []).length
  const latinWords = (s.match(/[A-Za-z]{2,}/g) || []).length
  return hangul >= 8 || latinWords >= 4
}

/**
 * @param {string} fullText                     everything Haru had generated for the turn
 * @param {string} [utteranceUntilInterrupt]    what the caller heard (Twilio: utteranceUntilInterrupt)
 * @returns {{text: string} | null}
 */
export function computeResume(fullText, utteranceUntilInterrupt = '', _lang = 'ko') {
  const full = norm(fullText)
  if (!full) return null
  const utt = norm(utteranceUntilInterrupt || '')
  let rest = ''

  // 1) Twilio told us how far Haru got → the tail after that point.
  if (utt) {
    const i = full.indexOf(utt)
    if (i >= 0) rest = full.slice(i + utt.length)
  }

  // 2) Otherwise: if the reply has 2+ sentences, the last one is the likely cut point.
  if (!norm(rest)) {
    const sentences = full.split(/(?<=[.?!…])\s+/).filter(Boolean)
    if (sentences.length < 2) return null
    rest = sentences[sentences.length - 1]
  }

  rest = norm(rest).replace(/^[\s,·—–-]+/, '').trim()
  if (rest.length < 6 || !longEnough(rest)) return null
  return { text: clip(rest, 70) }
}

export function resumeLine(resume, lang = 'ko') {
  if (!resume || !resume.text) return ''
  return resumeLead(lang) + resume.text
}
