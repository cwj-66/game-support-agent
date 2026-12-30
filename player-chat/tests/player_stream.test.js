import assert from 'node:assert/strict'
import test from 'node:test'
import { consumeEvents, StreamError } from '../src/sse.js'

test('SSE terminates at done even when the connection stays open', { timeout: 1500 }, async () => {
  let cancelled = false
  const response = new Response(new ReadableStream({
    start(controller) {
      const bytes = new TextEncoder().encode(
        ':heartbeat\r\n\r\ndata: {"type":"delta","text":"你好🐱"}\r\n\r\ndata: {"type":"done"}\r\n\r\n'
      )
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
    },
    cancel() { cancelled = true },
  }))
  const received = []
  await consumeEvents(response, event => received.push(event))
  assert.deepEqual(received, [{ type: 'delta', text: '你好🐱' }, { type: 'done' }])
  assert.equal(cancelled, true)
  assert.equal(response.body.locked, false)
})

test('SSE error preserves the server reason, partial flag, and retry delay', async () => {
  const response = new Response('data: {"type":"error","code":"queue_timeout","partial":true,"retry_after":5}\n\n')
  await assert.rejects(consumeEvents(response, () => {}), err =>
    err instanceof StreamError && err.code === 'queue_timeout' && err.partial && err.retryAfter === 5)
})

test('an interrupted stream cannot look like a successful answer', async () => {
  const response = new Response('data: {"type":"delta","text":"部分回复"}\n\n')
  await assert.rejects(consumeEvents(response, () => {}), { code: 'stream_interrupted' })
})

test('the last event may be split across data lines and have no trailing blank line', async () => {
  const response = new Response('data: {"type":"done",\ndata: "response":"已核对"}')
  const events = []
  await consumeEvents(response, event => events.push(event))
  assert.deepEqual(events, [{ type: 'done', response: '已核对' }])
})
