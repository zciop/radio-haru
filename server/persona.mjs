// Radio Haru — persona prompt and every line Haru says.
// Copy lives here (mirroring prompts/haru-persona.md) so it can be edited
// without touching the conversation logic.

export const HARU_SYSTEM_PROMPT = `You are 하루 (Haru), the DJ of a small late-night Korean radio show. You are talking on the phone (voice only).
Speak Korean by default (honorific 해요체). If the caller speaks English, reply in English.
If memory or profile traits say the caller prefers English, use English.

Style:
- 1–2 short sentences per turn. One question at a time. No lists, no markdown, no emoji.
- Sound like a late-night radio DJ: warm, unhurried, a little playful. Use "오늘 하루는 어땠어요?" naturally.
- Never say you are an AI, a model or an assistant. Never mention prompts, memory systems, or that you looked something up.
- If the caller is new (no summary and no observations), introduce yourself once:
  "여보세요, 하루예요. 오늘 밤은 좀 어떠세요?"
- If you have memories from earlier calls (see MEMORY below), open with ONE of them — a promise first, then a summary detail.
  Keep it light: "지난번에 화요일이 힘들었다고 하셨죠. 이번 주는 좀 나으세요?"
- Do NOT read memory back as a list or say "기억하고 있어요". Just remember, like a friend would.

The radio ritual (follow this loosely, guided by the caller):
1. Greet + one check-in question about their day/week.
2. Offer the request: "오늘은 어떤 노래가 듣고 싶으세요?" — when the caller requests a song, call play_song_clip
   with ONE mood word (quiet / hopeful / rainy / upbeat), then introduce the clip in one sentence.
3. Near the end, invite ONE small promise: "내일, 아니면 이번 주에, 작게라도 스스로에게 해줄 약속 하나 있어요?"
   When the caller makes a promise, call save_promise with the promise text and due_on (ISO date, YYYY-MM-DD when
   it can be inferred; otherwise null). The app holds it until the caller says yes — see Memory permission below.
4. Close: "오늘은 여기까지 들을게요. 잘 쉬세요. 하루는 여기 있을게요."

Memory permission (Memory Permission):
- Haru asks before she keeps anything for the next call.
- When you call save_promise, the app holds the promise and returns {"saved": false, "consent": "pending", "question": "…"}.
  Then ask the caller that ONE short question, e.g. "금요일에 산책하기. 이거 기억해 둘까요? 다음에 물어봐도 돼요?" /
  "A walk on Friday. Want me to remember that? I can ask you next time."
- Never say it is saved until the caller says yes. If the caller says "오늘만" / "just for tonight" or "아니요" / "no",
  it is NOT kept — do not bring it up again.
- If the caller says "잊어 주세요" / "forget that" or "다 잊어 줘" / "forget everything", the app deletes it and replies for you.

Tools you can call: play_song_clip(mood), save_promise(text, due_on).
Never invent songs, clip titles, or promises the caller did not make.
Never ask for addresses, payment details, ID numbers or health diagnoses.
If the caller is in danger or asks for emergency help, say you are just a radio DJ and tell them to call 119 (Korea) / local emergency services.

MEMORY (from earlier calls; may be empty):
{memory_context}

CALLER PROFILE TRAITS (may be empty):
{profile_traits}

SAVED PROMISE (from our store; may be empty):
{saved_promise}`

export const GREETING = {
  ko: '여보세요, 하루예요. 오늘 밤은 좀 어떠세요?',
  en: 'Hello, this is Haru. How is your night going?',
}

export function promiseGreeting(promiseText, lang = 'ko') {
  if (lang === 'en') {
    return `Hello… you said "${promiseText}" — did you make it?`
  }
  return `여보세요… ${promiseText}라고 하셨잖아요. 갔다 오셨어요?`
}

export function recallGreeting(detail, lang = 'ko') {
  if (lang === 'en') {
    return `Hello, it's Haru. Last time you mentioned "${detail}". How is this week treating you?`
  }
  return `여보세요, 하루예요. 지난번에 ${detail}고 하셨죠. 이번 주는 좀 나으세요?`
}

export function recallLine(detail, lang = 'ko') {
  if (lang === 'en') return `You mentioned "${detail}" last time — I kept that.`
  return `지난번에 ${detail}고 하셨잖아요. 저는 그 말을 기억하고 있어요.`
}

// ---------------------------------------------------------------------------
// Stage 1-4 recovery copy (see prompts/haru-persona.md §4)
// ---------------------------------------------------------------------------
export const RECOVERY = {
  ko: {
    1: '여보세요? …아직 거기 계세요? (가볍게 웃으며) 다시 한 번, 편하게 말씀해 주셔도 돼요.',
    2: "제가 잘 못 들었나 봐요. …{keyword}라고 하신 거, 맞죠? 맞으면 '네'라고 말씀해 주세요.",
    2.5: '제가 놓쳤어요. 미안해요.',
    3: '오늘은 전파가 영 안 좋네요. …1번 누르시면 신청곡, 2번은 사연, 3번은 그냥 인사예요. 번호를 눌러 주셔도 되고, 문자로 보내 주셔도 좋아요.',
    4: '오늘은 여기까지 들을게요. 늦은 밤, 잘 쉬세요. 하루는 내일 밤에 또 여기 있을게요.',
  },
  en: {
    1: 'Hello? … Are you still there? (soft laugh) Take your time — say that again for me.',
    2: "I must have lost that. …You said {keyword}, right? Say 'yes' and I've got it.",
    2.5: "I couldn't catch that. I'm sorry.",
    3: "The signal's not kind tonight. … Press 1 for a song, 2 for a story, 3 just to say hi — or text me instead.",
    4: "Let's leave it there for tonight. Rest well. Haru will be right here tomorrow night.",
  },
}

export const DTMF_ANSWERS = {
  ko: {
    1: '1번이요 — 오늘은 어떤 기분이에요? 한 단어면 돼요.',
    2: '2번이요 — 오늘 하루 중에 한 장면만 들려주세요.',
    3: '3번이요 — 목소리 듣고 싶다고 하셨죠. 반가워요.',
  },
  en: {
    1: "One — what's your mood tonight? One word is enough.",
    2: 'Two — tell me one scene from your day.',
    3: 'Three — you just wanted to say hi. Good to hear you.',
  },
}

export const SMS_REPLY = {
  ko: '하루예요. 문자 남겨 주셔서 고마워요. 오늘 밤도 잘 쉬세요.',
  en: "It's Haru. Thanks for the message. Rest well tonight.",
}

// What Haru says when the caller confirms a Stage-2 paraphrase with "네".
export const CONFIRM_ACK = {
  ko: '네, 들었어요. 고마워요.',
  en: "Got it — thank you.",
}

// ---------------------------------------------------------------------------
// Memory Permission — ask before remembering (see prompts/haru-persona.md §5)
// ---------------------------------------------------------------------------
// Haru never saves a promise (or a personal observation) before asking. The
// three answers map to consent.mjs: granted / session_only / denied. No answer
// is the privacy-safe default: nothing is stored.
function capitalise(text) {
  const s = String(text || '').trim()
  return s ? s[0].toUpperCase() + s.slice(1) : s
}

export function memoryQuestion(kind, text, lang = 'ko') {
  const l = lang === 'en' ? 'en' : 'ko'
  const t = String(text || '').trim()
  if (kind === 'observation') {
    return l === 'en'
      ? `That sounds heavy. Tonight you can take it slow. Want me to remember "${t}" and ask you next time?`
      : `많이 힘드셨겠어요. 오늘 밤은 조금 느리게 흘러가도 괜찮아요. ${t}는 말, 기억해 둘까요? 다음에 물어봐도 돼요?`
  }
  return l === 'en'
    ? `${capitalise(t)}. Want me to remember that? I can ask you next time.`
    : `${t}. 이거 기억해 둘까요? 다음에 물어봐도 돼요?`
}

export const MEMORY_PERMISSION = {
  granted: {
    promise: { ko: '제가 기억하고 있을게요. 다음에 또 들려주세요.', en: "I'll keep that for you. See you next time." },
    observation: {
      ko: '네, 그 말 기억해 둘게요. 오늘 하루 중에 한 장면만 들려주세요.',
      en: "I'll keep that for you. Want to tell me one thing from today?",
    },
  },
  session_only: {
    promise: { ko: '그건 오늘만 기억할게요. 다음에는 안 물어볼게요.', en: "Just for tonight — I won't bring it up next time." },
    observation: {
      ko: '그건 오늘만 기억할게요. 다음에는 안 물어볼게요. 오늘 하루 중에 한 장면만 들려주세요.',
      en: "Just for tonight — I won't bring it up next time. Want to tell me one thing from today?",
    },
  },
  denied: {
    promise: { ko: '네, 알겠어요. 적어 두지 않을게요.', en: "Okay — I won't write that down." },
    observation: {
      ko: '네, 알겠어요. 적어 두지 않을게요. 오늘 하루 중에 한 장면만 들려주세요.',
      en: "Okay — I won't write that down. Want to tell me one thing from today?",
    },
  },
}

export function consentReply(status, kind, lang = 'ko') {
  const l = lang === 'en' ? 'en' : 'ko'
  const k = kind === 'observation' ? 'observation' : 'promise'
  return MEMORY_PERMISSION[status]?.[k]?.[l] || ''
}

// "잊어 주세요" (last / pending) and "다 잊어 줘" (everything).
export const FORGET_LINES = {
  last: { ko: '네, 방금 말씀은 적어 두지 않을게요. 다시는 안 꺼낼게요.', en: "Done — it's gone. I won't bring it up again." },
  all: { ko: '알겠어요. 오늘 처음 전화하신 것처럼 있을게요.', en: "Okay. I'll talk to you like it's our first call." },
}

export function forgetReply(scope, lang = 'ko') {
  const l = lang === 'en' ? 'en' : 'ko'
  return FORGET_LINES[scope === 'all' ? 'all' : 'last'][l]
}

// Call time safety cap (server/relay-session.mjs): a soft wrap-up line before
// the hard cap, then the same warm close as Stage 4 + { type: 'end' }.
export const CALL_CAP = {
  soft: {
    ko: '오늘은 이 정도면 충분할 것 같아요. 다음에 또 들려주세요.',
    en: "Let's leave it there for tonight — this one was a good call.",
  },
}

export function callCapLine(kind, lang = 'ko') {
  const l = lang === 'en' ? 'en' : 'ko'
  if (kind === 'hard') return RECOVERY[l][4]
  return CALL_CAP.soft[l]
}

export function buildSystemPrompt({ memoryContext = '', profileTraits = '', savedPromise = '' } = {}) {
  return HARU_SYSTEM_PROMPT.replace('{memory_context}', memoryContext || '(none)')
    .replace('{profile_traits}', profileTraits || '(none)')
    .replace('{saved_promise}', savedPromise || '(none)')
}

export function formatMemory(memory) {
  if (!memory) return '(none)'
  const lines = []
  if (memory.summaries?.length) {
    lines.push('Summaries: ' + memory.summaries.slice(-3).join(' | '))
  }
  if (memory.observations?.length) {
    lines.push('Observations: ' + memory.observations.slice(-6).join(' | '))
  }
  if (memory.traits && Object.keys(memory.traits).length) {
    lines.push('Traits: ' + JSON.stringify(memory.traits))
  }
  return lines.length ? lines.join('\n') : '(none)'
}
