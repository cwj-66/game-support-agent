import { demoFetch } from '../access'
import { lazy, Suspense, useState, useRef, useEffect } from 'react'
import Input from 'antd/es/input'
import message from 'antd/es/message'
import Drawer from 'antd/es/drawer'
import { ArrowUpOutlined, ArrowDownOutlined, CustomerServiceOutlined, UserOutlined, AppstoreOutlined } from '@ant-design/icons'
import { API_BASE } from '../config'
import { apiFetch, newRequestId, readError } from '../api'
import { consumeEvents } from '../sse'
import { useAuth } from '../auth'
import { ExamplePanel, TracePanel } from '../components/DemoPanels'
import ProcessRow from '../components/ProcessRow'
import StreamingText from '../components/StreamingText'
import Glass from '../components/Glass'
import BrandMark from '../components/BrandMark'
import { useGlass } from '../glass/useGlass'
import { DEMO_SCENARIOS } from '../demoScenarios'
import './ChatPage.css'
const AccountProfileDrawer = lazy(() => import('../components/AccountProfileDrawer'))

const POLL_INTERVAL = 3000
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
  return '请求失败，请检查后端是否启动'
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

const DEFAULT_REPLY = '很抱歉没能为您解决问题，您可以继续向我求助。'
const HUMAN_OFFER_REPLY =
  '很抱歉没能为您解决问题。您可通过下方按钮确认是否转接人工客服，也可以继续向我求助。'
const TICKET_OFFER_REPLY =
  '很抱歉没能为您解决问题。您可通过下方按钮确认是否创建工单，也可以继续向我求助。'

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
    content: '您好！我是游戏客服助手，可以帮您查询攻略、账号状态、工单进度等。请问有什么可以帮您？',
  },
]

/** What one reply cost: the tools it called, the passages it cited and how long it took. */
function receiptOf(data) {
  const trace = data.metadata?.execution_trace
  const tools = [...new Set((trace?.tools || []).filter((tool) => tool.status !== 'failed').map((tool) => tool.label))]
  return {
    tools,
    sources: trace?.source_count ?? (data.sources || []).length,
    verified: data.metadata?.knowledge_evidence?.status === 'verified',
    ms: data.metadata?.execution_time_ms ?? null,
  }
}

function readConversation(uid) {
  try { return JSON.parse(sessionStorage.getItem(`demo-chat:${uid}`)) || {} }
  catch { return {} }
}

function ChatPage() {
  const [compactLayout, setCompactLayout] = useState(() => window.matchMedia('(max-width: 1100px)').matches)
  useEffect(() => {
    const media = window.matchMedia('(max-width: 1100px)')
    const update = () => setCompactLayout(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])

  const { player, logout } = useAuth()
  const [saved] = useState(() => readConversation(player.uid))
  const [sessionId, setSessionId] = useState(() => saved.sessionId || newSessionId(player.uid))
  const [messages, setMessages] = useState(() => saved.messages?.length ? saved.messages.map((m) => m.loading ? { ...m, loading: false, content: m.content || '页面刷新中断了这次回复，请重新发送问题。' } : m) : INITIAL_MESSAGES)
  const [input, setInput] = useState(saved.input || '')
  const [sending, setSending] = useState(false)
  const [ending, setEnding] = useState(false)
  const [ended, setEnded] = useState(saved.ended || false)
  const [trace, setTrace] = useState(saved.trace || null)
  const [traceError, setTraceError] = useState('')
  const [startedAt, setStartedAt] = useState(0)
  // idle / connecting / queued / running：只有服务端确认入场后才进入 running
  const [phase, setPhase] = useState('idle')
  const [queuePosition, setQueuePosition] = useState(null)
  const [humanMode, setHumanMode] = useState(saved.humanMode || false)
  const [ticketOffer, setTicketOffer] = useState(saved.ticketOffer || null)
  const [humanOffer, setHumanOffer] = useState(saved.humanOffer || null)
  const [ticketConfirming, setTicketConfirming] = useState(false)
  const [humanConfirming, setHumanConfirming] = useState(false)
  const [profileOpen, setProfileOpen] = useState(false)
  const [liveId, setLiveId] = useState(null)
  const [hasNew, setHasNew] = useState(false)
  const [examplesOpen, setExamplesOpen] = useState(false)
  const [profile, setProfile] = useState(player)
  const [profileLoading, setProfileLoading] = useState(false)

  // 已消费的历史消息总数，用于增量拉取（包含 user + assistant 全量）
  const seenHistoryCountRef = useRef(saved.seenHistoryCount || 0)
  // 当前等待中的"思考气泡" ID，轮询到回复后用来替换
  const loadingMsgIdRef = useRef(null)
  const listEndRef = useRef(null)
  const threadRef = useRef(null)
  const threadInnerRef = useRef(null)
  const pinnedRef = useRef(true)
  const quietResizeRef = useRef(false)
  const composerRef = useRef(null)
  const inputRef = useRef(null)
  const controllerRef = useRef(null)
  // 上一次未完成的提交：玩家原样重发时沿用同一个请求 ID，服务端若已完成会直接返回原结果
  const lastFailedRef = useRef(null)

  useEffect(() => () => controllerRef.current?.abort(), [])

  useEffect(() => {
    try {
      sessionStorage.setItem(`demo-chat:${player.uid}`, JSON.stringify({
        sessionId, messages, input, trace, humanMode, ended, ticketOffer, humanOffer,
        seenHistoryCount: seenHistoryCountRef.current,
      }))
    } catch { /* Conversation remains usable if browser storage is unavailable. */ }
  }, [player.uid, sessionId, messages, input, trace, humanMode, ended, ticketOffer, humanOffer])

  /** 进入人工模式前，先拉一次当前历史作为基线，再设 humanMode */
  const enterHumanMode = async () => {
    try {
      const res = await apiFetch(`/chat/history/${sessionId}`)
      if (res.ok) {
        const data = await res.json()
        seenHistoryCountRef.current = data.total || 0
      }
    } catch {
      // 静默忽略，从 0 开始也无妨（最多重复展示历史）
    }
    setHumanMode(true)
  }

  /**
   * 人工模式轮询历史（增量）
   * 每 3s 拉 /chat/history，找出 seenHistoryCountRef 之后的 is_human 新消息
   * 同时用 /chat/reply 检测 human_active 是否已变 false
   */
  useEffect(() => {
    if (!humanMode) return undefined
    let cancelled = false

    const poll = async () => {
      try {
        const res = await apiFetch(`/chat/history/${sessionId}`)
        if (!res.ok) return
        const data = await res.json()
        if (cancelled) return
        const allMsgs = data.messages || []

        const newHumanMsgs = allMsgs
          .slice(seenHistoryCountRef.current)
          .filter((m) => m.role === 'assistant' && m.is_human)

        seenHistoryCountRef.current = allMsgs.length

        if (newHumanMsgs.length > 0) {
          setMessages((prev) => {
            let updated = [...prev]
            for (const m of newHumanMsgs) {
              const loadingIdx = loadingMsgIdRef.current
                ? updated.findIndex((msg) => msg.id === loadingMsgIdRef.current)
                : -1
              if (loadingIdx !== -1) {
                updated[loadingIdx] = {
                  ...updated[loadingIdx],
                  content: m.content,
                  loading: false,
                  isHuman: true,
                }
                loadingMsgIdRef.current = null
              } else {
                updated.push({
                  id: Date.now() + Math.random(),
                  role: 'agent',
                  content: m.content,
                  isHuman: true,
                })
              }
            }
            return updated
          })
        }

        const replyRes = await apiFetch(`/chat/reply/${sessionId}`)
        if (replyRes.ok) {
          const replyData = await replyRes.json()
          if (cancelled) return
          if (replyData.human_active === false) {
            setHumanMode(false)
            setEnded(true)
            setTicketOffer(null); setHumanOffer(null)
            if (loadingMsgIdRef.current) {
              setMessages((prev) =>
                prev.filter((m) => !(m.id === loadingMsgIdRef.current && m.loading)),
              )
              loadingMsgIdRef.current = null
            }
          }
        }
      } catch {
        // 静默忽略
      }
    }

    poll()
    const timer = setInterval(poll, POLL_INTERVAL)
    return () => { cancelled = true; clearInterval(timer) }
  }, [humanMode, sessionId])

  // Follow new content only while the reader sits at the bottom; otherwise offer a jump back.
  useEffect(() => {
    const thread = threadRef.current
    const inner = threadInnerRef.current
    if (!thread || !inner) return undefined
    const observer = new ResizeObserver(() => {
      // Opening a reply's details is the reader's own action, not new content: leave the view where it is.
      if (quietResizeRef.current) { quietResizeRef.current = false; return }
      if (pinnedRef.current) thread.scrollTop = thread.scrollHeight
      else setHasNew(true)
    })
    observer.observe(inner)
    return () => observer.disconnect()
  }, [])

  const onThreadScroll = () => {
    const thread = threadRef.current
    if (!thread) return
    const pinned = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 72
    pinnedRef.current = pinned
    if (pinned) setHasNew(false)
  }

  const onThreadClick = (event) => {
    if (event.target.closest('.process-toggle, summary')) { pinnedRef.current = false; quietResizeRef.current = true }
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

  const handleSend = async (override) => {
    const fromSuggestion = typeof override === 'string'
    const text = (fromSuggestion ? override : input).trim()
    if (!text || sending || ending || ended) return
    pinnedRef.current = true

    const requestId = lastFailedRef.current?.text === text && lastFailedRef.current.sessionId === sessionId
      ? lastFailedRef.current.requestId
      : newRequestId()
    lastFailedRef.current = null
    const userMsg = { id: clock(), role: 'user', content: text }
    const thinkingId = clock() + 1
    const waitingText = humanMode ? '等待客服回复...' : '正在提交...'
    const thinkingMsg = {
      id: thinkingId,
      role: 'agent',
      content: waitingText,
      loading: true,
      isHuman: humanMode,
    }

    setMessages((prev) => [...prev, userMsg, thinkingMsg])
    if (!fromSuggestion) setInput('')
    setLiveId(thinkingId)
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
    // 失败且尚未输出任何回复时，把问题放回输入框，方便玩家原样重试
    const allowRetry = () => {
      if (streamedText) return
      lastFailedRef.current = { text, requestId, sessionId }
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
        }),
        signal: controller.signal,
      })
      if (!res.ok) {
        if (res.status === 401) logout()
        const err = await readError(res, getHttpErrorMessage(res.status))
        setTraceError(traceErrorFor(err.code, res.status))
        updateAgentMsg(thinkingId, err.message, false)
        if (res.status !== 401 && res.status !== 403) allowRetry()
        return
      }

      let data = null
      await consumeEvents(res, (event) => {
        if (event.type === 'queue') {
          if (event.status === 'queued') {
            setPhase('queued')
            setQueuePosition(Number.isInteger(event.position) ? event.position : null)
            updateAgentMsg(thinkingId, Number.isInteger(event.position) ? `排队中，前面还有 ${event.position - 1} 个问题...` : '排队中...', true)
          } else if (event.status === 'admitted') {
            setPhase('running')
            setQueuePosition(null)
            updateAgentMsg(thinkingId, '正在处理...', true)
          }
        } else if (event.type === 'delta') {
          streamedText += event.text
          updateAgentMsg(thinkingId, streamedText, false)
        } else if (event.type === 'stage') {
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
      setTrace({ ...data.metadata, sources: data.sources || [] })

      if (data.status === 'human_chat' || humanMode) {
        loadingMsgIdRef.current = thinkingId
        updateAgentMsg(thinkingId, '消息已发送，等待客服回复...', true, true)
        if (!humanMode) {
          // 首次进入人工模式：重置基线后再 setHumanMode
          enterHumanMode()
        }
        return
      }

      setHumanMode(false)
      updateAgentMsg(thinkingId, resolveDisplayReply(data), false, false)
      const receipt = receiptOf(data)
      const turnTrace = { ...data.metadata, sources: data.sources || [] }
      setMessages((prev) => prev.map((msg) => (msg.id === thinkingId ? { ...msg, receipt, trace: turnTrace } : msg)))

      if (data.ticket_offer) {
        setTicketOffer(data.ticket_offer)
      }
      if (data.human_offer) {
        setHumanOffer(data.human_offer)
      }
    } catch (err) {
      const aborted = err?.name === 'AbortError'
      if (aborted && !timedOut) {
        setTraceError('本轮已停止。')
        updateAgentMsg(thinkingId, streamedText || '已停止本次回复。', false)
      } else if (aborted) {
        setTraceError('等待时间过长，本轮未完成。')
        updateAgentMsg(thinkingId, '等待时间过长，请稍后重试。', false)
        allowRetry()
      } else {
        setTraceError(traceErrorFor(err?.code))
        updateAgentMsg(
          thinkingId,
          err?.partial ? `${streamedText}\n\n（${err.message}）` : err?.message || '网络异常，请稍后重试',
          false,
        )
        if (err?.code !== 'turn_cancelled') allowRetry()
      }
    } finally {
      clearTimeout(timeoutId)
      if (controllerRef.current === controller) controllerRef.current = null
      setSending(false)
      setLiveId(null)
      setPhase('idle')
      setQueuePosition(null)
    }
  }

  /** 停止当前提交：断开连接后服务端会取消执行并释放排队/执行名额 */
  const stopSending = () => controllerRef.current?.abort()

  const endConversation = async () => {
    if (ending || ended || ticketConfirming || humanConfirming) return
    setEnding(true)
    controllerRef.current?.abort()
    try {
      const response = await apiFetch('/chat/end', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: sessionId }),
      })
      if (!response.ok) throw new Error((await readError(response, getHttpErrorMessage(response.status))).message)
      lastFailedRef.current = null
      setEnded(true); setInput(''); setHumanMode(false); setTicketOffer(null); setHumanOffer(null)
      setMessages((previous) => previous.filter((item) => !item.loading))
      loadingMsgIdRef.current = null
      message.success('对话已结束，聊天记录和工单继续保留。')
    } catch (error) { message.error(error.message || '结束对话失败，请重试。') }
    finally { setEnding(false) }
  }

  const startConversation = () => {
    if (sending || ending || ticketConfirming || humanConfirming) return
    lastFailedRef.current = null
    setSessionId(newSessionId(player.uid))
    setMessages(INITIAL_MESSAGES); setInput(''); setTrace(null); setTraceError('')
    setStartedAt(0); setHumanMode(false); setEnded(false); setTicketOffer(null); setHumanOffer(null)
    seenHistoryCountRef.current = 0; loadingMsgIdRef.current = null
  }

  // 同一个确认卡片的重试沿用同一请求 ID，服务端据此返回首次结果，不会重复建单或重复转人工
  const confirmIdsRef = useRef({})
  const confirmRequestId = (kind, offer, confirmed) => {
    const key = `${kind}:${sessionId}:${offer?.summary || ''}:${confirmed}`
    confirmIdsRef.current[key] ||= newRequestId()
    return confirmIdsRef.current[key]
  }

  const handleTicketConfirm = async (confirmed) => {
    if (ticketConfirming) return
    setTicketConfirming(true)
    try {
      const res = await apiFetch('/chat/ticket-confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: sessionId, confirmed, client_request_id: confirmRequestId('ticket', ticketOffer, confirmed) }),
      })
      if (!res.ok) {
        const err = await readError(res, '操作失败，请稍后重试')
        if (res.status === 409 || res.status === 429 || res.status === 503) {
          message.warning(err.message)
          return
        }
        const detail = err.message
        setTicketOffer(null)
        setMessages((prev) => [
          ...prev,
          { id: Date.now(), role: 'agent', content: detail },
        ])
        return
      }
      const data = await res.json()
      // 建单失败时服务端已恢复待确认状态，保留按钮供玩家重试
      if (data.status !== 'failed') setTicketOffer(null)

      const resultMsg = confirmed
        ? data.status === 'existing'
          ? data.message || `已有工单 ${data.ticket_id}，已为您加急，无需重复创建。`
          : data.status === 'created'
          ? `工单已创建，工单号 ${data.ticket_id}，预计 ${data.estimated_response || '3-5个工作日'}内处理。可以在「我的工单」查看进度。`
          : '工单创建失败，可以再点一次「创建工单」重试。'
        : '好的，已取消工单创建。如需帮助随时告知。'

      setMessages((prev) => [
        ...prev,
        { id: Date.now(), role: 'agent', content: resultMsg },
      ])
    } catch {
      setTicketOffer(null)
      setMessages((prev) => [
        ...prev,
        { id: Date.now(), role: 'agent', content: '操作失败，请稍后重试' },
      ])
    } finally {
      setTicketConfirming(false)
    }
  }

  const handleHumanConfirm = async (confirmed) => {
    if (humanConfirming) return
    setHumanConfirming(true)
    try {
      const res = await apiFetch('/chat/human-confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: sessionId, confirmed, client_request_id: confirmRequestId('human', humanOffer, confirmed) }),
      })
      if (!res.ok) {
        const err = await readError(res, '操作失败，请稍后重试')
        if (res.status === 409 || res.status === 429 || res.status === 503) {
          message.warning(err.message)
          return
        }
        const detail = err.message
        setHumanOffer(null)
        setMessages((prev) => [
          ...prev,
          { id: Date.now(), role: 'agent', content: detail },
        ])
        return
      }
      const data = await res.json()
      setHumanOffer(null)

      if (confirmed && data.status === 'entered') {
        const enterMsg = '已为您转接人工客服，请稍候，客服将尽快回复您。'
        setMessages((prev) => [
          ...prev,
          { id: Date.now(), role: 'agent', content: enterMsg, isHuman: true },
        ])
        // 设置基线后进入人工模式，防止把已有历史当新消息重复展示
        await enterHumanMode()
        return
      }

      const resultMsg =
        confirmed
          ? '转人工失败，请稍后重试'
          : '好的，已取消转人工。如需帮助随时告知。'

      setMessages((prev) => [
        ...prev,
        { id: Date.now(), role: 'agent', content: resultMsg },
      ])
    } catch {
      setHumanOffer(null)
      setMessages((prev) => [
        ...prev,
        { id: Date.now(), role: 'agent', content: '操作失败，请稍后重试' },
      ])
    } finally {
      setHumanConfirming(false)
    }
  }



  // Examples land in the input with focus, so Enter sends them and the player can still edit first.
  const applyExample = (text) => {
    setInput(text)
    setExamplesOpen(false)
    inputRef.current?.focus({ preventScroll: true })
  }

  useGlass(composerRef, { scale: 22, aberration: 1.2, blur: 3, elasticity: 0 })

  const scenario = DEMO_SCENARIOS[player.uid] || DEMO_SCENARIOS['10001']
  const suggestions = [...scenario.questions, '我上次那个问题解决没有？'].slice(0, 4)
  const fresh = messages.length === 1 && messages[0].id === INITIAL_MESSAGES[0].id && !ended
  const busyConfirming = ticketConfirming || humanConfirming
  const canType = !ended && !ending
  const showStrip = compactLayout && !fresh && !sending && !ended && !input
  const composerHint = ended
    ? '对话已结束，开始新对话后可以继续咨询。'
    : humanMode ? '人工客服接待中，消息会直接发给客服。' : 'Enter 发送，Shift + Enter 换行'
  const waitingOf = (msg) => String(msg.content || '').replace(/[.。…]+$/, '')

  const renderMessage = (msg, index) => {
    const prev = messages[index - 1]
    if (msg.role === 'user') {
      return <div key={msg.id} className="msg msg-user message-item user"><div className="msg-bubble">{msg.content}</div></div>
    }
    const human = msg.isHuman
    const firstOfRun = !prev || prev.role === 'user' || Boolean(prev.isHuman) !== Boolean(human)
    const live = msg.id === liveId
    return (
      <div key={msg.id} className={`msg msg-${human ? 'human' : 'agent'} message-item agent${firstOfRun ? ' is-first' : ''}`} aria-busy={live || undefined}>
        <span className="msg-avatar" aria-hidden="true">{firstOfRun && (human ? <CustomerServiceOutlined /> : <BrandMark size={16} />)}</span>
        <div className="msg-main">
          {firstOfRun && <span className="msg-who">{human ? '人工客服' : '客服助手'}</span>}
          {!human && (live || msg.trace || msg.receipt) && (
            <ProcessRow live={live} trace={live ? trace : msg.trace} receipt={msg.receipt} waiting={waitingOf(msg)} />
          )}
          {msg.loading ? (
            human && <div className="msg-text is-waiting"><span className="typing" aria-hidden="true"><i /><i /><i /></span>{waitingOf(msg)}</div>
          ) : (
            <div className="msg-text"><StreamingText text={String(msg.content)} live={live} /></div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="chat-page">
      <div className="chat-examples" id="chat-examples">
        <ExamplePanel uid={player.uid} onUse={applyExample} />
      </div>

      <section className="convo material-sheet chat-card" id="chat-conversation" aria-label="与客服的对话">
        <header className="convo-head">
          <div className="convo-agent">
            <span className={`agent-avatar${humanMode ? ' is-human' : ''}`} aria-hidden="true">{humanMode ? <CustomerServiceOutlined /> : <BrandMark size={20} />}</span>
            <div>
              <h1>{humanMode ? '人工客服' : '客服助手'}</h1>
              <p className="convo-state" role="status">
                {ended ? '本次对话已结束' : humanMode ? '人工客服已接入，助手暂停自动回复' : '由 AI 接待，需要时可以转人工客服'}
              </p>
            </div>
          </div>
          <div className="convo-actions">
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => setProfileOpen(true)}><UserOutlined aria-hidden="true" />账号资料</button>
            {ended
              ? <button type="button" className="btn btn-sm btn-primary" onClick={startConversation} disabled={sending || ending}>开始新对话</button>
              : <button type="button" className="btn btn-quiet btn-sm" onClick={endConversation} disabled={ending || busyConfirming}>{ending ? '正在结束…' : '结束对话'}</button>}
          </div>
        </header>

        <div className="thread message-list" ref={threadRef} onScroll={onThreadScroll} onClickCapture={onThreadClick} role="log" aria-live="polite" aria-relevant="additions">
          <div className="thread-inner" ref={threadInnerRef}>
            {fresh ? (
              <div className="welcome">
                <span className="welcome-mark" aria-hidden="true"><BrandMark size={30} /></span>
                <h2>你好，{player.nickname}</h2>
                <p>{messages[0].content}</p>
                <div className="welcome-grid">
                  {suggestions.map((q) => (
                    <button type="button" key={q} className="welcome-card example-question" onClick={() => handleSend(q)}>
                      <span>{q}</span><ArrowUpOutlined aria-hidden="true" />
                    </button>
                  ))}
                </div>
                <p className="welcome-note">这个账号的场景：{scenario.title}，{scenario.description}</p>
              </div>
            ) : messages.map(renderMessage)}

            {humanOffer && (
              <div className="offer" role="group" aria-label="是否转接人工客服">
                <p className="offer-title">{humanOffer.display_text || '要转接人工客服吗？'}</p>
                <p className="offer-note">确认后由人工客服接手，助手不再自动回复。</p>
                <div className="offer-actions">
                  <Glass tone="accent" disabled={humanConfirming} onClick={() => handleHumanConfirm(true)}>{humanConfirming ? '正在转接…' : '转接人工'}</Glass>
                  <button type="button" className="btn" disabled={humanConfirming} onClick={() => handleHumanConfirm(false)}>暂不需要</button>
                </div>
              </div>
            )}
            {ticketOffer && (
              <div className="offer" role="group" aria-label="是否创建工单">
                <p className="offer-title">{ticketOffer.display_text || '要为这个问题创建工单吗？'}</p>
                <p className="offer-note">确认后用这段对话生成工单，进度可以在「我的工单」查看。</p>
                <div className="offer-actions">
                  <Glass tone="accent" disabled={ticketConfirming} onClick={() => handleTicketConfirm(true)}>{ticketConfirming ? '正在创建…' : '创建工单'}</Glass>
                  <button type="button" className="btn" disabled={ticketConfirming} onClick={() => handleTicketConfirm(false)}>暂不需要</button>
                </div>
              </div>
            )}
            <div ref={listEndRef} />
          </div>
        </div>

        <div className="composer-dock">
          {hasNew && <Glass className="jump-latest" onClick={jumpToLatest} glass={{ scale: 30, elasticity: 0.1 }}><ArrowDownOutlined aria-hidden="true" />新消息</Glass>}
          {showStrip && (
            <div className="suggest-strip" aria-label="示例问题">
              {suggestions.map((q) => <button type="button" key={q} className="suggest-chip" onClick={() => applyExample(q)}>{q}</button>)}
              <button type="button" className="suggest-chip is-more" onClick={() => setExamplesOpen(true)}><AppstoreOutlined aria-hidden="true" />全部示例</button>
            </div>
          )}
          <div className={`composer lg lg--clear${canType ? '' : ' is-disabled'}`} ref={composerRef}>
            <span className="lg__warp" aria-hidden="true" />
            <label htmlFor="chat-input" className="sr-only">输入问题</label>
            <Input.TextArea
              id="chat-input"
              ref={inputRef}
              variant="borderless"
              autoSize={{ minRows: 1, maxRows: 5 }}
              value={input}
              disabled={!canType}
              placeholder={ended ? '对话已结束' : humanMode ? '继续向人工客服描述问题' : '描述你遇到的问题'}
              onChange={(e) => setInput(e.target.value)}
              onPressEnter={(e) => { if (!e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); handleSend() } }}
            />
            {sending
              ? <Glass className="composer-send is-stop" onClick={stopSending} disabled={ending} aria-label="停止回复" glass={{ scale: 36, elasticity: 0.2 }}><span className="stop-glyph" aria-hidden="true" /></Glass>
              : <Glass tone="accent" className="composer-send" onClick={() => handleSend()} disabled={!canType || !input.trim()} aria-label="发送" glass={{ scale: 36, elasticity: 0.2 }}><ArrowUpOutlined aria-hidden="true" /></Glass>}
            <span className="lg__rim" aria-hidden="true" />
          </div>
          <p className="composer-hint">{composerHint}</p>
        </div>
      </section>

      <div id="chat-execution" className="chat-trace">
        <TracePanel trace={trace} sending={sending} phase={phase} queuePosition={queuePosition}
          startedAt={startedAt} error={traceError} humanMode={humanMode} />
      </div>

      {compactLayout && <Drawer title="示例问题" placement="bottom" height="72dvh" open={examplesOpen} onClose={() => setExamplesOpen(false)} className="examples-sheet">
        <ExamplePanel uid={player.uid} onUse={applyExample} />
      </Drawer>}
      {profileOpen && <Suspense fallback={<div role="status" className="player-notice">正在打开账号资料…</div>}><AccountProfileDrawer player={profile || player} loading={profileLoading} onClose={() => setProfileOpen(false)} /></Suspense>}
    </div>
  )
}

export default ChatPage
