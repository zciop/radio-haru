import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createOpenAiLlm } from '../server/llm.mjs'
import { createStore, createClipStore } from '../server/store.mjs'
import { createDj } from '../server/dj.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

function sseResponse(chunks) {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(`data: ${JSON.stringify(c)}\n\n`))
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  })
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

test('OpenAI streaming: tokens stream, tool call is parsed and executed by the DJ', async () => {
  const calls = []
  const responses = [
    // Turn 1: text + play_song_clip tool call
    () =>
      sseResponse([
        { choices: [{ delta: { content: '오늘 밤엔 ' } }] },
        { choices: [{ delta: { content: '이 노래 어때요?' } }] },
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_1', type: 'function', function: { name: 'play_song_clip', arguments: '{"mood":' } },
                ],
              },
            },
          ],
        },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"quiet"}' } }] } }] },
      ]),
    // Turn 2 (after tool result): final line
    () => sseResponse([{ choices: [{ delta: { content: '잘 듣고 있어요.' } }] }]),
  ]

  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), auth: init.headers.authorization })
    return responses.shift()()
  }

  const llm = createOpenAiLlm({ apiKey: 'sk-test-not-real', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', fetchImpl })
  assert.equal(llm.configured, true)

  const dir = mkdtempSync(join(tmpdir(), 'haru-llm-'))
  try {
    const store = createStore(dir)
    const clips = createClipStore(join(root, 'public'))
    const dj = createDj({ store, clips, llm, publicBaseUrl: 'https://radio.example' })
    dj.openCall({ callerId: '+15550009999', lang: 'ko' })

    let text = ''
    const plays = []
    for await (const ev of dj.stream({ callerId: '+15550009999', text: '조용한 노래 틀어줘', lang: 'ko' })) {
      if (ev.type === 'text') text += ev.token
      if (ev.type === 'play') plays.push(ev)
    }

    assert.equal(text, '오늘 밤엔 이 노래 어때요?잘 듣고 있어요.')
    assert.equal(plays.length, 1)
    assert.match(plays[0].source, /\/clips\/quiet-01\.wav$/)
    assert.equal(calls.length, 2)
    assert.equal(calls[0].url, 'https://api.openai.com/v1/chat/completions')
    assert.equal(calls[0].auth, 'Bearer sk-test-not-real')
    assert.equal(calls[0].body.stream, true)
    assert.equal(calls[0].body.model, 'gpt-4o-mini')
    assert.ok(calls[0].body.tools.some((t) => t.function.name === 'play_song_clip'))
    assert.ok(calls[0].body.tools.some((t) => t.function.name === 'save_promise'))
    // Second call includes the tool result
    const toolMsg = calls[1].body.messages.find((m) => m.role === 'tool')
    assert.ok(toolMsg)
    assert.match(toolMsg.content, /quiet-01\.wav/)
    dj.endCall('+15550009999')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LLM path: save_promise is held for Memory Permission and saved only after the caller says 네', async () => {
  const responses = [
    () =>
      sseResponse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_p',
                    type: 'function',
                    function: { name: 'save_promise', arguments: '{"text":"금요일에 산책하기","due_on":"2026-12-18"}' },
                  },
                ],
              },
            },
          ],
        },
      ]),
    () => sseResponse([{ choices: [{ delta: { content: '금요일에 산책하기. 이거 기억해 둘까요? 다음에 물어봐도 돼요?' } }] }]),
  ]
  const calls = []
  const fetchImpl = async (_url, init) => {
    calls.push(JSON.parse(init.body))
    return responses.shift()()
  }
  const llm = createOpenAiLlm({ apiKey: 'sk-test', fetchImpl })
  const dir = mkdtempSync(join(tmpdir(), 'haru-llm-'))
  try {
    const store = createStore(dir)
    const dj = createDj({ store, clips: createClipStore(join(root, 'public')), llm, publicBaseUrl: 'https://radio.example' })
    dj.openCall({ callerId: '+15550008888', lang: 'ko' })

    let askText = ''
    for await (const ev of dj.stream({ callerId: '+15550008888', text: '금요일에 산책할게요', lang: 'ko' })) {
      if (ev.type === 'text') askText += ev.token
    }
    assert.match(askText, /기억해 둘까요/)
    // The promise is NOT stored yet — the app holds it and asks the caller.
    assert.equal(store.getOpenPromise('+15550008888'), null)
    assert.equal(dj.getPendingConsent('+15550008888').text, '금요일에 산책하기')
    // The tool result told the model that consent is pending
    const toolMsg = calls[1].messages.find((m) => m.role === 'tool')
    assert.ok(toolMsg)
    assert.match(toolMsg.content, /"consent":"pending"/)

    // The caller says yes -> the deterministic consent handler writes the promise (no LLM call).
    let grantText = ''
    let meta = null
    for await (const ev of dj.stream({ callerId: '+15550008888', text: '네', lang: 'ko' })) {
      if (ev.type === 'text') grantText += ev.token
      if (ev.type === 'meta') meta = ev
    }
    assert.match(grantText, /기억하고 있을게요/)
    assert.ok(meta.toolCalls.includes('save_promise'))
    const saved = store.getOpenPromise('+15550008888')
    assert.equal(saved.text, '금요일에 산책하기')
    assert.equal(saved.due_on, '2026-12-18')
    assert.equal(saved.consent, 'granted')
    assert.equal(calls.length, 2)
    dj.endCall('+15550008888')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LLM error falls back to the local DJ brain instead of going silent', async () => {
  const llm = createOpenAiLlm({ apiKey: 'sk-test', fetchImpl: async () => new Response('{"error":"down"}', { status: 503 }) })
  const dir = mkdtempSync(join(tmpdir(), 'haru-llm-'))
  try {
    const store = createStore(dir)
    const quietLogger = { error: () => {} }
    const dj = createDj({ store, clips: createClipStore(join(root, 'public')), llm, publicBaseUrl: 'https://radio.example', logger: quietLogger })
    dj.openCall({ callerId: '+15550007777', lang: 'ko' })
    let text = ''
    let meta = null
    for await (const ev of dj.stream({ callerId: '+15550007777', text: '신나는 노래 틀어줘', lang: 'ko' })) {
      if (ev.type === 'text') text += ev.token
      if (ev.type === 'meta') meta = ev
    }
    assert.match(text, /신청곡/)
    assert.equal(meta.fallback, 'local_after_llm_error')
    dj.endCall('+15550007777')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
