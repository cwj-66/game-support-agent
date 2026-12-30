import { memo, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { CopyOutlined } from '@ant-design/icons'
import message from 'antd/es/message'

function TicketNumber({ id }) {
  async function copy() {
    try {
      await navigator.clipboard.writeText(id)
      message.success('已复制工单号')
    } catch { message.info('请手动复制工单号') }
  }
  return <button type="button" className="ticket-copy code" aria-label={`复制工单号 ${id}`}
    title="复制工单号" onClick={copy}>{id}<CopyOutlined aria-hidden="true" /></button>
}

const FADE_MS = 180
const COMMIT_MS = 32
const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

// The network delivers anything from single letters to whole paragraphs. Reveal
// them at a speed that follows the backlog and only ever changes gradually.
function usePacedText(text, live) {
  const [shown, setShown] = useState('')
  const target = useRef({ chars: [], live })
  useEffect(() => { target.current = { chars: Array.from(text), live } }, [text, live])
  useEffect(() => {
    let request
    let last = performance.now()
    let committedAt = 0
    let committed = null
    let count = 0
    let position = 0
    let speed = 40
    const tick = (now) => {
      const { chars, live: receiving } = target.current
      const elapsed = Math.max(0, now - last)
      last = now
      const backlog = chars.length - position
      // Text that arrived while the tab was hidden has nothing left to animate.
      if (backlog <= 0 || elapsed > 1000) position = chars.length
      else {
        const goal = receiving ? clamp(backlog / 0.6, 24, 150) : clamp(backlog / 0.5, 60, 240)
        speed += (goal - speed) * Math.min(1, elapsed / 250)
        position = Math.min(chars.length, position + speed * elapsed / 1000)
      }
      const next = Math.floor(position)
      if ((next !== count || committed !== chars) && now - committedAt >= COMMIT_MS) {
        count = next
        committed = chars
        committedAt = now
        setShown(chars.slice(0, next).join(''))
      }
      request = requestAnimationFrame(tick)
    }
    request = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(request)
  }, [])
  return shown
}

const graphemes = Intl.Segmenter && new Intl.Segmenter('zh', { granularity: 'grapheme' })

// Keep the delay chosen on insertion. Recomputing it on every delta would
// restart fades on letters the reader has already seen.
function Letter({ children, delay }) {
  const [initialDelay] = useState(delay)
  return <span className="ch" style={{ animationDelay: initialDelay + 'ms' }}>{children}</span>
}

function letters(value, offset, frame) {
  if (!frame || !graphemes || offset + value.length <= frame.end - 64) return value
  const from = Math.max(0, frame.end - 64 - offset)
  const cut = from ? graphemes.segment(value).containing(from).index : 0
  const result = [value.slice(0, cut)]
  const stagger = COMMIT_MS / Math.max(1, frame.end - frame.start)
  for (const { segment, index } of graphemes.segment(value.slice(cut))) {
    const pos = offset + cut + index
    result.push(<Letter key={pos} delay={Math.max(0, pos - frame.start) * stagger}>{segment}</Letter>)
  }
  return result
}

function inline(value, offset, frame) {
  const parts = []
  let cursor = 0
  for (const match of value.matchAll(/TK-[\w-]+|「我的工单」/g)) {
    const [token] = match
    parts.push(letters(value.slice(cursor, match.index), offset + cursor, frame))
    parts.push(token.startsWith('TK-')
      ? <TicketNumber key={match.index} id={token} />
      : <Link key={match.index} to="/tickets">{letters(token, offset + match.index, frame)}</Link>)
    cursor = match.index + token.length
  }
  parts.push(letters(value.slice(cursor), offset + cursor, frame))
  return parts
}

// Bold text and ticket rows inside one paragraph or list item.
function rich(text, offset, frame) {
  let at = offset
  // Only paired, standalone markers are bold. Preserve masks in identifiers
  // such as 138****5555 or AB**12 in both streamed and completed replies.
  return text.split(/(?<![\w*])\*\*(?!\s)([^*\n]+)(?<!\s)\*\*(?![\w*])/g).map((run, index) => {
    const Tag = index % 2 ? 'strong' : 'span'
    const start = at
    at += run.length + 2
    let cursor = 0
    const parts = []
    for (const match of run.matchAll(/(?:^|(?<=[。！？\n]))工单 TK-[\w-]+[^。\n]*。?/g)) {
      parts.push(inline(run.slice(cursor, match.index), start + cursor, frame))
      parts.push(<span className="handoff-line" key={match.index}>
        {inline(match[0], start + match.index, frame)}
      </span>)
      cursor = match.index + match[0].length
      while (/\s/.test(run.charAt(cursor))) cursor++
    }
    parts.push(inline(run.slice(cursor), start + cursor, frame))
    return <Tag key={index}>{parts}</Tag>
  })
}

const LIST_ITEM = /^[ \t]*(?:[-*•][ \t]+|(\d{1,2})(?:[.)][ \t]+|、[ \t]*))/

function splitBlocks(text) {
  const blocks = []
  let offset = 0
  let gap = true
  for (const line of text.split('\n')) {
    const at = offset
    offset += line.length + 1
    if (!line.trim()) { gap = true; continue }
    const last = blocks.at(-1)
    const marker = line.match(LIST_ITEM)
    if (marker) {
      const kind = marker[1] ? 'ol' : 'ul'
      const item = { offset: at + marker[0].length, text: line.slice(marker[0].length) }
      if (last?.kind === kind) last.items.push(item)
      else blocks.push({ kind, offset: at, start: Number(marker[1]) || undefined, items: [item] })
    } else if (last?.kind === 'p' && !gap) last.text += '\n' + line
    else blocks.push({ kind: 'p', offset: at, text: line })
    gap = false
  }
  return blocks
}

// Start the ticket row at the sentence boundary, even while its status is
// arriving. Never expose a partially received identifier as a copy target.
function formatReply(text, frame, complete) {
  const visible = complete ? text : text
    .replace(/(?:TK-[\w-]*|TK?|(?<!\*)\*|[\uD800-\uDBFF])$/, '')
    .replace(/(^|[。！？\n])工(?:单 ?)?$/, '$1')
    .replace(/「[^」\n]*$/, partial => '「我的工单」'.startsWith(partial) ? '' : partial)
    .replace(/(^|\n)[ \t]*(?:[-*•]|\d{1,2}[.)、]?)[ \t]*$/, '$1')
  return splitBlocks(visible).map(({ kind: Tag, offset, start, text: body, items }) => items
    ? <Tag key={offset} start={start}>
      {items.map(item => <li key={item.offset}>{rich(item.text, item.offset, frame)}</li>)}
    </Tag>
    : <p key={offset}>{rich(body, offset, frame)}</p>)
}

function LiveReply({ text, live, onSettled }) {
  const shown = usePacedText(text, live)
  const [frame, setFrame] = useState({ start: 0, end: shown.length })
  if (frame.end !== shown.length) setFrame({ start: Math.min(frame.end, shown.length), end: shown.length })

  const complete = !live && shown === text
  useEffect(() => {
    if (!complete) return
    const timer = setTimeout(onSettled, FADE_MS + 80)
    return () => clearTimeout(timer)
  }, [complete, onSettled])

  return <div className="streaming-reply" style={{ '--fade-time': FADE_MS + 'ms' }}>
    {formatReply(shown, frame, complete)}
  </div>
}

export default memo(function StreamingText({ text, animate, live, onSettled, literal }) {
  if (literal) return inline(text, 0, null)
  if (!animate) return formatReply(text, null, true)
  return <LiveReply text={text} live={live} onSettled={onSettled} />
})
