import { useCallback, useEffect, useRef, useState } from 'react'
import { newRequestId } from './api'

const POLL_INTERVAL = 3000
const POLL_TIMEOUT = 10000
export const SYSTEM_PREFIX = '【系统提示】'
export const TRANSFERRING = SYSTEM_PREFIX + '正在转接人工客服'
const JOINED = SYSTEM_PREFIX + '人工客服已接入'
const LEGACY_NOTICES = new Set([
  TRANSFERRING, JOINED, SYSTEM_PREFIX + '本次接待已结束',
  SYSTEM_PREFIX + '还在吗？5 分钟内没有回复会结束接待',
  SYSTEM_PREFIX + '长时间没有回复，本次接待已结束',
])

export function isNotice(msg) {
  return msg?.role === 'agent' && msg.isHuman &&
    (msg.isSystem === true || (msg.isSystem == null && LEGACY_NOTICES.has(msg.content)))
}

function incomingReplies(history, cursor) {
  const shifted = history.length < cursor.count ||
    (cursor.lastId && cursor.lastId !== history[cursor.count - 1]?.id)
  return history.slice(shifted ? 0 : cursor.count)
    .filter(m => m.role === 'assistant' && (m.is_human || m.is_system))
    .filter(m => !(m.is_system && m.content === TRANSFERRING))
    .map(m => ({
      id: m.id ? 'staff:' + m.id : newRequestId(),
      role: 'agent', content: m.content, isHuman: true, isSystem: m.is_system,
    }))
}

// A failed history read must not discard the last replies, even if the status
// endpoint has already reported the end of the conversation.
export function usePlayerHandoff({ apiFetch, sessionId, saved, setMessages, onClosed }) {
  const [handoff, setHandoff] = useState(() => saved.humanMode ? {
    id: saved.handoffId, joined: saved.joined,
  } : null)
  const [reconnecting, setReconnecting] = useState(false)
  const cursor = useRef({ count: saved.seenHistoryCount || 0, lastId: saved.seenHistoryLastId })
  const active = Boolean(handoff)
  const closing = Boolean(handoff?.closing)
  const handoffId = handoff?.id
  const revision = handoff?.revision || 0

  const reset = useCallback(() => {
    cursor.current = { count: 0 }
    setReconnecting(false)
    setHandoff(null)
  }, [])
  const enter = useCallback((id, question) => {
    const notices = []
    if (question) notices.push({ id: newRequestId(), role: 'user', content: question })
    notices.push({ id: newRequestId(), role: 'agent', isHuman: true, isSystem: true, content: TRANSFERRING })
    setMessages(prev => [...prev, ...notices])
    setHandoff({ id })
  }, [setMessages])

  useEffect(() => {
    if (!active) return
    let cancelled = false
    let controller
    const poll = async () => {
      if (controller || cancelled) return
      controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), POLL_TIMEOUT)
      const { signal } = controller
      try {
        const reply = await apiFetch(`/chat/reply/${sessionId}`, { signal })
        if (cancelled || reply.status === 401) return
        const status = reply.ok ? await reply.json() : null
        if (cancelled) return
        if (handoffId && status?.handoff_id && status.handoff_id !== handoffId) {
          reset()
          onClosed('本次接待已结束，请开始新对话。')
          return
        }
        // A stable tail ID lets idle chats avoid downloading the whole thread.
        // Always fetch on closure so the final reply and notice are delivered together.
        const unchanged = !closing && status?.human_active && handoffId && handoffId === status.handoff_id
          && status.latest_message_id && status.latest_message_id === cursor.current.lastId
        if (!unchanged) {
          const res = await apiFetch(`/chat/history/${sessionId}`, { signal })
          if (cancelled || res.status === 401) return
          if (res.status === 403 || res.status === 404) {
            reset()
            onClosed('接待记录已不可用，请开始新对话。')
            return
          }
          if (!res.ok) throw new Error()
          const data = await res.json()
          if (cancelled) return
          if (!Array.isArray(data.messages)) throw new Error()
          const history = data.messages
          const incoming = incomingReplies(history, cursor.current)
          cursor.current = { count: history.length, lastId: history.at(-1)?.id }
          if (incoming.length) {
            setMessages(prev => {
              const seen = new Set(prev.map(m => m.id))
              return [...prev, ...incoming.filter(m => !seen.has(m.id))]
            })
          }
          if (closing || (data.human_active ?? status?.human_active) === false) {
            reset()
            onClosed()
            return
          }
        }
        setReconnecting(!status)
        if (status) setHandoff(prev => {
          if (!prev) return null
          const id = prev.id || status.handoff_id
          const deadline = status.idle_deadline || null
          if (prev.id === id && prev.deadline === deadline && prev.joined === status.joined) return prev
          return { ...prev, id, joined: status.joined, deadline }
        })
      } catch {
        if (!cancelled) setReconnecting(true)
      } finally {
        clearTimeout(timeout)
        controller = null
      }
    }
    poll()
    const timer = setInterval(poll, POLL_INTERVAL)
    window.addEventListener('online', poll)
    window.addEventListener('focus', poll)
    return () => {
      cancelled = true
      clearInterval(timer)
      controller?.abort()
      window.removeEventListener('online', poll)
      window.removeEventListener('focus', poll)
    }
  }, [apiFetch, active, closing, handoffId, revision, onClosed, reset, sessionId, setMessages])

  return {
    active, closing, reconnecting, cursor, enter, reset,
    handoffId, joined: handoff?.joined, deadline: handoff?.deadline,
    delivered: () => setHandoff(prev => prev && ({ ...prev, deadline: null, revision: revision + 1 })),
    markClosed: () => setHandoff(prev => prev && ({ ...prev, closing: true })),
  }
}

export const hasJoined = messages => messages.some(m => isNotice(m) && m.content === JOINED)
