import Glass from '../components/Glass'
import { displayText } from '../displayText'
import { demoFetch } from '../access'
import { lazy, Suspense, useState, useRef, useEffect, useCallback } from 'react'
import Input from 'antd/es/input'
import message from 'antd/es/message'
import SupportDrawer from '../components/SupportDrawer'
import HumanRequestDrawer from '../components/HumanRequestDrawer'
import { ArrowUpOutlined, ArrowDownOutlined, CustomerServiceOutlined, UserOutlined, AppstoreOutlined, CopyOutlined, CheckOutlined, CloseCircleOutlined, DoubleRightOutlined } from '@ant-design/icons'
import { API_BASE } from '../config'
import { getStoredPlayer, getStoredToken, newRequestId, readError } from '../api'
import usePlayerApi from '../usePlayerApi'
import { hasJoined, isNotice, SYSTEM_PREFIX, TRANSFERRING, usePlayerHandoff } from '../playerHandoff'
import { consumeEvents } from '../sse'
import { useAuth } from '../auth'
import { ExamplePanel, TracePanel } from '../components/DemoPanels'
import StreamingText from '../components/StreamingText'
import BrandMark from '../components/BrandMark'
import { DEMO_SCENARIOS } from '../demoScenarios'
import './ChatPage.css'
const AccountProfileDrawer = lazy(() => import('../components/AccountProfileDrawer'))

const MESSAGE_LIMIT = 2000
const ACTION_TIMEOUT = 20000
// 兜底超时：服务端排队上限 60s + 执行上限 90s，之外再留余量；正常情况由服务端先给出明确结果
const SEND_TIMEOUT = 180 * 1000

/** 根据 HTTP 状态码返回可读错误信息 */
const getHttpErrorMessage = (status) => {
  if (status === 401) return '登录已过期，请到「测试账号」页重新选择账号'
  if (status === 403) return '无权访问该会话，请刷新页面重试'
  if (status === 409) return '上一条消息仍在处理，请等待完成后再操作。'
  if (status === 429) return '提问太频繁，请稍后再试。'
  if (status === 503) return '服务繁忙，请稍后再试。'
  if (status >= 500) return '服务端错误，请稍后重试'
  return '请求失败，请稍后重试。'
}

/** 失败后右侧状态：区分服务繁忙、排队超时、频率限制等真实原因 */
const traceErrorFor = (code, status) => {
  if (code === 'quota_exhausted') return '对话体验额度已用完。'
  if (code === 'server_busy' || code === 'capacity_unavailable') return '服务繁忙，本轮未进入处理。'
  if (code === 'queue_timeout') return '排队等待超时，本轮未开始处理。'
  if (code === 'rate_limited' || status === 429) return '提问太频繁，本轮未提交。'
  if (code === 'session_busy' || status === 409) return '上一条消息仍在处理。'
  if (code === 'agent_timeout') return '本轮处理超时，已停止。'
  if (code === 'turn_cancelled') return '本轮已停止。'
  if (code === 'stream_interrupted') return '回复中断，未收到完整执行记录。'
  return '本轮未完成。'
}

// Event handlers stamp ids and start times with this; never called while rendering.
const clock = () => Date.now()

const newSessionId = (uid) => `${uid}_${newRequestId()}`

const STAGE_TEXT = { reasoning: '正在分析问题', tool_exec: '正在查询', generate: '正在整理回复' }
const TOOL_SUBJECT = { lookup_account: '账号资料', check_ticket: '工单记录', query_knowledge: '帮助文档' }
// Hold the first few letters so a reply never opens on one lonely character.
const FIRST_TEXT_LENGTH = 6

const DEFAULT_REPLY = '抱歉，这次没有答上来，请换个说法再问一次。'
const HUMAN_OFFER_REPLY = '这个问题我处理不了，需要转人工客服吗？'
const TICKET_OFFER_REPLY = '需要为这个问题创建工单吗？'

const resolveDisplayReply = (data) => {
  if (data.response?.trim()) return data.response
  if (data.human_offer) return HUMAN_OFFER_REPLY
  if (data.ticket_offer) return TICKET_OFFER_REPLY
  return DEFAULT_REPLY
}

/** 进入聊天时的客服开场白 */
const INITIAL_MESSAGES = [
  {
    id: 1,
    role: 'agent',
    content: '你好，我是游戏客服助手。可以帮你查询账号和工单进度。',
  },
]

function readConversation(uid) {
  try { return JSON.parse(sessionStorage.getItem(`demo-chat:${uid}`)) || {} }
  catch { return {} }
}

function restoreMessages(saved) {
  if (!Array.isArray(saved.messages) || !saved.messages.length) return INITIAL_MESSAGES
  return saved.messages.map(msg => {
    if (!msg.loading && (saved.pendingReply == null || msg.id !== saved.pendingReply)) return msg
    const partial = !msg.loading && msg.content ? msg.content + '\n\n' : ''
    return { ...msg, loading: false, content: partial + '页面刷新中断了这次回复，请重新发送问题。' }
  })
}

function HandoffCountdown({ deadline }) {
  const [now, setNow] = useState(clock)
  useEffect(() => {
    const timer = setInterval(() => setNow(clock()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.ceil((Date.parse(deadline) - now) / 1000)
  if (!(seconds > 0 && seconds <= 60)) return null
  return <p role="timer" className="handoff-deadline">如未回复，接待将在 {seconds} 秒后结束</p>
}

function Greeting({ text }) {
  const split = text.indexOf('。') + 1
  return <div className="greeting">
    <span className="welcome-mark" aria-hidden="true">
      <BrandMark size={44} />
      <svg viewBox="0 0 64 56" fill="none" strokeLinecap="round" strokeWidth="2.4">
        <path d="M50 9l3-5m1 10 6-2" stroke="#536fed" />
        <path d="M6 35v6m-3-3h6" stroke="#8c9ee5" />
      </svg>
    </span>
    <div><h2>{text.slice(0, split || text.length)}</h2>{split > 0 && <p>{text.slice(split)}</p>}</div>
  </div>
}

function PanelButton({ side, open, toggle }) {
  const name = side === 'left' ? '快捷提问' : '运行轨迹'
  const label = (open ? '收起' : '展开') + name
  return <Glass className="panel-button" title={label} aria-label={label}
    aria-expanded={open} aria-controls={side === 'left' ? 'chat-examples' : 'chat-execution'} onClick={toggle}>
    <svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.75" fill="none" aria-hidden="true">
      <rect x="2.5" y="3.5" width="19" height="17" rx="3.25" />
      <path d={side === 'left' ? 'M9 4v16' : 'M15 4v16'} />
      <rect className="panel-fill" x={side === 'left' ? 4.5 : 17} y="5.5" width="2.5" height="13" rx="1" stroke="none" fill="currentColor" opacity=".38" />
    </svg>
  </Glass>
}

function CopyReply({ text }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])
  const label = copied ? '已复制' : '复制回复'
  return <button type="button" className="copy-reply" title={label} aria-label={label} onClick={async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
    } catch { message.info('请选中回复后手动复制') }
  }}>{copied ? <CheckOutlined /> : <CopyOutlined />}</button>
}

function ChatPage() {
  // The visual tail can continue briefly after the response has completed.
  const [replyId, setReplyId] = useState(null)
  const finishReveal = useCallback(() => setReplyId(null), [])
  const [leftOpen, setLeftOpen] = useState(true)
  const [traceOpen, setRightOpen] = useState(null)
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [compactLayout, setCompactLayout] = useState(() => window.matchMedia('(max-width: 1100px)').matches)
  useEffect(() => {
    const media = window.matchMedia('(max-width: 1100px)')
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => {
      setCompactLayout(media.matches)
      setReduced(motion.matches)
      if (motion.matches) setReplyId(null)
    }
    motion.addEventListener('change', update)
    media.addEventListener('change', update)
    return () => {
      motion.removeEventListener('change', update)
      media.removeEventListener('change', update)
    }
  }, [])

  const { player } = useAuth()
  const apiFetch = usePlayerApi()
  const [saved] = useState(() => readConversation(player.uid))
  const [sessionId, setSessionId] = useState(() => saved.sessionId || newSessionId(player.uid))
  const [messages, setMessages] = useState(() => restoreMessages(saved))
  const [input, setInput] = useState(saved.input || (saved.pendingReply != null && saved.retry?.text) || '')
  const [retry, setRetry] = useState(saved.retry || null)
  const [sending, setSending] = useState(false)
  const [ending, setEnding] = useState(false)
  const [ended, setEnded] = useState(saved.ended || false)
  const [trace, setTrace] = useState(saved.trace || null)
  const [traceError, setTraceError] = useState(() =>
    saved.pendingReply != null || (Array.isArray(saved.messages) && saved.messages.some(m => m.loading))
      ? traceErrorFor('stream_interrupted') : saved.traceError || '')
  const [startedAt, setStartedAt] = useState(0)
  // idle / connecting / queued / running：只有服务端确认入场后才进入 running
  const [phase, setPhase] = useState('idle')
  const [queuePosition, setQueuePosition] = useState(null)
  const [ticketOffer, setTicketOffer] = useState(saved.ticketOffer || null)
  const [humanOffer, setHumanOffer] = useState(saved.humanOffer || null)
  const [ticketConfirming, setTicketConfirming] = useState(false)
  const [humanConfirming, setHumanConfirming] = useState(false)
  const [reporting, setReporting] = useState(false)
  const [directDraft, setDirectDraft] = useState(null)
  const [directError, setDirectError] = useState('')
  const [pendingTransfer, setPendingTransfer] = useState(saved.pendingTransfer || null)
  const [restoring, setRestoring] = useState(Boolean(saved.pendingTransfer && !saved.humanMode && !saved.ended))
  const directTrigger = useRef(null)
  const [profileOpen, setProfileOpen] = useState(null)
  const profileTrigger = useRef(null)
  const [hasNew, setHasNew] = useState(false)
  const [examplesOpen, setExamplesOpen] = useState(false)
  const [profile, setProfile] = useState(player)
  const [profileLoading, setProfileLoading] = useState(false)

  const lastScroll = useRef(0)
  const threadRef = useRef(null)
  const threadInnerRef = useRef(null)
  const pinnedRef = useRef(true)
  const composerRef = useRef(null)
  const inputRef = useRef(null)
  const examplesTrigger = useRef(null)
  const [focusAfterExamples, setFocusAfterExamples] = useState(false)
  const controllerRef = useRef(null)
  const onClosed = useCallback((error) => {
    setEnded(true)
    setTicketOffer(null)
    setHumanOffer(null)
    if (error) message.warning(error)
  }, [])
  const handoff = usePlayerHandoff({ apiFetch, sessionId, saved, setMessages, onClosed })
  const { active: humanMode, handoffId, joined, cursor, enter, reset } = handoff
  const busyConfirming = ticketConfirming || humanConfirming || reporting || restoring

  useEffect(() => () => controllerRef.current?.abort(), [])

  useEffect(() => {
    try {
      // Logout clears storage before the router unmounts this screen. A final
      // state update from an expired request must not recreate its chat.
      if (!getStoredToken() || getStoredPlayer()?.uid !== player.uid) return
      sessionStorage.setItem(`demo-chat:${player.uid}`, JSON.stringify({
        sessionId, messages, input, trace, humanMode, ended, ticketOffer, humanOffer,
        retry, pendingTransfer, pendingReply: sending ? retry?.thinkingId : undefined,
        traceError, handoffId, joined, seenHistoryCount: cursor.current.count, seenHistoryLastId: cursor.current.lastId,
      }))
    } catch { /* Conversation remains usable if browser storage is unavailable. */ }
  }, [player.uid, sessionId, messages, input, trace, traceError, sending, retry, pendingTransfer,
      humanMode, handoffId, joined, cursor, ended, ticketOffer, humanOffer])

  // If navigation interrupted confirmation, check the existing handoff first.
  // Never resubmit a write simply because the page was opened again.
  useEffect(() => {
    if (!restoring) return
    let cancelled = false
    const recover = async () => {
      try {
        const res = await apiFetch(`/chat/reply/${sessionId}`, { signal: AbortSignal.timeout(ACTION_TIMEOUT) })
        if (!res.ok) return
        const data = await res.json()
        if (cancelled || !data.human_active) return
        enter(data.handoff_id, pendingTransfer.text)
        if (pendingTransfer.text) setInput('')
        setPendingTransfer(null)
        setHumanOffer(null)
        setTicketOffer(null)
        setTraceError('')
        setRetry(null)
      } catch {
        if (!cancelled) message.warning('未能确认转接状态，请稍后重试。')
      } finally {
        if (!cancelled) setRestoring(false)
      }
    }
    recover()
    return () => { cancelled = true }
  }, [apiFetch, enter, pendingTransfer, restoring, sessionId])

  // Follow new content only while the reader sits at the bottom; otherwise offer a jump back.
  useEffect(() => {
    const thread = threadRef.current
    const inner = threadInnerRef.current
    if (!thread || !inner) return undefined
    const observer = new ResizeObserver(() => {
      if (!thread.clientHeight) return
      if (pinnedRef.current) {
        thread.scrollTop = thread.scrollHeight
        lastScroll.current = thread.scrollTop
      } else setHasNew(true)
    })
    observer.observe(inner)
    observer.observe(thread)
    return () => observer.disconnect()
  }, [])

  const onThreadScroll = () => {
    const thread = threadRef.current
    if (!thread) return
    thread.toggleAttribute('data-scrolled', thread.scrollTop > 1)
    const remaining = thread.scrollHeight - thread.scrollTop - thread.clientHeight
    const up = thread.scrollTop < lastScroll.current
    lastScroll.current = thread.scrollTop
    if (remaining <= 1 || (!up && remaining <= 24)) {
      pinnedRef.current = true
      setHasNew(false)
    } else if (up) {
      pinnedRef.current = false
    }
  }

  const jumpToLatest = () => {
    const thread = threadRef.current
    pinnedRef.current = true
    setHasNew(false)
    thread?.scrollTo({ top: thread.scrollHeight, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }

  useEffect(() => {
    if (!profileOpen || !player?.uid) return undefined
    let cancelled = false
    const load = async () => {
      setProfileLoading(true)
      try {
        const res = await demoFetch(`${API_BASE}/demo/players`)
        if (!res.ok) return
        const data = await res.json()
        const fresh = Array.isArray(data)
          ? data.find((p) => p.uid === player.uid)
          : null
        if (!cancelled && fresh) setProfile(fresh)
      } catch {
        // 接口失败时沿用登录时缓存的档案
      } finally {
        if (!cancelled) setProfileLoading(false)
      }
    }
    load()
    return () => {
      cancelled = true
    }
  }, [profileOpen, player?.uid])

  const updateAgentMsg = (thinkingId, content, loading, isHuman = false) => {
    setMessages((prev) =>
      prev.map((msg) =>
        msg.id === thinkingId
          ? { ...msg, content, loading, isHuman }
          : msg,
      ),
    )
  }

  // The server counts Unicode code points, whereas textarea.maxLength counts UTF-16 units.
  const textToSend = input.trim()
  const excess = Array.from(textToSend).length - MESSAGE_LIMIT
  const handleSend = async () => {
    const text = textToSend
    if (!text || excess > 0 || !canConfirm || controllerRef.current) return
    pinnedRef.current = true
    // Keep both the server idempotency key and the existing bubbles on retry,
    // including after the user reloaded the tab or switched accounts.
    const retrying = retry?.text === text && retry.sessionId === sessionId
    const attempt = retrying ? retry : {
      text, sessionId, requestId: newRequestId(), userId: newRequestId(), thinkingId: newRequestId(),
    }
    const { requestId, userId, thinkingId } = attempt
    setRetry(attempt)
    setPendingTransfer(null)
    const userMsg = { id: userId, role: 'user', content: text }
    const waitingText = humanMode ? '等待客服回复' : '正在提交'
    const thinkingMsg = {
      id: thinkingId,
      role: 'agent',
      content: waitingText,
      loading: true,
      isHuman: humanMode,
    }

    setMessages((prev) => retrying && prev.some(msg => msg.id === thinkingId)
      ? prev.map(msg => msg.id === thinkingId ? thinkingMsg : msg)
      : [...prev, userMsg, thinkingMsg])
    setInput('')
    setReplyId(reduced ? null : thinkingId)
    setSending(true)
    setPhase('connecting')
    setQueuePosition(null)
    setStartedAt(clock())
    setTrace(null)
    setTraceError('')
    const controller = new AbortController()
    controllerRef.current = controller
    let timedOut = false
    const timeoutId = setTimeout(() => { timedOut = true; controller.abort() }, SEND_TIMEOUT)
    let streamedText = ''
    const queried = new Set()
    const showStep = (step) => { if (step && !streamedText) updateAgentMsg(thinkingId, step, true) }
    // Don't overwrite a newer draft typed while this request was running.
    const allowRetry = () => {
      setInput((current) => current || text)
    }

    try {
      const res = await apiFetch('/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_id: sessionId,
          message: text,
          client_request_id: requestId,
          ...(humanMode && { human_mode: true, handoff_id: handoffId }),
        }),
        signal: controller.signal,
      })
      if (!res.ok) {
        if (res.status === 401) return
        const err = await readError(res, getHttpErrorMessage(res.status))
        if (humanMode && err.code === 'human_closed') {
          setRetry(null)
          allowRetry()
          setMessages(prev => prev.filter(msg => msg.id !== userId && msg.id !== thinkingId))
          handoff.markClosed()
          message.warning('接待已结束，这条消息未发送。')
          return
        }
        setTraceError(traceErrorFor(err.code, res.status))
        updateAgentMsg(thinkingId, err.message, false)
        if (res.status !== 403) allowRetry()
        else setRetry(null)
        return
      }

      let data = null
      await consumeEvents(res, (event) => {
        if (event.type === 'queue') {
          if (event.status === 'queued') {
            setPhase('queued')
            setQueuePosition(Number.isInteger(event.position) ? event.position : null)
            updateAgentMsg(thinkingId, Number.isInteger(event.position) ? `排队中，前面还有 ${event.position - 1} 个问题` : '排队中', true)
          } else if (event.status === 'admitted') {
            setPhase('running')
            setQueuePosition(null)
            updateAgentMsg(thinkingId, '正在处理', true)
          }
        } else if (event.type === 'delta') {
          streamedText += event.text
          if (streamedText.length >= FIRST_TEXT_LENGTH) updateAgentMsg(thinkingId, streamedText, false)
        } else if (event.type === 'stage') {
          if (event.status === 'running') showStep(event.name === 'generate' && queried.size
            ? `已查询${[...queried].join('和')}，正在整理回复` : STAGE_TEXT[event.name])
          setTrace((prev) => {
            const detail = prev?.execution_trace || { stages: [], tools: [], source_count: 0 }
            const stages = [...detail.stages]
            if (event.status === 'running') stages.push({ ...event })
            else {
              const index = stages.findLastIndex((step) => step.name === event.name && step.status === 'running')
              if (index !== -1) stages[index] = { ...event }
            }
            return { ...prev, execution_trace: { ...detail, stages } }
          })
        } else if (event.type === 'tool') {
          const subject = TOOL_SUBJECT[event.name]
          if (subject && event.status === 'failed') queried.delete(subject)
          else if (subject) queried.add(subject)
          if (event.status === 'running' && queried.size) showStep(`正在查询${[...queried].join('和')}`)
          setTrace((prev) => {
            const detail = prev?.execution_trace || { stages: [], tools: [], source_count: 0 }
            const tools = [...detail.tools]
            const index = tools.findIndex((tool) => tool.id === event.id)
            if (index === -1) tools.push({ ...event })
            else tools[index] = { ...event }
            return { ...prev, execution_trace: { ...detail, tools } }
          })
        } else if (event.type === 'done') data = event
      })
      if (!data) throw new Error('未收到完整回复')
      setRetry(null)

      if (data.status === 'human_chat') {
        setMessages((prev) => prev.filter((m) => m.id !== thinkingId))
        setHumanOffer(null)
        setTicketOffer(null)
        if (!humanMode) enter(data.handoff_id || data.metadata?.handoff_id)
        else handoff.delivered()
        return
      }

      setTrace({ ...data.metadata, sources: data.sources || [] })
      setMessages((prev) => prev.map((msg) => msg.id === thinkingId
        ? { ...msg, content: resolveDisplayReply(data), loading: false, isHuman: false,
            answered: data.metadata?.reply_generation?.mode === 'grounded_llm',
            unavailable: data.metadata?.reply_generation?.mode === 'service_unavailable' }
        : msg))
      setTicketOffer(data.ticket_offer || null)
      setHumanOffer(data.human_offer || null)
    } catch (err) {
      const aborted = err?.name === 'AbortError'
      if (aborted && !timedOut) {
        setRetry(null)
        setTraceError('本轮已停止。')
        updateAgentMsg(thinkingId, streamedText || '已停止本次回复。', false)
      } else if (aborted) {
        setTraceError('等待时间过长，本轮未完成。')
        updateAgentMsg(thinkingId, streamedText ? `${streamedText}\n\n（回复超时）` : '等待时间过长，请稍后重试。', false)
        allowRetry()
      } else {
        const detail = err instanceof TypeError ? '网络连接异常，请检查网络后重试。'
          : err instanceof SyntaxError ? '回复格式异常，请稍后重试。' : err?.message || '回复未完成，请稍后重试。'
        setTraceError(traceErrorFor(err?.code))
        updateAgentMsg(
          thinkingId,
          streamedText ? `${streamedText}\n\n（${detail}）` : detail,
          false,
        )
        if (err?.code !== 'turn_cancelled') allowRetry()
        else setRetry(null)
      }
    } finally {
      clearTimeout(timeoutId)
      if (controllerRef.current === controller) controllerRef.current = null
      setSending(false)
      setPhase('idle')
      setQueuePosition(null)
    }
  }

  /** 停止当前提交：断开连接后服务端会取消执行并释放排队/执行名额 */
  const stopSending = () => controllerRef.current?.abort()

  const endConversation = async () => {
    if (ending || ended || busyConfirming) return
    setEnding(true)
    controllerRef.current?.abort()
    try {
      const response = await apiFetch('/chat/end', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: sessionId, handoff_id: handoffId }),
        signal: AbortSignal.timeout(ACTION_TIMEOUT),
      })
      if (response.status === 401) return
      if (!response.ok) {
        const err = await readError(response, getHttpErrorMessage(response.status))
        if (err.code === 'human_closed') return handoff.markClosed()
        throw new Error(err.message)
      }
      setRetry(null)
      setPendingTransfer(null)
      setInput('')
      if (humanMode) {
        // Fetch replies which could have arrived between the last poll and /end.
        handoff.markClosed()
        return
      }
      setEnded(true); reset(); setTicketOffer(null); setHumanOffer(null)
      setMessages((previous) => previous.filter((item) => !item.loading))
      message.success('对话已结束')
    } catch (error) { message.error(error.name === 'Error' ? error.message : '结束对话失败，请稍后重试。') }
    finally { setEnding(false) }
  }

  const startConversation = () => {
    if (sending || ending || busyConfirming) return
    setRetry(null)
    setPendingTransfer(null)
    pinnedRef.current = true
    setHasNew(false)
    setReplyId(null)
    setSessionId(newSessionId(player.uid))
    setMessages(INITIAL_MESSAGES); setTrace(null); setTraceError('')
    setStartedAt(0); reset(); setEnded(false); setTicketOffer(null); setHumanOffer(null)
  }

  // 同一个确认卡片的重试沿用同一请求 ID，服务端据此返回首次结果，不会重复建单或重复转人工
  const confirmIdsRef = useRef({})
  const confirmRequestId = (kind, offer, confirmed) => {
    if (offer?.offer_id) return offer.offer_id
    const key = `${kind}:${sessionId}:${offer?.summary || ''}:${confirmed}`
    confirmIdsRef.current[key] ||= newRequestId()
    return confirmIdsRef.current[key]
  }

  const handleTicketConfirm = async (confirmed) => {
    if (!ticketOffer || busyConfirming || sending || ending || ended) return
    setTicketConfirming(true)
    try {
      const res = await apiFetch('/chat/ticket-confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: sessionId, confirmed, offer_id: ticketOffer.offer_id, client_request_id: confirmRequestId('ticket', ticketOffer, confirmed) }),
        signal: AbortSignal.timeout(ACTION_TIMEOUT),
      })
      if (res.status === 401) return
      if (!res.ok) {
        const err = await readError(res, '操作失败，请稍后重试')
        if (res.status === 409 || res.status === 429 || res.status >= 500) {
          message.warning(err.message)
          return
        }
        const detail = err.message
        setTicketOffer(null)
        setMessages((prev) => [
          ...prev,
          { id: newRequestId(), role: 'agent', content: detail },
        ])
        return
      }
      const data = await res.json()
      // 建单失败时服务端已恢复待确认状态，保留按钮供玩家重试
      if (data.status !== 'failed') setTicketOffer(null)

      const resultMsg = confirmed
        ? data.status === 'existing'
          ? data.message || `这个问题已有工单 ${data.ticket_id}。`
          : data.status === 'created'
          ? `工单 ${data.ticket_id} 已提交${data.estimated_response ? '，预计 ' + data.estimated_response + '内处理' : ''}。`
          : '工单没有创建成功，请再试一次。'
        : '好的，先不创建工单。'

      setMessages((prev) => [
        ...prev,
        { id: newRequestId(), role: 'agent', content: resultMsg },
      ])
    } catch {
      setMessages((prev) => [
        ...prev,
        { id: newRequestId(), role: 'agent', content: '操作失败，请稍后重试' },
      ])
    } finally {
      setTicketConfirming(false)
    }
  }

  /** 「没解决」：服务端记下这一轮问答，并给出转人工选项 */
  const reportUnsolved = async () => {
    if (busyConfirming || sending || ending || ended || humanMode) return
    setReporting(true)
    try {
      const res = await apiFetch('/chat/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: sessionId }),
        signal: AbortSignal.timeout(ACTION_TIMEOUT),
      })
      if (res.status === 401) return
      if (!res.ok) throw new Error((await readError(res, '反馈没有提交成功，请稍后再试')).message)
      const data = await res.json()
      setMessages((prev) => prev.map((msg) => msg.answered ? { ...msg, answered: false } : msg))
      setHumanOffer(data.human_offer || null)
      message.success('已反馈')
    } catch (error) { message.error(error.name === 'Error' ? error.message : '网络异常，请稍后再试') }
    finally { setReporting(false) }
  }

  const activateHandoff = (id, question) => {
    pinnedRef.current = true
    enter(id, question)
    if (question) setInput('')
    setDirectDraft(null)
    setDirectError('')
    setHumanOffer(null)
    setTicketOffer(null)
    setPendingTransfer(null)
    setRetry(null)
    setTrace(null)
    setTraceError('')
  }

  const handleHumanConfirm = async (confirmed, question) => {
    if (busyConfirming || sending || ending || ended || humanMode) return
    const direct = question !== undefined
    if (direct ? !question || Array.from(question).length > MESSAGE_LIMIT : !humanOffer) return
    const requestId = direct
      ? pendingTransfer?.text === question ? pendingTransfer.requestId : newRequestId()
      : confirmRequestId('human', humanOffer, confirmed)
    const failure = direct ? setDirectError : (detail) => message.warning(detail)
    if (confirmed) setPendingTransfer({ text: question, requestId })
    setDirectError('')
    setHumanConfirming(true)
    try {
      const res = await apiFetch(direct ? '/chat/human-request' : '/chat/human-confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_id: sessionId, client_request_id: requestId,
          ...(direct ? { message: question } : { confirmed, offer_id: humanOffer.offer_id }),
        }),
        signal: AbortSignal.timeout(ACTION_TIMEOUT),
      })
      if (res.status === 401) return
      if (!res.ok) {
        const err = await readError(res, '操作失败，请稍后重试')
        if (err.code === 'human_active') {
          // The current issue wasn't accepted as a new transfer. Keep it as a draft.
          if (direct) setInput(question)
          activateHandoff()
          return
        }
        if (res.status < 500 && res.status !== 409 && res.status !== 429) {
          setPendingTransfer(null)
          if (!direct) setHumanOffer(null)
        }
        failure(err.message)
        return
      }
      const data = await res.json()
      if (confirmed && data.status === 'entered') {
        activateHandoff(data.handoff_id, question)
        return
      }
      setPendingTransfer(null)
      if (confirmed) return failure('转人工失败，请稍后重试。')
      setHumanOffer(null)
      setMessages((prev) => [
        ...prev,
        { id: newRequestId(), role: 'agent', content: '好的，先不转人工。' },
      ])
    } catch {
      failure('暂时无法确认操作结果，请稍后重试。')
    } finally {
      setHumanConfirming(false)
    }
  }

  // Examples land in the input with focus, so Enter sends them and the player can still edit first.
  const applyExample = (text) => {
    if (!canType || humanMode) return
    setInput(text)
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      composerRef.current?.animate([{ backgroundColor: 'var(--accent-soft)' }, { backgroundColor: 'white' }], 400)
    }
    if (examplesOpen) {
      setFocusAfterExamples(true)
      setExamplesOpen(false)
    } else {
      inputRef.current?.focus({ preventScroll: true })
    }
  }


  const scenario = DEMO_SCENARIOS[player.uid] || DEMO_SCENARIOS['10001']
  const suggestions = [...scenario.questions, '我上次那个问题解决没有？'].slice(0, 4)
  const fresh = messages.length === 1 && messages[0].id === INITIAL_MESSAGES[0].id && !ended
  const rightOpen = traceOpen ?? Boolean(trace || sending || traceError)
  const canType = !ended && !ending && !busyConfirming && !handoff.closing && (!humanMode || !!handoffId)
  const canConfirm = canType && !sending
  const showStrip = compactLayout && !fresh && !ended && !humanMode
  const revealing = replyId != null && !reduced && !ended && !ending && !traceError && !humanMode
    && messages.at(-1)?.id === replyId
  const waitingOf = (msg) => String(msg.content || '').replace(/[.。…]+$/, '')
  const canFollowUp = (msg) => msg.id === messages.at(-1)?.id && !sending && !revealing
    && !ended && !ending && !humanMode && !ticketOffer && !humanOffer
  const agentJoined = joined ?? hasJoined(messages)

  const renderMessage = (msg, index) => {
    if (index === 0 && msg.id === INITIAL_MESSAGES[0].id) {
      return <Greeting key={msg.id} text={displayText(msg.content)} />
    }
    const prev = messages[index - 1]
    if (msg.role === 'user') {
      return <div key={msg.id} className="msg msg-user message-item user"><div className="msg-bubble">{msg.content}</div></div>
    }
    // One line follows the handoff: waiting first, then connected.
    if (isNotice(msg) && msg.content === TRANSFERRING && (agentJoined || ended)) return null
    if (isNotice(msg)) return <p key={msg.id} className="msg-notice">{msg.content.replace(SYSTEM_PREFIX, '')}</p>
    const human = msg.isHuman
    const firstOfRun = !prev || prev.role === 'user' || isNotice(prev) || Boolean(prev.isHuman) !== Boolean(human)
    const live = sending && msg.id === replyId
    const animate = revealing && msg.id === replyId
    const text = String(msg.content ?? '')
    return (
      <div key={msg.id} className={`msg msg-${human ? 'human' : 'agent'} message-item agent${firstOfRun ? ' is-first' : ''}`} aria-busy={live || animate || undefined}>
        <span className="msg-avatar" aria-hidden="true">{firstOfRun && (human ? <CustomerServiceOutlined /> : <BrandMark size={28} />)}</span>
        <div className="msg-main">
          {firstOfRun && <div className="msg-who">
            <span className="msg-author">{human ? '人工客服' : '客服助手'}</span>
            {!msg.loading && !animate && !live && <CopyReply text={text} />}
          </div>}
          {msg.loading ? (
            <div className="msg-text is-waiting" role="status">
              <span className="typing" aria-hidden="true"><i /><i /><i /></span>
              <span className="waiting-step" key={waitingOf(msg)}>{waitingOf(msg)}</span>
            </div>
          ) : (
            <div className="msg-text"><StreamingText text={text} literal={human} live={live} animate={animate} onSettled={finishReveal} /></div>
          )}
          {msg.answered && canFollowUp(msg) && <Glass className="btn btn-sm unsolved" disabled={reporting} onClick={reportUnsolved}>没解决</Glass>}
          {msg.unavailable && prev?.role === 'user' && canFollowUp(msg) &&
            <Glass className="btn btn-sm unsolved" disabled={!canType || !!input.trim()} onClick={() => applyExample(prev.content)}>重新提问</Glass>}
        </div>
      </div>
    )
  }

  return (
    <div className="chat-page" data-left={leftOpen && !humanMode} data-right={rightOpen && !humanMode}>
      <div className="chat-examples" id="chat-examples">
        <ExamplePanel uid={player.uid} onUse={applyExample} input={input} disabled={!canType} />
      </div>

      <section className="convo material-sheet chat-card" id="chat-conversation" aria-label="与客服的对话">
        <header className="convo-head">
          <div className="convo-agent">
            {!compactLayout && !humanMode && <PanelButton side="left" open={leftOpen} toggle={() => setLeftOpen(!leftOpen)} />}
            <div>
              <h1>{humanMode ? '人工客服' : '客服对话'}</h1>
              {(ended || humanMode || restoring) && <p className="convo-state" role="status">
                {ended ? '已结束' : restoring ? '正在恢复' : handoff.reconnecting ? '正在重连'
                  : handoff.closing ? '正在结束' : agentJoined ? '已接入' : '等待接入'}
              </p>}
            </div>
          </div>
          <div className="convo-actions">
            <Glass ref={profileTrigger} className="btn btn-quiet btn-sm" onClick={() => setProfileOpen(true)}><UserOutlined aria-hidden="true" />账号资料</Glass>
            {!ended && !humanMode && !humanOffer && <Glass ref={directTrigger} className="btn btn-quiet btn-sm human-request"
              disabled={!canConfirm} onClick={() => {
                setDirectError('')
                setDirectDraft(pendingTransfer?.text ?? input)
              }}><CustomerServiceOutlined aria-hidden="true" />转人工</Glass>}
            {ended
              ? <Glass tone="accent" className="btn btn-sm btn-primary" onClick={startConversation} disabled={sending || ending}>开始新对话</Glass>
              : <Glass className="btn btn-quiet btn-sm end-chat" onClick={endConversation} disabled={!canType || (humanMode && sending)}><CloseCircleOutlined aria-hidden="true" />{ending ? '正在结束…' : '结束对话'}</Glass>}
            {!compactLayout && !humanMode && <PanelButton side="right" open={rightOpen} toggle={() => setRightOpen(!rightOpen)} />}
          </div>
        </header>

        <div className="thread message-list" ref={threadRef} onScroll={onThreadScroll} role="log" aria-live="polite" aria-relevant="additions">
          <div className="thread-inner" ref={threadInnerRef}>
            {fresh ? (
              <div className="welcome">
                <Greeting text={displayText(messages[0].content)} />
                <div className="welcome-grid">
                  {suggestions.map((q) => (
                    <button type="button" key={q} className="welcome-card example-question" disabled={!canType} onClick={() => applyExample(q)}>
                      <span>{q}</span><ArrowUpOutlined aria-hidden="true" />
                    </button>
                  ))}
                </div>
              </div>
            ) : messages.map(renderMessage)}

            {humanOffer && !revealing && (
              <div className="offer" role="group" aria-label="是否转接人工客服">
                <p className="offer-title">{humanOffer.display_text || '转接人工客服？'}</p>
                {humanOffer.summary && <p className="offer-summary">{humanOffer.summary}</p>}
                <div className="offer-actions">
                  <Glass tone="accent" className="btn btn-primary" disabled={!canConfirm} onClick={() => handleHumanConfirm(true)}>{humanConfirming ? '正在转接…' : '转接人工'}</Glass>
                  <Glass className="btn" disabled={!canConfirm} onClick={() => handleHumanConfirm(false)}>暂不需要</Glass>
                </div>
              </div>
            )}
            {ticketOffer && !revealing && (
              <div className="offer" role="group" aria-label="是否创建工单">
                <p className="offer-title">{ticketOffer.display_text || '确认工单内容'}</p>
                {ticketOffer.summary && <p className="offer-summary">{ticketOffer.summary}</p>}
                <div className="offer-actions">
                  <Glass tone="accent" className="btn btn-primary" disabled={!canConfirm} onClick={() => handleTicketConfirm(true)}>{ticketConfirming ? '正在创建…' : '创建工单'}</Glass>
                  <Glass className="btn" disabled={!canConfirm} onClick={() => handleTicketConfirm(false)}>暂不需要</Glass>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="composer-dock">
          {humanMode && handoff.deadline && !handoff.closing && !handoff.reconnecting && <HandoffCountdown deadline={handoff.deadline} />}
          {hasNew && <Glass className="btn jump-latest" onClick={jumpToLatest}><ArrowDownOutlined aria-hidden="true" />新消息</Glass>}
          {showStrip && (
            <div className="suggest-strip" aria-label="示例问题">
              <button type="button" ref={examplesTrigger} className="suggest-chip is-more" disabled={!canType} onClick={() => setExamplesOpen(true)}><AppstoreOutlined aria-hidden="true" />快捷提问</button>
              {suggestions.map((q) => <button type="button" key={q} className="suggest-chip" disabled={!canType} onClick={() => applyExample(q)}>{q}</button>)}
            </div>
          )}
          <div className={`composer${canType ? '' : ' is-disabled'}`} ref={composerRef}
            onClick={event => { if (!event.target.closest('button')) inputRef.current?.focus() }}>
            <label htmlFor="chat-input" className="sr-only">输入问题</label>
            <Input.TextArea
              id="chat-input"
              aria-invalid={excess > 0 || undefined}
              aria-describedby={excess > 0 ? 'chat-limit' : undefined}
              ref={inputRef}
              variant="borderless"
              autoSize={{ minRows: 1, maxRows: 5 }}
              value={input}
              disabled={!canType}
              placeholder={ended ? '对话已结束' : humanMode ? '回复人工客服…' : '描述你遇到的问题…'}
              onChange={(e) => setInput(e.target.value)}
              onPressEnter={(e) => { if (!e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); handleSend() } }}
            />
            <div className="composer-tools">
              {sending && humanMode ? (
                <Glass className="btn composer-send" disabled aria-label="正在发送"><ArrowUpOutlined aria-hidden="true" /></Glass>
              ) : sending ? (
                <Glass className="btn composer-send is-stop" onClick={stopSending} disabled={ending} aria-label="停止回复" title="停止回复">
                  <span className="stop-glyph" aria-hidden="true" />
                </Glass>
              ) : revealing && !input.trim() ? (
                <Glass className="btn composer-send is-skip" onClick={finishReveal} aria-label="直接显示完整回复" title="直接显示完整回复">
                  <DoubleRightOutlined aria-hidden="true" />
                </Glass>
              ) : (
                <Glass tone="accent" className="btn btn-primary composer-send" onClick={handleSend} disabled={!canType || !textToSend || excess > 0} aria-label="发送">
                  <ArrowUpOutlined aria-hidden="true" />
                </Glass>
              )}
            </div>
          </div>
          {excess > 0 && <p className="composer-error" role="status" id="chat-limit">
            每次最多发送 {MESSAGE_LIMIT} 个字符，请删减 {excess} 个字符或分段发送。
          </p>}
        </div>
      </section>

      <div id="chat-execution" className="chat-trace">
        <TracePanel trace={trace} sending={sending} phase={phase} queuePosition={queuePosition}
          startedAt={startedAt} error={traceError} humanMode={humanMode} />
      </div>

      <HumanRequestDrawer compact={compactLayout} draft={directDraft} limit={MESSAGE_LIMIT}
        pending={humanConfirming} error={directError} trigger={humanMode ? inputRef : directTrigger}
        onChange={value => { setDirectDraft(value); setDirectError('') }}
        onClose={() => { if (!humanConfirming) setDirectDraft(null) }}
        onSubmit={question => handleHumanConfirm(true, question)} />
      {compactLayout && <SupportDrawer title="示例问题" placement="bottom" size="80dvh" open={examplesOpen}
        onClose={() => setExamplesOpen(false)} className="examples-sheet"
        returnFocus={focusAfterExamples ? inputRef : examplesTrigger}
        afterOpenChange={open => { if (!open) setFocusAfterExamples(false) }}>
        <ExamplePanel uid={player.uid} onUse={applyExample} input={input} disabled={!canType} />
      </SupportDrawer>}
      {profileOpen !== null && <Suspense fallback={<div role="status" className="player-notice">正在打开账号资料…</div>}><AccountProfileDrawer open={profileOpen} returnFocus={profileTrigger} player={profile || player} loading={profileLoading} onClose={() => setProfileOpen(false)} /></Suspense>}
    </div>
  )
}

export default ChatPage
