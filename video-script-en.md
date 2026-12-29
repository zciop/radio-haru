# Radio Haru — demo video script (2:40, under the 3:00 limit)

**Twilio Voice AI Hackathon 2027 · Track 2: The Voice-First NPC**
**Narration:** the participant's own voice (English), recorded — no AI-generated narration.
**Repo:** `github.com/zciop/radio-haru` · **License:** MIT (visible at the top of the repo)

**Hard rules this script is built to satisfy**

1. **Final cut under 3:00** (target 2:40).
2. **The first 10–15 seconds are real call footage — no title card, no slide, no logo sting.**
   Start mid-ring on a phone at night; the first voice in the video is Haru's, coming out of the phone.
   Do not talk over her first line. The title appears as a small lower-third while the call is still on screen.
3. **Public YouTube**, title `Radio Haru — a late-night radio DJ who remembers you (Twilio Voice AI Hackathon 2027)`,
   description starts with the repo URL and `MIT License`; pin a comment with the number judges can call.
4. **No AI voiceover** — your own voice, your own English (reading the script is fine).

**Subtitle cue convention (for English-speaking judges):** every Korean line spoken on screen carries a
two-line English caption in the bottom third, **time-aligned to the audio** — Korean line in the subtitle track
(or small white text), English gloss directly under it, max 2 lines, never covering the phone screen. The full
cue sheet is at the end of this file so the editor can drop it in as an `.srt`.

Format: `TIME · PICTURE · AUDIO/VO · ON-SCREEN TEXT`

---

## 0:00 – 0:15 · COLD OPEN — the real call (first frame is the phone, not a slide)

**PICTURE** Handheld, lamp light. A phone on a desk is ringing; the screen shows an incoming call from
**+1 (415) XXX-XXXX**. A thumb answers and switches to speaker. Hold on the phone for the whole block —
you can see the call is real. Optional picture-in-picture bottom-right: the simulator HUD on a laptop.

**AUDIO** Real ringtone, then Haru's voice straight from the phone (no VO over this line):
*"여보세요, 하루예요. 오늘 밤은 좀 어떠세요?"*

**SUBTITLE (cue 1)** `Hello, this is Haru. How is your night going?`

**VO** (from 0:08, after Haru finishes) "This is Radio Haru — a late-night radio DJ you call on the phone.
And yes, she remembers you."

**ON-SCREEN** small lower-third, appears at 0:05: `Radio Haru — 하루` ·
`Twilio Voice AI Hackathon 2027 · Track 2: The Voice-First NPC`

---

## 0:15 – 0:30 · What it is — one screen, three things to watch

**PICTURE** Cut to the split **Live Call HUD** (screen recording of `http://localhost:3000/`, 16:9):
left, the call transcript with the mic/silence countdown; right, three panels stack — **MEMORY**
(traits · observations · summaries), **PROMISES**, **RECOVERY 1→2→3**. Point the cursor at each panel once.

**VO** "Every night after midnight you can call Haru. She asks how your week went, plays you a song, and asks
for one small promise — something you'll do for yourself this week. On the right, everything she remembers
and every recovery step she takes, live."

**ON-SCREEN** `Call a US number → talk to Haru` · `Live HUD: memory · promises · recovery` ·
`Twilio Conversation Relay (TwiML + WebSocket)`

---

## 0:30 – 0:55 · Call #1 — Memory Permission, then the promise

**PICTURE** Survivor-style audio over the HUD screen recording (or captions over the real call). Key beats:
Haru asks about the week; the caller says Tuesday was rough; Haru asks *"화요일이 힘들었다는 말, 기억해 둘까요? 다음에 물어봐도 돼요?"* — the caller says *"네."*; Haru invites one small promise; the caller says
*"금요일에 산책해 볼게요"*; Haru asks *"금요일에 산책하기. 이거 기억해 둘까요? 다음에 물어봐도 돼요?"* — the caller says *"네."*; Haru answers
*"제가 기억하고 있을게요. 다음에 또 들려주세요."*
On the HUD, watch the right side move: the **MEMORY PERMISSION** panel flips `기억 동의 대기` → `기억 허가 ✓`, the observation `화요일이 힘들었다` and `약속을 했다: 금요일에 산책하기`
flash into **MEMORY**, and the **PROMISES** card pops in — `기억 허가 ✓` · `금요일에 산책하기 · due Fri`. (One line of VO: if the caller said "오늘만" or "아니요" instead, nothing would be saved — and she would never bring it up again.)

**SUBTITLE (cues 2–4)**
`Tuesday was really rough. / That sounds heavy. Tonight you can take it slow. Want me to remember "Tuesday was rough" and ask you next time?`
`네. / I'll take a walk on Friday. / A walk on Friday. Want me to remember that? I can ask you next time. / 네. / I'll keep that for you. See you next time.`

**VO** "On Tuesday's call, the caller says the week was rough — and makes one promise: a walk on Friday.
Before Haru keeps anything, she asks: 'Want me to remember that?' The caller says yes. Haru repeats it, and saves it. The HUD shows the memory being written — and the permission that allowed it."

**ON-SCREEN** `Call #1 · Tuesday 1:42 a.m.` · `Memory Permission → 네 (yes)` · `save_promise("금요일에 산책하기", consent: granted) → data/promises.json` ·
`→ kept for the next call — only because she said yes`

---

## 0:55 – 1:10 · Call #2 — the memory proves itself

**PICTURE** The phone rings again, Friday night, same number. Answer. **Haru's first line:**
*"여보세요… 금요일에 산책하기라고 하셨잖아요. 갔다 오셨어요?"* The caller laughs: *"갔다 왔어요!"*
Cut to the HUD at that exact moment: the promise card's badge has flipped to **`첫마디로 물어봄 ✓`**
("asked in her first line") and the observation `지난 약속(금요일에 산책하기)을 다시 물어봤다` appears.

**SUBTITLE (cue 5)** `Hello… you said "take a walk on Friday" — did you make it?` → `I did!`

**VO** "This is the whole product — the second call. Haru doesn't ask who you are. She asks about your walk."

**ON-SCREEN** `Call #2 · Friday 11:20 p.m.` · `Promise retrieved before the caller says a word` ·
`HUD: 첫마디로 물어봄 ✓`

---

## 1:10 – 1:30 · The radio ritual — a song request

**PICTURE** Caller: *"오늘은 좀 신나는 걸 듣고 싶어요."* Haru: *"오늘 밤엔 이 노래로 기분을 좀 올려 볼까요?
오늘 밤의 신청곡, 금요일의 신호등입니다."* A 15-second clip plays out of the phone (title on screen).
The HUD's **PROMISES** panel and **MEMORY** panel stay visible; the observation `upbeat 분위기의 노래를 신청했다` appears.

**VO** "Haru takes a song request and plays a fifteen-second clip through the Conversation Relay stream.
Every promise on that panel is a reason to call again."

**ON-SCREEN** `play_song_clip("upbeat")` · `Conversation Relay {type:'play'} → /clips/upbeat-01.wav` ·
`save_promise(...)`

---

## 1:30 – 1:55 · Design: what happens when a real caller goes quiet

**PICTURE** Deliberate demo on the HUD (screen recording, real server timers). After Haru finishes, the caller
says nothing. The countdown bar drains 3.0 s → the **RECOVERY 1→2→3** ladder lights **Stage 1**: Haru, lightly,
*"여보세요? …아직 거기 계세요? 다시 한 번, 편하게 말씀해 주셔도 돼요."* Another 3.5 s of silence → **Stage 2**;
nothing usable was captured, so she does **not** invent a paraphrase — *"제가 놓쳤어요. 미안해요."* → **Stage 3**:
*"오늘은 전파가 영 안 좋네요. …1번 누르시면 신청곡, 2번은 사연, 3번은 그냥 인사예요. 번호를 눌러 주셔도 되고,
문자로 보내 주셔도 좋아요."* The caller presses **1**; Haru answers immediately: *"1번이요 — 오늘은 어떤 기분이에요?
한 단어면 돼요."* The call continues without a hitch. (One line of VO: a short *"음…"* instead of silence jumps
the ladder straight to the next stage — misrecognition is treated the same way.)

**SUBTITLE (cues 6–9)**
`Hello? … Are you still there? Take your time — say that again for me.`
`I couldn't catch that. I'm sorry.`
`The signal's not kind tonight. … Press 1 for a song, 2 for a story, 3 just to say hi — or text me instead.`
`One — what's your mood tonight? One word is enough.`

**VO** "A real caller goes quiet. Instead of 'I didn't understand', Haru does three things: a soft retry,
a careful fallback that never pretends to have heard, then another route — press a number or text me.
On the HUD you can watch the ladder: Stage 1, 2, 3, warm close. It always sounds like Haru."

**ON-SCREEN** `Stage 1 → soft retry` · `Stage 2 → paraphrase & confirm (never invent)` ·
`Stage 3 → DTMF / SMS` · `Stage 4 → warm close` · `3.0 s → 3.5 s → 3.5 s → 3.5 s`

---

## 1:55 – 2:15 · How it's built — and English callers walk right in

**PICTURE** Split: left the architecture animation over the real files, right the phone. Architecture:
`Twilio Number → POST /twiml → <ConversationRelay> WebSocket /ws → server/relay-session.mjs →
server/dj.mjs (local DJ brain, or OpenAI streaming + tools) → {type:'text', token, last} + {type:'play'} → data/`.
Branches: `server/store.mjs` (traits · observations · summaries · promises — our JSON store mirroring
Conversation Memory's structure), `server/silence-timer.mjs` (3.0 s → 3.5 s → 3.5 s → 3.5 s), `server/language.mjs`.
Then a fast beat on the phone/HUD: an English-speaking judge says *"Hello, how is your night going?"* — Haru answers
in English (*"Good to hear you. How was your day today?"*), the HUD language meter fills blue to **EN 100%** and the
trait chip becomes `language: en`; the next call's `<ConversationRelay language>` is now `en-US`.

**SUBTITLE (cue 10)** `Hello, how is your night going? / Good to hear you. How was your day today?`

**VO** "Under the hood: Twilio Conversation Relay for voice — a TwiML `<ConversationRelay>` and a WebSocket on
Node 22 with only one dependency, `ws`. Replies stream token by token, interrupts cancel the stream so Haru stops
when you do, and two custom tools — play a clip, save a promise — write to a small structured memory store:
traits, observations, summaries, promises. We also detect the caller's language on every sentence, so an
English-speaking judge can call the Korean line and be answered in English."

**ON-SCREEN** `TwiML <ConversationRelay> + WS /ws` · `server/relay-session.mjs · dj.mjs · llm.mjs` ·
`store.mjs (traits · observations · summaries · promises)` · `silence-timer.mjs` · `language.mjs (KO ↔ EN)`

---

## 2:15 – 2:30 · Why people call back

**PICTURE** Back to the phone resting on the desk, call ended. Cut to the `/onair` page with three promise
cards from three nights. The lamp is switched off. Optional: a two-second flash of the simulator's
`▶ 2회차 리플레이` button being pressed — the whole two-call arc replaying itself.

**VO** "Support bots end with a ticket number. Haru ends with 'see you tomorrow night' — and one small promise
she'll remember. That's a reason to call back."

**ON-SCREEN** `A ritual, not a support flow` · `Memory used for warmth, never for surveillance` · `Forget it → she forgets`

---

## 2:30 – 2:40 · Close

**PICTURE** Title card: a tiny moon + radio wave on a dark navy card.
URL `github.com/zciop/radio-haru` · a phone icon with the number judges can call.

**VO** "Radio Haru. Call her tonight — she'll remember you tomorrow. Thank you."

**ON-SCREEN** `Radio Haru (하루) — 하루는 여기 있어요.` · `github.com/zciop/radio-haru` · `MIT License` ·
`Twilio Voice AI Hackathon 2027 · Track 2: The Voice-First NPC`

---

## Subtitle cue sheet (drop-in `.srt` content, English glosses)

Times are slots — nudge each cue ±0.5 s to the actual audio. Korean caption (small, white) + English gloss
(white, slightly larger) or a single two-line English block, bottom third, max 2 lines.

| # | Time | Korean audio (as spoken) | English caption on screen |
|---|---|---|---|
| 1 | 0:03–0:08 | 여보세요, 하루예요. 오늘 밤은 좀 어떠세요? | Hello, this is Haru. How is your night going? |
| 2 | 0:32–0:38 | (화요일이 힘들었어요) 많이 힘드셨겠어요. 오늘 밤은 조금 느리게 흘러가도 괜찮아요. 화요일이 힘들었다는 말, 기억해 둘까요? 다음에 물어봐도 돼요? | That sounds heavy. Tonight you can take it slow. Want me to remember "Tuesday was rough" and ask you next time? |
| 3 | 0:42–0:48 | 네. / 금요일에 산책할게요. / 금요일에 산책하기. 이거 기억해 둘까요? 다음에 물어봐도 돼요? / 네. / 제가 기억하고 있을게요. 다음에 또 들려주세요. | Yes. / I'll take a walk on Friday. / A walk on Friday. Want me to remember that? I can ask you next time. / Yes. / I'll keep that for you. See you next time. |
| 4 | 0:55–1:02 | 여보세요… 금요일에 산책하기라고 하셨잖아요. 갔다 오셨어요? | Hello… you said "take a walk on Friday" — did you make it? |
| 5 | 1:02–1:05 | 갔다 왔어요! | I did! |
| 6 | 1:12–1:18 | 오늘은 좀 신나는 걸 듣고 싶어요. / 오늘 밤엔 이 노래로 기분을 좀 올려 볼까요? 오늘 밤의 신청곡, 금요일의 신호등입니다. | I'd like something upbeat. / Let's lift the night with this one. Tonight's request: Friday's Traffic Light. |
| 7 | 1:33–1:41 | 여보세요? …아직 거기 계세요? (가볍게 웃으며) 다시 한 번, 편하게 말씀해 주셔도 돼요. | Hello? … Are you still there? (soft laugh) Take your time — say that again for me. |
| 8 | 1:42–1:45 | 제가 놓쳤어요. 미안해요. | I couldn't catch that. I'm sorry. |
| 9 | 1:45–1:53 | 오늘은 전파가 영 안 좋네요. …1번 누르시면 신청곡, 2번은 사연, 3번은 그냥 인사예요. 번호를 눌러 주셔도 되고, 문자로 보내 주셔도 좋아요. | The signal's not kind tonight. … Press 1 for a song, 2 for a story, 3 just to say hi — or text me instead. |
| 10 | 1:54–1:58 | 1번이요 — 오늘은 어떤 기분이에요? 한 단어면 돼요. | One — what's your mood tonight? One word is enough. |
| 11 | 2:00–2:05 | Hello, how is your night going? / Good to hear you. How was your day today? | (English is spoken — caption in English as-is; show `language: en · detected` chip) |
| 12 | 2:32–2:39 | 하루는 내일 밤에 또 여기 있을게요. | Haru will be right here tomorrow night. |

**Variants you may record instead (use the matching caption):**
- Stage 2 with a captured keyword: *"제가 잘 못 들었나 봐요. …{keyword}라고 하신 거, 맞죠? 맞으면 '네'라고 말씀해 주세요."* —
  "I must have lost that. …You said {keyword}, right? Say 'yes' and I've got it."
- Stage 4 warm close: *"오늘은 여기까지 들을게요. 늦은 밤, 잘 쉬세요. 하루는 내일 밤에 또 여기 있을게요."* —
  "Let's leave it there for tonight. Rest well. Haru will be right here tomorrow night."

---

## Production notes

1. **Record the call audio cleanly.** Put the phone on speaker next to the mic, or use a Twilio call recording
   (announce it if you record). Keep the real ringtone and the real Hangul speech in — the first 10–15 seconds must
   be visibly a real call, not acted, and the first voice must be Haru's.
2. **Record the HUD separately and cleanly.** `npm start` → `http://localhost:3000/` in a 16:9 window (1440×810 or
   1280×720), browser at 100 % zoom. For the two-call arc you can record the `▶ 2회차 리플레이 · KO` button (or
   `· EN`) and cut between it and the real phone call — keep at least one real phone call in the cold open.
3. **Capture the moments that prove memory:** (a) the promise card flipping to `첫마디로 물어봄 ✓` at call #2's
   first line, (b) the observation/summary items flashing in, (c) the RECOVERY ladder lighting 1 → 2 → 3 with the
   countdown bar draining. These three shots do the judging for you.
4. **Two real calls, same number, two different nights** — record Call #1 first (promise), wait a few minutes
   (or use a due date of "tomorrow"), confirm the promise card exists, then record Call #2. The local simulator
   reuses the same logic, so you can rehearse the timing there before the real calls.
5. **Timing check:** total must be **≤ 2:59**. Every block above is sized for 2:40; if you run long, cut from
   0:15 (what it is) and 1:55 (architecture), never from the opening call or the "she remembers" moment.
6. **YouTube:** upload as Public; title and description as in the hard rules above; pin a comment with the number
   judges can call and the local simulator command (`npm install && npm start`).
7. **No AI voiceover** — your own voice, your own English.
