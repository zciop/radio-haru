# Radio Haru (하루) — a late-night radio DJ who remembers you

**Twilio Voice AI Hackathon 2027** · Track 2: **The Voice-First NPC**
**License:** [MIT](./LICENSE) — the license file sits at the top of this repository, as the rules require
**Twilio number (judges can call):** _+1 (555) 000-0000 — placeholder · 배포 전 교체 예정 (to be replaced with the live US number before deployment)_ · **Demo video:** `video-script-en.md` (YouTube URL to be added before submission)

> Call at 2 a.m. and **Haru (하루)** picks up — a warm, unhurried late-night radio DJ. She remembers your last call,
> asks how the week went, takes one song request and plays a 15-second clip, and invites **one small promise** you make
> to yourself ("I'll take a walk on Friday"). **She asks before she keeps anything** ("이거 기억해 둘까요?" — yes / just for
> tonight / no), **forgets on the spot** when you say "잊어 주세요", and never lets a call run past a **300-second safety cap**.
> Next time you call, she opens with the promise — but only if you said she could keep it.

| | |
|---|---|
| **Node** | 22+ (built and tested on Node 24) |
| **Dependencies** | `ws` only (OpenAI is called with built-in `fetch`; no SDK needed) |
| **Event bindings** | Twilio Conversation Relay via `<ConversationRelay>` TwiML + WebSocket JSON protocol |
| **Reply engine** | OpenAI (streaming + tools) when `OPENAI_API_KEY` is set · deterministic **local DJ brain** otherwise |
| **Language** | Korean ↔ English auto-detected from every utterance (Hangul vs Latin ratio, `server/language.mjs`). Replies, recovery copy, the stored language trait and the next call's `<ConversationRelay language>` follow the caller. An explicit `--lang ko` / `?lang=ko` still works as the starting language. |
| **Memory Permission** | Haru asks before she keeps a memory: "이거 기억해 둘까요? 다음에 물어봐도 돼요?" → **네 / 오늘만 / 아니요** (or DTMF 1 / 2 / 3). Only "네" is saved; "오늘만" and "아니요" are not stored and stay out of the next call. **No answer = not stored** (privacy-safe default). The consent log is content-free (`server/consent.mjs`, `consents` in `memory.json`). |
| **Forget** | "잊어 주세요" / "그거 지워" / "forget that" deletes the last memory (or withdraws a pending question) **immediately**; "다 잊어 줘" / "forget everything" wipes everything Haru keeps about the caller — promises lose their text, observations/summaries/call-log lines mentioning it are removed, and only a content-free `forgotten` entry remains. |
| **Call time safety cap** | Soft wrap-up line at **240 s**, warm close + `{type:'end'}` at **300 s** (`MAX_CALL_SECONDS`, `SOFT_WRAP_SECONDS`; `0` disables). Shown live in the HUD (`통화 시간 캡`). |
| **Memory** | JSON store under `data/` — profiles (traits, observations, summaries, consents) + promises |
| **Live HUD** | Split simulator dashboard: call transcript + mic/silence countdown on the left; `traits / observations / summaries`, `promises` + Memory Permission panel, the `1 → 2 → 3 → 4` recovery ladder and the call-cap meter updating live on the right. HUD frames (`type:'hud'`) are sent only to simulator connections (`?hud=1`), never to Twilio. |
| **Two-call replay** | One click (`▶ 2회차 리플레이 · KO` / `▶ 2-call replay · EN`) in the web simulator runs the whole arc: call #1 asks permission and saves a promise, hangs up, call #2 opens with that promise. |
| **Works offline** | Yes: web simulator at `/`, CLI simulator (`npm run sim`), **97 automated tests** |

```bash
npm install
npm test          # 97 tests (63 v2 + 34 v3: spoken ledger, promise callback, thread-hold, metrics, Agent Connect adapter)
npm start         # http://localhost:3000  → local web simulator (talks the real Conversation Relay WebSocket protocol)
npm run sim       # CLI simulator (same protocol) — use --caller demo-caller --lang ko or --script "…;…"
```

No Twilio account and no OpenAI key are needed to run and test the whole conversation locally.

---

## v3 — Spoken Consent Ledger · Promise Contract · Thread-hold · Measured relay craft (implemented in code)

> **Nothing is deployed or claimed as measured yet.** `GET /api/metrics` returns server-side numbers labelled `local-simulator` until a real call is made; no latency figure in this README is an end-to-end call claim.

| v3 feature | What it does (and where) |
|---|---|
| **R-1 · Spoken Consent Ledger** | "뭐 기억하고 있어?" → Haru reads back **only what you said yes to**, oldest → newest, by number: `네가 '네'라고 해 준 것만 들려줄게요. 지금 두 개예요. 첫째, 화요일이 힘들었다. 둘째, 금요일에 산책하기. 이게 전부예요. 지우고 싶으면 번호로 말해요.` "첫 번째 지워" → `지웠어요. 이제 하나만 남았어요.` (promise, observation, summary and call-log line are scrubbed — `store.forgetLedgerIndex` → `forget`). DTMF `1–5` within 15 s of the read deletes that item too. This turn is handled by the deterministic gate **before any LLM call** (`dj.mjs` `handleMemoryControl` → `streamLlm` is never reached); consent answers, ledger reads/deletes, callback contract/opt-out and callback outcome never touch the model. HUD: `MEMORY LEDGER` panel. |
| **R-2 · Promise Contract** | "금요일 밤 열 시에 산책 갔는지 전화해 줘" → Haru reads the contract back: time, question, and how to stop her (`네, 금요일 밤 열 시에 제가 전화해서 물어볼게요. 산책 다녀오셨어요? 받기 싫으시면 안 받으셔도 돼요. 그만이라고 말씀하시면 다시는 먼저 걸지 않아요.`) → **only after '네'** is a callback scheduled (`scheduled_calls.json`). Rules: one promise per caller (a second supersedes), **quiet hours 23:00–08:00 local (`HARU_TZ`, default Asia/Seoul) are never called** — the due time moves to the next 08:00 and the contract says so — **at most 2 attempts** with a 10-minute retry, **"그만 전화해 줘"** is a permanent opt-out (`traits.no_outbound`, cancels the promise), forgetting wipes scheduled calls, and a process-wide ceiling of 6 outbound calls per hour. The outbound call (`server/outbound.mjs`) uses Twilio REST `Calls.json` with `/twiml?scheduled=<id>`; the WS `setup` carries `scheduled`, and `dj.openCall({scheduledId})` opens with `여보세요, 하루예요. 약속한 금요일 밤 열 시예요. 산책 다녀오셨어요?` (or the TAC `initiateOutboundConversation` path). The first real answer becomes a guilt-free outcome (`did` / `didnt` / `unknown`). HUD: `PROMISE CALLBACK` card. |
| **Thread-hold** | If the caller cuts in, the next normal reply ends with `아, 그리고 아까 하던 말 — …` (the interrupted tail, ≤ 70 chars, one-shot; `server/thread-hold.mjs`, wired in `relay-session.mjs` and `tac-session.mjs`). Control turns (forget, opt-out, consent answers, ledger) discard the pending resume. |
| **Measured relay craft** | `GET /api/metrics` → `promptToFirstTokenMs`, `promptToLastTokenMs`, `callConnectMs`, `interruptToNextTokenMs` (nearest-rank p50/p95, `n`, min/max), `interrupts`, `resumes`, `recoveries`, each labelled `source: local-simulator | relay | tac`. Definitions: prompt→first token = final `prompt` WS frame received → first `text` token sent (server-side; Twilio STT/TTS sits outside); call connect = `POST /twiml` → WS `setup`; interrupt→next token = `interrupt` frame → first token of the next reply. HUD header shows it live. `npm run sim:measure` drives 12 turns + 5 interrupt cycles over the local WebSocket (after `POST /twiml`) and writes `evidence/latency-sim-<date>.json` with `source: local-simulator`. |
| **Agent Connect adapter (`HARU_RUNTIME=tac`)** | `server/tac-session.mjs` + `server/tac.mjs`: the same DJ brain on TAC callbacks using only the verified `twilio-agent-connect@2.8.0` surface (`onMessageReady`, `onInterrupt.utteranceUntilInterrupt`, `voiceChannel.onDtmf / onCallStatus / onCallEnded`, `sendResponse`, `initiateOutboundConversation`, `TACServer`). **Known limits from the 2.8.0 typings**: no audio `play` API → the 15-second song clip is not played on TAC (Haru still says the clip intro); no silence event → the adapter owns the 4-stage silence timer itself. The package is an **optional dependency**, imported dynamically only when `HARU_RUNTIME=tac`; without it startup fails with `npm install twilio-agent-connect@^2.8.0` (Node >= 22.13 for TAC). The default stays **Conversation Relay** until a real TAC call is verified — do not write "Built with Agent Connect" before then. |

**New environment variables**

| Variable | Default | Meaning |
|---|---|---|
| `HARU_RUNTIME` | `relay` | `relay` (Twilio Conversation Relay — default) or `tac` (Agent Connect adapter) |
| `HARU_TZ` | `Asia/Seoul` | Time zone for callback parsing, labels and quiet hours (23:00–08:00) |
| `SCHEDULER_ENABLED` | `true` | `false` disables the callback scheduler loop |
| `SCHEDULER_INTERVAL_MS` | `30000` | Scheduler tick interval |
| `METRICS_SOURCE` | `local-simulator` (or `relay` when `TWILIO_VOICE_PUBLIC_DOMAIN` is set) | Label returned by `/api/metrics` |
| `HARU_VOICE_EN` | `HARU_VOICE` | Voice id for English calls |

**Try it locally (no keys):** `npm start` → open `/?hud=1` → call, say "화요일이 힘들었어요" → "네" → "금요일에 산책할게요" → "네" → "뭐 기억하고 있어?" → two numbered items → "첫 번째 지워" → one item. Then "3분 뒤에 전화해 줘" → contract → "네" → the `PROMISE CALLBACK` card appears (with no Twilio credentials the scheduler logs `outbound_not_configured`; scheduling rules are covered by `tests/callback.test.mjs` with a fake outbound).

**Honest limits (v3):** no real call has been measured yet — every number is `local-simulator`; the scheduler has only been exercised with a fake outbound adapter; TAC has not made a real call (adapter tested with a fake channel only); "길게 이어 말하기" resume is one-shot and ≤ 70 characters by design.

---

## 1. Why this fits the judging criteria (5 criteria, equal weight)

| Criterion | What the judges will see |
|---|---|
| **Technological implementation** | Twilio **Conversation Relay** voice (TwiML `<ConversationRelay>` at `POST /twiml` + WebSocket at `/ws`) on Node 22+, token-streamed replies (`{type:'text', token, last}`), **interrupt cancellation** (`AbortController`), a **4-stage silence timer** (`1 → 2 → 3 → 4`: three recovery steps + warm close), **per-utterance Korean/English detection** (`server/language.mjs`) that flips the reply language, the stored profile trait and the next call's TwiML language, a deterministic **Memory Permission gate** with a content-free consent log (`server/consent.mjs`), **immediate forget**, a **300-second call time cap** (240 s soft wrap-up), two custom tools (`play_song_clip`, `save_promise`) that emit a Conversation Relay `play` message / hold a promise for consent, a structured **listener memory store** (traits · observations · summaries · promises · consents), and simulator-only **`hud` frames** that push every memory/promise/consent/recovery change to the live dashboard. Optional OpenAI streaming with `tool_calls`, with automatic fallback to the built-in local DJ brain (the same consent gate applies to the model's `save_promise`). |
| **Design** (natural for a real caller: turn-taking, voice, error handling) | §6 — a **4-stage silence & misrecognition recovery** that always sounds like Haru, never like an error dialog: soft retry → paraphrase-and-confirm → another route (DTMF or SMS) → warm close. Turn Detection is on in the TwiML; interruptions are handled, not punished. In the simulator the 1→2→3→4 ladder, the silence countdown, the consent panel and the call-cap meter are visible live, so the mechanism is seen, not just described. |
| **Potential impact** (a memorable experience people want to call back) | The whole product is the **second call**. The promise saved on call #1 **with the caller's permission** is the reason to call #2 — demonstrated live in the video with the same phone number, two real calls, and one click (`2회차 리플레이`) in the simulator. Declining ("오늘만" / "아니요") or forgetting ("잊어 주세요") is honored and the topic never comes up again. |
| **Innovation** (beyond a standard support bot) | Not a support bot and not an AI companion: a **ritual** — late-night radio in the Korean 심야 라디오 tradition, where the DJ knows the regulars. The differentiator is **Memory Permission**: most agents remember more; Haru asks before she keeps anything, forgets on the spot, and hangs up gently at 5 minutes. English-speaking callers can walk in mid-ritual: Haru answers in English from the first English sentence and remembers that too. |
| **Presentation** | A 2:40 video that opens on the real call (first 10–15 s), not on a slide deck. Script: [`video-script-en.md`](./video-script-en.md). The split HUD at `/` gives the judge a second screen where "she really remembers" is visible at a glance. |

**Track:** Track 2 — The Voice-First NPC (a persona/character that lives in real-time calls).

---

## 2. The two-call arc (what the demo proves)

| | Call #1 (Tue 1:40 a.m.) | Call #2 (Fri 11:20 p.m.) |
|---|---|---|
| Opener | "여보세요, 하루예요. 오늘 밤은 좀 어떠세요?" (first-time caller) | **"여보세요… 금요일에 산책하기라고 하셨잖아요. 갔다 오셨어요?"** — she opens with the promise |
| Middle | Asks how the week went; caller mentions a rough Tuesday | "지난번에 화요일이 힘들었다고 하셨죠. 이번 주는 좀 나으세요?" (memory of the observation) |
| Request | Caller asks for something quiet | Caller asks for an upbeat song → `play_song_clip("upbeat")` |
| Promise | **"금요일에 산책할게요."** → Haru asks **"금요일에 산책하기. 이거 기억해 둘까요? 다음에 물어봐도 돼요?"** → caller **"네"** → `save_promise("금요일에 산책하기", due 2026-12-18, consent: granted)` | "오늘은 저녁에 따뜻한 거 먹을게요" → asked and saved for next call |
| Close | "다음에 또 걸어 주세요. 하루는 여기 있어요." | "그럼 다음 주에 또 봬요." |

Two things make call #2 work:

1. **The listener memory store** (`server/store.mjs` → `data/memory.json`) — after each call a one-line summary is
   saved for that caller, along with observations ("화요일이 힘들었다", "upbeat 분위기의 노래를 신청했다") and traits
   (e.g. preferred language). `openCall()` reads the memory and opens with the promise first, then an observation,
   and `buildSystemPrompt()` injects the same memory into the system prompt for OpenAI replies. The structure
   (traits / observations / summaries / consents) mirrors Twilio Conversation Memory so it can be swapped for the managed store.
   In the web simulator the `▶ 2회차 리플레이` / `▶ 2-call replay` button replays this exact arc in one tap: call #1
   asks permission and saves the promise, hangs up, call #2 opens with it, and the HUD's promise card flips to `첫마디로 물어봄 ✓`.
2. **A tiny structured promise store** (`data/promises.json`) — `save_promise` writes
   `{ caller, text, due_on, consent: 'granted', created_at, status }` **only after the caller said yes**. At the start
   of the next call it is read so Haru can quote the promise **exactly** ("금요일에 산책하기"), even though the
   summary was paraphrased. A declined promise ("오늘만" / "아니요") never reaches this file.

---

## 3. Architecture

```mermaid
flowchart LR
  Caller([Caller dials US number]) -->|PSTN| Num["Twilio Phone Number"]
  Num -->|"POST /twiml"| TwiML["server/app.mjs<br/>TwiML &lt;ConversationRelay&gt;"]
  TwiML -->|"wss://domain/ws"| WS["Conversation Relay WebSocket"]
  Num <-->|"STT ⇄ TTS · interrupts · DTMF"| WS

  subgraph App["server/ (Node 22+, ws)"]
    Relay["relay-session.mjs<br/>setup · prompt · dtmf · interrupt · error"] --> DJ["dj.mjs<br/>Haru brain (OpenAI or local)<br/>Memory Permission gate · forget"]
    Relay --> Timer["silence-timer.mjs<br/>3.0s → 3.5s → 3.5s → 3.5s"]
    Relay --> Cap["call cap<br/>240s soft · 300s hard"]
    DJ --> Tools["play_song_clip · save_promise"]
    DJ --> LLM["llm.mjs (OpenAI-compatible streaming + tools)"]
    Relay --> Persona["persona.mjs + recovery.mjs + consent.mjs<br/>prompt · recovery copy · DTMF · consent/forget rules"]
  end

  Tools --> Store[("data/memory.json · data/promises.json · data/calls.json")]
  Persona --> Relay
  Tools -->|"Conversation Relay {type:'play'}"| WS
  Clips["/clips/*.wav (public/clips)"] --- WS
  Sim["Web simulator / · CLI npm run sim"] -.->|"same WS protocol"| WS
  OnAir["ON AIR page /onair"] --- Store
```

### Server files

| File | What it does |
|---|---|
| `server/index.mjs` | Entry point (`npm start`): boots the server and prints URLs. |
| `server/app.mjs` | HTTP + WebSocket server: `/twiml`, `/ws`, `/sms` (alias `/webhook`), `/conversation-relay-callback`, `/health`, `/api/onair`, `/api/memory`, static simulator + clips. |
| `server/relay-session.mjs` | Conversation Relay protocol state machine: `setup` → greeting, `prompt` (partial `last:false` ignored; consent answers bypass the backchannel classifier while a question is pending) → streamed reply, `dtmf` → answer (1/2/3 answer a pending consent question), `interrupt` → abort stream, `error` → jump to Stage 3. Runs the **call time safety cap** (240 s soft wrap-up, 300 s warm close + `end`). Tracks recovery stage/reason/keyword, the call clock and pushes simulator-only `{type:'hud', event, snapshot}` frames. |
| `server/consent.mjs` | Rule classifier for Memory Permission answers (`ne / today only / no` — granted · session_only · denied, ko + en) and forget requests ("잊어 주세요" → last, "다 잊어 줘" → all). `CONSENT_DTMF` maps 1/2/3. |
| `server/dj.mjs` | Haru's brain. Local rule-based mode: memory greeting, **Memory Permission gate** (promise and personal observations are held as a pending candidate and stored only after "네"; "오늘만"/"아니요"/no answer are never stored), **immediate forget** ("잊어 주세요" / "다 잊어 줘"), promise extraction + due date (Korean and English weekdays), mood → song clip, radio ritual turn sequence. Auto-detects the utterance language, switches reply language, persists the `language` trait and yields a `language` event for the HUD. OpenAI mode: streaming + `play_song_clip` / `save_promise` tool calls (the same consent gate holds the promise), falls back to local on error. |
| `server/llm.mjs` | OpenAI-compatible `/chat/completions` SSE streaming client + tool schemas. |
| `server/persona.mjs` | System prompt, greetings, Stage 1–4 recovery copy (ko/en), Memory Permission questions/answers, forget lines, call-cap lines, DTMF answers, SMS reply. Mirrors [`prompts/haru-persona.md`](./prompts/haru-persona.md). |
| `server/language.mjs` | Per-utterance Korean/English detection from the transcript (Hangul syllables vs Latin letters); returns `null` for numbers/silence so the session language is kept. |
| `server/recovery.mjs` | Filler/backchannel/too-short classification, keyword extraction for Stage-2 paraphrase, tokenization. |
| `server/silence-timer.mjs` | Per-conversation timers: 3.0 s → Stage 1, 3.5 s → Stage 2 → 3 → 4 + `end`. Failed turns jump one stage immediately. Injectable clock for tests. |
| `server/store.mjs` | Atomic JSON memory store (traits · observations · summaries · content-free `consents`), promise store (only `consent: 'granted'` promises are saved), call log, **`forget` / `forgetLatest` / `forgetCaller`** erasure (promise text blanked to a tombstone, observations/summaries/call-log lines scrubbed), ON AIR snapshot (caller ids masked), clip manifest loader. |
| `server/twilio.mjs` | TwiML builders (`<ConversationRelay>`, `<Message>`) and Twilio request signature validation (HMAC-SHA1). |
| `server/sim-cli.mjs` | CLI simulator over the real WebSocket (`npm run sim`). |
| `scripts/make-clips.mjs` | Generates the four original 15-second synthetic clips + `public/clips/manifest.json` (`npm run clips`). |

### Conversation Relay message flow

| Direction | Message | Notes |
|---|---|---|
| Twilio → server | `{type:'setup', sessionId, from, customParameters}` | `from` (or `customParameters.caller`) is the caller key; server sends greeting as `text` tokens then starts the 3.0 s clock and the call-time cap clocks. |
| Twilio → server | `{type:'prompt', voicePrompt, last}` | `last:false` partial transcripts are ignored. `last:true` → classify → reply or recovery. While a Memory Permission question is pending, "네 / 오늘만 / 아니요" are treated as real answers (not backchannels). |
| Twilio → server | `{type:'dtmf', digit}` | Stage 3 route; answers immediately and resets recovery. During a pending consent question 1 = yes · 2 = just for tonight · 3 = no. |
| Twilio → server | `{type:'interrupt'}` | Aborts the pending stream (`AbortController`) and restart the 3.0 s clock. |
| Twilio → server | `{type:'error'}` | Skips straight to Stage 3, then warm close. |
| server → Twilio | `{type:'text', token, last}` | Token stream; `last:true` ends Haru's turn. |
| server → Twilio | `{type:'play', source, interruptible:true, preemptible:true}` | Plays the 15 s HTTPS clip URL from `/clips/*.wav`. |
| server → Twilio | `{type:'end'}` | Graceful hang-up after Stage 4. |

### TwiML attributes (`POST /twiml`)

| Attribute | Value | Why |
|---|---|---|
| `url` | `wss://<TWILIO_VOICE_PUBLIC_DOMAIN>/ws` | Conversation Relay socket (set via `<Parameter name="caller">` and `lang`). |
| `language` | `ko-KR` / `en-US` — follows the caller's stored language trait (e.g. `en-US` after a call where they spoke English). `HARU_LANGUAGE` / `HARU_LANGUAGE_EN` set the defaults. |
| `ttsProvider` / `voice` | `ElevenLabs` (`HARU_TTS_PROVIDER`) / voice id (`HARU_VOICE`, default `cgSgspJ2msm6clMCkdW9`) | Warm female radio-DJ voice. |
| `turnDetection` | `true` | Semantics-aware end-of-turn. |
| `speechTimeout` | `1800` (`HARU_SPEECH_TIMEOUT`) | Radio pace. |
| `interruptible` | `any` | Caller can always talk over the DJ. |

---

## 4. Twilio setup — step by step

> **Trial accounts cannot use Conversation Relay.** Upgrade the account (credit card) before building — the
> hackathon's **$25 promo code** covers the spend. Request it through the credit-request form linked from the
> hackathon's Devpost page (the evidence folder has screenshots of the form fields).

1. **Upgrade** the Twilio account and **buy a US local number** (US numbers are available to Korean accounts).
2. **Point the number** at `https://<your-domain>/twiml` (Voice → "A call comes in" → Webhook, POST).
3. **Environment variables** (`.env` locally or the host's project settings):

```bash
PORT=3000
TWILIO_VOICE_PUBLIC_DOMAIN=your-domain.ngrok.app   # no https:// — used for wss://…/ws in TwiML
TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_AUTH_TOKEN=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx  # enables Twilio signature validation on /twiml, /sms
TWILIO_PHONE_NUMBER=+1XXXXXXXXXX
# Optional real LLM (streaming + tools). Without it, the local DJ brain answers.
OPENAI_API_KEY=...
OPENAI_MODEL=gpt-4o-mini
OPENAI_BASE_URL=https://api.openai.com/v1
# Optional tuning
HARU_VOICE=...
HARU_TTS_PROVIDER=ElevenLabs
HARU_LANGUAGE=ko-KR
HARU_LANGUAGE_EN=en-US
HARU_SPEECH_TIMEOUT=1800
SILENCE_DELAYS_MS=3000,3500,3500,3500
MAX_CALL_SECONDS=300     # hard call-time cap (warm close + end); 0 disables it
SOFT_WRAP_SECONDS=240    # gentle wrap-up line before the hard cap
DATA_DIR=./data
LLM_MODE=auto            # auto | local | openai
```

4. **Run locally / behind a tunnel**:

```bash
npm install
npm run dev                      # or npm start
ngrok http 3000                  # then set TWILIO_VOICE_PUBLIC_DOMAIN to the ngrok host and restart
```

When `TWILIO_AUTH_TOKEN` is set, requests to `/twiml` and `/sms` without a valid `X-Twilio-Signature` are rejected
with 403 (`REQUIRE_TWILIO_SIGNATURE=false` disables it for local experiments).

### Local web simulator & Live Call HUD (no Twilio needed)

Open `http://localhost:3000/` after `npm start`:

- **Left — the call.** "전화 걸기" opens a real WebSocket to `/ws` and sends the same `setup` JSON Conversation Relay
  sends. Typing a message sends `{type:'prompt', voicePrompt, last:true}`; partial transcripts, DTMF (`1`–`3`) and
  interrupts follow the same protocol. The mic row shows where the call is (listening / thinking / Haru speaking /
  ended) with the live countdown to the next recovery stage.
- **Right — the live HUD.** Every server-side change arrives as a `{type:'hud', event, snapshot}` frame (`?hud=1`,
  simulator only — Twilio connections never see it):
  - **기억 MEMORY** — `traits`, `observations`, `summaries`, plus the per-utterance language meter (KO% / EN% of the
    last utterance and the detected language). New items flash as they appear.
  - **약속 PROMISES · MEMORY PERMISSION** — the consent panel shows the pending question (`기억 동의 대기`) or the latest
    decision (`기억 허가 ✓` · `오늘만 · 저장 안 함` · `적어 두지 않음` · `무응답 · 저장 안 함` · `잊음 ✓`) and a
    content-free decision log. The open promise card shows `기억 허가 ✓` and flips to `첫마디로 물어봄 ✓` the moment
    Haru opens call #2 with it; a forgotten promise appears only as a `(지워진 기억 — 내용 없음)` tombstone.
  - **침묵·오인식 복구 RECOVERY 1→2→3** — a four-step ladder (soft retry → paraphrase & confirm → DTMF / SMS →
    warm close) with the active step glowing, the trigger reason (silence / misrecognition / technical error / call cap),
    a recovery log, the silence countdown bar and the **통화 시간 캡** meter (240 s soft · 300 s hard).
- **원클릭 데모 replayer** — `▶ 2회차 리플레이 · KO` and `▶ 2-call replay · EN` run the whole two-call arc for you:
  call #1 (rough day → consent question → "네" → song request → "금요일에 산책할게요" → consent question → "네") , hang up, then call #2
  from the same fresh caller ID so Haru's first line is that promise. After the replay the call stays live so you can
  keep talking.
- **Quick chips for consent & forget** — `네, 기억해 줘요` · `오늘만 얘기할래요` · `아니요` · `잊어 주세요` · `다 잊어 줘`
  (EN: `Yes, remember it` · `Just for tonight` · `No` · `Forget that` · `Forget everything`), so the three-way consent
  and the immediate forget can be shown with one tap.
- **Auto language switching** — start the call in `자동 감지 (Auto)`, or with an explicit language. Whatever the
  caller types, `server/language.mjs` scores Hangul vs Latin letters: "Hello, how is your night going?" flips the reply,
  the recovery copy, the HUD badge and the stored `language` trait to English; a Korean sentence flips it back. The
  next call's TwiML `<ConversationRelay language>` follows the trait (`en-US` / `ko-KR`).
- **Silence & misrecognition on demand** — stay quiet after Haru finishes to watch the real server-side
  3.0 s → Stage 1 → Stage 2 → Stage 3 → warm close, or send `음...` / `um...` three times to climb the ladder
  immediately (1 → 2 → 3).
- Use the same caller ID twice to see call #2 open with call #1's promise even without the replay button.
- The `/onair` page shows promise cards and call summaries (masked numbers).

`npm run sim` does the same in the terminal:

```bash
npm run sim -- --caller demo-caller --lang ko
npm run sim -- --caller demo-caller --script "화요일이 힘들었어요;금요일에 산책할게요;신나는 노래 듣고 싶어요"
```

---

## 5. What Haru remembers — and how she is allowed to remember it

| Memory type | Examples from Radio Haru | Stored in | Consent |
|---|---|---|---|
| **Traits** (preference) | preferred language (`{language:'ko'}` / `{language:'en'}` — updated automatically from the last utterance) | `data/memory.json` → `profiles[caller].traits` | preference only, not a personal memory |
| **Observations** | "화요일이 힘들었다" (asked), "upbeat 분위기의 노래를 신청했다" (call note), "약속을 했다: 금요일에 산책하기" (after yes) | `profiles[caller].observations` (last 20) | personal observations are asked; call notes (song played, promise asked again) are operational |
| **Summaries** | "통화: 화요일이 힘들었어요 · 약속: 금요일에 산책하기" | `profiles[caller].summaries` (last 10), written at call end | declined/unanswered sentences are filtered out |
| **Our own structured promise** | `{ text: "금요일에 산책하기", due_on: "2026-12-18", status: "open", consent: "granted" }` | `data/promises.json` | **only after "네"** |
| **Consent log** | `{ kind, status, at }` — `granted` / `session_only` / `denied` / `unanswered` / `revoked` / `forgotten` | `profiles[caller].consents` (last 50) | content-free: never stores the text |

**Memory Permission (ask before remembering)** — `server/consent.mjs` + the gate in `server/dj.mjs`:

| Step | What happens | Haru's line (KO / EN) |
|---|---|---|
| Candidate | A promise ("금요일에 산책할게요") or a personal observation ("화요일이 힘들었어요") is **held**, not stored | — |
| Question | Haru asks permission (one question) | "금요일에 산책하기. 이거 기억해 둘까요? 다음에 물어봐도 돼요?" / "A walk on Friday. Want me to remember that? I can ask you next time." |
| **네** (yes) | Saved now (`consent: 'granted'`), HUD chip `기억 허가 ✓` | "제가 기억하고 있을게요. 다음에 또 들려주세요." / "I'll keep that for you. See you next time." |
| **오늘만** (just for tonight) | **Not stored**, summary excludes it, never brought up again | "그건 오늘만 기억할게요. 다음에는 안 물어볼게요." / "Just for tonight — I won't bring it up next time." |
| **아니요** (no) | **Not stored** | "네, 알겠어요. 적어 두지 않을게요." / "Okay — I won't write that down." |
| No answer (hang-up / other sentence) | Privacy-safe default: **not stored** (`unanswered`) | — |
| DTMF during the question | 1 = yes · 2 = just for tonight · 3 = no | same lines as above |
| **잊어 주세요** / "그거 지워" / "forget that" | Withdraws a pending question (`revoked`) or deletes the last stored memory **immediately**: promise text blanked to a `forgotten` tombstone, matching observations removed, summaries and call-log lines scrubbed, in-call transcript replaced with `(forgotten)` | "네, 방금 말씀은 적어 두지 않을게요. 다시는 안 꺼낼게요." / "Done — it's gone. I won't bring it up again." |
| **다 잊어 줘** / "forget everything" | `store.forgetCaller()` — observations, summaries, traits cleared, promises removed, call log rows for the caller removed, call count reset; only a content-free `all: forgotten` entry remains | "알겠어요. 오늘 처음 전화하신 것처럼 있을게요." / "Okay. I'll talk to you like it's our first call." |

The same gate applies in OpenAI mode: when the model calls `save_promise`, the app returns
`{ saved: false, consent: 'pending', question }` and the promise is written only after the caller answers (handled
deterministically, so a model cannot skip the question).

Rules we follow (and the judge can see it in the repo):

- No sensitive data (health, finance, IDs, addresses). Haru never asks for them; the local DJ and the system prompt
  both say so.
- To forget a caller mid-call, the caller just says "잊어 주세요" / "다 잊어 줘" — no admin step needed. The old
  manual way (deleting the caller's entry in `data/memory.json` / `data/promises.json`) still works.
- The ON AIR page (`/onair`) masks caller IDs (`+1***4567`), hides forgotten promises, and shows only promise text, summary and timestamps.
- Memory is used **for warmth, not for surveillance**: Haru quotes what the caller said, never what they didn't —
  and never what they told her not to keep.

---

## 6. The design piece: 4-stage silence & misrecognition recovery (1 → 2 → 3 → 4: three recovery steps + warm close)

**Rule zero — stay in character.** Every recovery line is Haru's, in radio register ("잠깐 전파가 약한가 봐요…"),
never a system message ("Sorry, I didn't understand that.").

| Signal | How we know it | Stage triggers |
|---|---|---|
| **Silence** | After Haru's `last:true` the session starts a timer per conversation (`server/silence-timer.mjs`). | 3.0 s → Stage 1 · 3.5 s more → Stage 2 · 3.5 s more → Stage 3 · 3.5 s more → warm close + `{type:'end'}` |
| **Misrecognition / non-answer** | Conversation Relay has no transcript confidence, so `server/recovery.mjs` classifies the text: `backchannel` ("음", "어", "네"…), `too_short`, `unclear` (repeat of Haru's last word), `empty`. | Any of these → one failed turn → next stage immediately (1st failed turn → Stage 1, 2nd → Stage 2, 3rd → Stage 3, 4th → warm close) |
| **Interrupt** | `{type:'interrupt'}` | **Not** a failure. Abort the stream, listen; if the caller then says nothing for 3.0 s → Stage 1 |
| **Technical error** | `{type:'error'}` message | Skip straight to Stage 3, then 3.5 s → warm close |

**Stage 1 — Soft retry (3.0 s silence / 1st misrecognition)**
> KR: "여보세요? …아직 거기 계세요? (가볍게 웃으며) 다시 한 번, 편하게 말씀해 주셔도 돼요."
> EN: "Hello? … Are you still there? (soft laugh) Take your time — say that again for me."

**Stage 2 — Paraphrase and confirm (3.5 s later / 2nd failed turn)**
> KR: "제가 잘 못 들었나 봐요. …{핵심어}라고 하신 거, 맞죠? 맞으면 '네'라고 말씀해 주세요."
> If nothing was captured: "제가 놓쳤어요. 미안해요." (never invent a keyword) then Stage 3.
> A binary confirm ("네", "맞아요", "yes") restores the turn.

**Stage 3 — Another route (DTMF / SMS)**
> KR: "오늘은 전파가 영 안 좋네요. …1번 누르시면 신청곡, 2번은 사연, 3번은 그냥 인사예요. 번호를 눌러 주셔도 되고, 문자로 보내 주셔도 좋아요."

DTMF digits 1–3 are answered immediately (`dtmfAnswer`), and SMS to the same number hits `POST /sms` (also
`/webhook`) which records the message as an observation and replies with TwiML `<Message>`.

**Stage 4 — Warm close (3.5 s later)**
> KR: "오늘은 여기까지 들을게요. 늦은 밤, 잘 쉬세요. 하루는 내일 밤에 또 여기 있을게요." → `{type:'end'}`

All copy lives in `server/persona.mjs` (and is documented in [`prompts/haru-persona.md`](./prompts/haru-persona.md))
so it can be edited without touching logic. Timings are injectable (`SILENCE_DELAYS_MS`) and tested with a fake clock.

---

## 7. Demo video (2:40 — script: [`video-script-en.md`](./video-script-en.md))

- **0:00–0:15 — real call, not a slide:** phone ringing, Haru: "여보세요, 하루예요…"
- 0:15–0:45 — the promise from call #1 is quoted back at the start of call #2.
- 0:45–1:25 — song request → 15 s clip plays → promise saved.
- 1:25–1:55 — recovery in action: a deliberate silent pause → Stage 1 → Stage 2 confirm.
- 1:55–2:15 — architecture on screen: Conversation Relay, memory store, tools.
- 2:15–2:40 — why people call back; repo URL; "하루는 여기 있어요."

Rules to respect: **under 3:00**, first 10–15 seconds are actual call footage, the participant narrates (own voice,
no AI narration), public YouTube, license file visible at the top of the repo.

---

## 8. Repo layout

```
radio-haru/
├── README.md                  ← this file
├── LICENSE                    ← MIT
├── video-script-en.md         ← 2:40 English video script
├── evidence/                  ← screenshots of the $25 credit-request form fields
├── prompts/
│   └── haru-persona.md        ← Haru's persona, system prompt, recovery copy, Memory Permission copy (ko/en)
├── server/
│   ├── index.mjs              ← entry point (npm start)
│   ├── app.mjs                ← HTTP + WebSocket server, TwiML, TwiML signature validation
│   ├── relay-session.mjs      ← Conversation Relay protocol state machine + call time cap
│   ├── dj.mjs                 ← Haru brain: memory greeting, local rules, Memory Permission gate, forget
│   ├── consent.mjs            ← consent (네 / 오늘만 / 아니요) & forget (잊어 주세요 / 다 잊어 줘) classifier
│   ├── llm.mjs                ← OpenAI-compatible streaming + tools
│   ├── persona.mjs            ← system prompt + all spoken copy
│   ├── recovery.mjs           ← classifier, keyword extraction, recovery lines
│   ├── silence-timer.mjs      ← per-conversation stage timers
│   ├── store.mjs              ← memory/promise/consent/call JSON stores, forget erasure + clip manifest
│   ├── twilio.mjs             ← TwiML builders + signature validation
│   ├── language.mjs           ← per-utterance Korean/English detection (Hangul vs Latin ratio)
│   ├── sim-cli.mjs            ← CLI simulator (npm run sim)
│   ├── config.mjs             ← environment configuration (incl. MAX_CALL_SECONDS / SOFT_WRAP_SECONDS)
├── scripts/make-clips.mjs     ← regenerates public/clips (npm run clips)
├── public/
│   ├── simulator/index.html   ← split Live Call HUD + Memory Permission panel + call-cap meter + one-click replay
│   ├── onair/index.html       ← ON AIR demo page
│   └── clips/                 ← 4 × 15 s original WAV clips + manifest.json
├── data/                      ← runtime JSON (git-ignored): memory.json · promises.json · calls.json
└── tests/                     ← node:test suites (npm test, 63 tests)
    ├── consent.test.mjs · call-cap.test.mjs   ← Memory Permission / forget / 300 s cap / 4-stage ladder
    ├── recovery.test.mjs · silence-timer.test.mjs · store.test.mjs · dj.test.mjs
    ├── language.test.mjs · hud.test.mjs · llm.test.mjs · twilio.test.mjs · server.test.mjs
```

---

## 9. Costs and constraints

- **Upgrade required**: Conversation Relay does not run on trial accounts. Expected real spend after the **$25
  promo code**: US local number ≈ $1.15/month + voice minutes used in testing/demo + LLM tokens (cents for
  `gpt-4o-mini`; **$0** in local DJ mode) + Conversation Relay TTS/STT per minute. Keep test calls short; watch the
  Twilio Console usage page. Per-minute rates are not claimed here — check the Twilio Console.
- **Call time safety cap (implemented)**: `MAX_CALL_SECONDS=300` hard cap and `SOFT_WRAP_SECONDS=240` soft wrap-up line.
  At 240 s Haru says "오늘은 이 정도면 충분할 것 같아요. 다음에 또 들려주세요." (call continues); at 300 s she says the
  warm close line and the server sends `{type:'end'}`. Set `MAX_CALL_SECONDS=0` to disable. Covered by
  `tests/call-cap.test.mjs` with a fake clock (exact 239 / 240 / 299 / 300 s boundaries) and a WebSocket end-to-end test.
- **Not implemented yet**: a per-caller daily call cap (3 calls/day) and a daily minute budget that would force
  `LLM_MODE=local` — listed under "What's next". Judging window default stays the local DJ brain ($0 LLM).
- **Keep the number and the server alive through the judging window** (2/4–2/16): a judge may call at any time.
- The clips are original synthetic tones generated by `scripts/make-clips.mjs` (no copyrighted audio).

---

## 10. Hackathon 5 principles × baseline (why this is not a generic chatbot)

Official Stage Two criteria — **Technological implementation · Design · Potential impact · Innovation/Idea · Presentation** (equal weight).
Baseline = a generic support chatbot / memoryless voice bot that answers FAQs and says "Sorry, I didn't understand."

| Principle | Baseline (generic chatbot / memoryless bot) | Radio Haru | Where it is proven | Honest status (2026-12-26) |
|---|---|---|---|---|
| ① One concrete pain, one line | "24/7 support, AI answers" | "At 2 a.m. there is no one to talk to and the radio only listens — call the late-night DJ who remembers you." | README §1, `video-script-en.md` cold open | script ✅ · real call ⬜ |
| ② Automatic / human approval / silence | remembers everything silently, or nothing at all; interrupts are treated as errors | **Automatic**: phone answering, 15 s clip playback, call summary. **Human approval**: "이거 기억해 둘까요? 다음에 물어봐도 돼요?" → only "네" saves (DTMF 1/2/3 work too). **Silence**: interruptions are never punished, 4-stage ladder, warm close, 300 s cap | `server/consent.mjs` + gate in `server/dj.mjs`; `tests/consent.test.mjs` (11 tests); `tests/call-cap.test.mjs` | implementation + unit tests 🧪 · real call ⬜ |
| ③ Refusal reason → rule | "Sorry, I didn't understand." / ignores "no" | Every refusal becomes a rule: **"오늘만" / "아니요" → not stored**, kept out of the summary and out of call #2's first line; **"잊어 주세요" → immediate erase**; the failed-turn type (`backchannel` / `too_short` / `unclear`) selects the next recovery stage; "잊어 주세요" during a pending question withdraws it | `tests/consent.test.mjs`, `tests/recovery.test.mjs`, `tests/silence-timer.test.mjs` | 🧪 |
| ④ Baseline comparison + open limits | demo only, no comparison, no limits | Same scripted scenario on both: call #1 (rough day → promise → permission) then call #2 (opens with the promise), 3.0 s silence × 4 stages, one misrecognition, one English sentence. Radio Haru: first line = the promise only if approved, 4-stage ladder, KO↔EN switch, one-tap replay. **Real-call success-rate numbers are not claimed yet** — see §11 | 63 `node:test` tests; simulator `▶ 2회차 리플레이` | unit/integration 🧪 · real-call metrics ⬜ |
| ⑤ Original evidence, log, first 15 s | slide deck, no real call | The video opens on a real call (first 10–15 s, no title card); the live HUD streams memory · promises · consent · recovery · call cap in real time; `▶ 2회차 리플레이` reproduces the two-call arc in one click | `video-script-en.md`; `public/simulator/index.html` | script + HUD 🧪 · real call ⬜ |

---

## 11. Limits & unverified items (stated plainly)

| Item | Status (2026-12-26) |
|---|---|
| **Real phone call** | ⬜ **Not made yet.** Twilio Conversation Relay needs an upgraded account (Trial is not supported) and a US number; both are pending (§4). Everything here is verified **locally**: the web/CLI simulator speaks the real Conversation Relay WebSocket protocol, and **63 automated tests** pass (`npm test`, Node 24). No live-call audio has been recorded. |
| **Phone number** | ⬜ Placeholder `+1 (555) 000-0000` (배포 전 교체 예정). The live US number replaces it before deployment — README, Devpost "phone number" field and the YouTube pinned comment will match. |
| **Per-minute rates** | ❓ Twilio / Conversation Relay / ElevenLabs / OpenAI per-minute and token costs are not claimed here — check the Twilio Console Usage page. US local number ≈ $1.15/month (from the earlier Console check). |
| **Speech recognition** | Conversation Relay carries no STT confidence score, so misrecognition is inferred from the text (fillers, too-short, echoes) and the caller's repair cues. A fluent mis-transcription that reads like a sentence can pass as an answer. |
| **Song clips** | 15-second original synthetic audio generated by `scripts/make-clips.mjs` — not licensed music. |
| **Memory store** | Single-server JSON files under `data/` (not a multi-tenant production store). The structure mirrors Twilio Conversation Memory so it can be swapped. |
| **Cost safety** | ✅ Call time cap implemented (240 s soft / 300 s hard, `tests/call-cap.test.mjs`). ⬜ Per-caller daily call cap (3) and daily minute budget are **not** implemented yet. |
| **SMS route** | `POST /sms` is implemented (records the message, replies with `<Message>`), but US A2P 10DLC registration is ❓ unverified — Stage 3 works with DTMF 1–3 alone. |
| **Hosted HTTPS/WSS domain** | ⬜ Not deployed yet. `TWILIO_VOICE_PUBLIC_DOMAIN` and the webhook settings are documented in §4. |
| **Consent scope** | Memory Permission gates the **promise** and personal observations (e.g. "화요일이 힘들었어요"). Operational call notes ("upbeat 분위기의 노래를 신청했다", "지난 약속을 다시 물어봤다") and the one-line call summary are automatic; all of them are erased by "잊어 주세요" / "다 잊어 줘". |
| **"잊어 주세요" scope** | Deletes the **last** stored memory (or withdraws a pending question). Older memories are erased by repeating it or by "다 잊어 줘" (whole caller). |

---

## 12. License

MIT — see [`LICENSE`](./LICENSE). You may reuse the persona prompt, the recovery copy and the code with attribution.
Twilio, Conversation Relay and Conversation Memory are trademarks of Twilio Inc.
