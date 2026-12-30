import SupportDrawer from '../components/SupportDrawer'
import Glass from '../components/Glass'
import GlassSelect from '../components/GlassSelect'
import { demoFetch } from '../access'
import { useState, useEffect, useCallback, useRef } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import {
  Table,
  Input,
  message,
  Modal,
  Spin,
} from 'antd'
import { newRequestId, readError } from '../api'
import { API_BASE } from '../config'
import { AUTH_HEADERS, REVIEWER_ID, PUBLIC_READ_ONLY } from '../adminAuth'
import { fmtSecs, handoffKey, isNotice, QUEUE_STATES, queueSnapshot, secondsAgo } from './adminQueue'
import './AdminPage.css'

const HISTORY_POLL_INTERVAL = 3000
const REPLY_LIMIT = 2000
const QUICK_REPLIES = [
  { label: '核对工单', value: '请提供工单号或提交时间，我帮你核对处理进度。' },
  { label: '活动奖励', value: '请告诉我活动名称、完成任务的时间，以及奖励页面显示的状态。' },
  { label: '充值未到账', value: '请提供充值时间、金额和游戏内的订单号，我帮你核对到账情况。' },
  { label: '登录异常', value: '登录时出现了什么提示？请告诉我报错内容和使用的设备型号。' },
]
const FILTERS = [{ value: '', label: '全部状态' },
  ...Object.entries(QUEUE_STATES).map(([value, { label }]) => ({ value, label }))]

function handoffUrl(endpoint, task, expectedId) {
  const query = new URLSearchParams()
  if (task.handoff_id) query.set('handoff_id', task.handoff_id)
  if (expectedId) query.set('expected_message_id', expectedId)
  return `${API_BASE}/human/${endpoint}/${encodeURIComponent(task.session_id)}${query.size ? '?' + query : ''}`
}

function IdleTimers({ task }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const user = secondsAgo(task.last_user_at, now)
  const agent = secondsAgo(task.last_agent_at, now)
  const remaining = Math.ceil((Date.parse(task.idle_deadline) - now) / 1000)
  const warning = remaining <= 60
  return <div className={`idle-timers${warning ? ' is-warning' : ''}`}>
    <span>{user === null ? '玩家还没有发言' : <>玩家最后发言 <b className="num">{fmtSecs(user)}</b>前</>}</span>
    <span>{agent === null ? '客服还没有回复过' : <>客服最后回复 <b className="num">{fmtSecs(agent)}</b>前</>}</span>
    {warning && <span className="idle-warn">{remaining > 0 ? `玩家未回复，${fmtSecs(remaining)}后自动结束接待` : '正在核对接待状态…'}</span>}
  </div>
}

function AdminPage() {
  const navigate = useNavigate()
  const [queue, setQueue] = useState(() => queueSnapshot([], 0))
  const [filter, setFilter] = useState('')
  const [loading, setLoading] = useState(true)
  const [queueError, setQueueError] = useState(false)
  const [historyError, setHistoryError] = useState(false)
  const [joining, setJoining] = useState(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [currentTask, setCurrentTask] = useState(null)
  const [history, setHistory] = useState([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [reply, setReply] = useState('')
  const [submitting, setSubmitting] = useState('')
  const [confirmClose, setConfirmClose] = useState(false)
  const [failedReview, setFailedReview] = useState(null)
  const [assist, setAssist] = useState(null)
  const [drafting, setDrafting] = useState(false)
  const [draft, setDraft] = useState('')
  const replyVersion = useRef(0)
  const replyInput = useRef(null)
  const drafts = useRef(new Map())
  const failedReviews = useRef(new Map())
  const reviewInFlight = useRef(false)
  const drawerTrigger = useRef(null)
  const historyRef = useRef(null)
  const followHistory = useRef(true)
  const pendingRequest = useRef(null)
  const historyInFlight = useRef(false)
  const currentTaskRef = useRef(null)
  const latestMessage = useRef()
  const draftRequest = useRef(null)

  const selection = useRef(0)
  const historyRequest = useRef(0)

  const invalidateSession = useCallback(() => {
    selection.current++
    historyRequest.current++
    historyInFlight.current = false
    currentTaskRef.current = null
    latestMessage.current = undefined
    draftRequest.current = null
  }, [])

  const closeDrawer = useCallback(() => {
    invalidateSession()
    followHistory.current = true
    setHistoryError(false)
    setDrawerOpen(false)
    setConfirmClose(false)
    setFailedReview(null)
    setCurrentTask(null)
    setReply('')
    setHistory([])
    setAssist(null)
    setDrafting(false)
    setDraft('')
  }, [invalidateSession])

  const finishHandoff = useCallback(task => {
    const key = handoffKey(task)
    drafts.current.delete(key)
    failedReviews.current.delete(key)
    const now = Date.now()
    setQueue(previous => queueSnapshot(previous.rows.filter(row => handoffKey(row) !== key), now))
    closeDrawer()
  }, [closeDrawer])

  const fetchPending = useCallback(async (silent = false) => {
    if (silent && (pendingRequest.current || reviewInFlight.current)) return
    const request = new AbortController()
    pendingRequest.current?.abort()
    pendingRequest.current = request
    const selected = selection.current
    if (!silent) setLoading(true)
    try {
      const res = await demoFetch(`${API_BASE}/human/pending`, {
        headers: AUTH_HEADERS, signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
      })
      if (!res.ok) throw new Error('fetch failed')
      const data = await res.json()
      if (request.signal.aborted || reviewInFlight.current) return
      if (!Array.isArray(data.items)) throw new Error('invalid queue')
      setQueueError(false)
      setQueue(queueSnapshot(data.items, Date.now()))
      const active = new Set(data.items.map(handoffKey))
      for (const cache of [drafts.current, failedReviews.current]) {
        for (const key of cache.keys()) if (!active.has(key)) cache.delete(key)
      }

      const task = currentTaskRef.current
      if (task && selected === selection.current) {
        const still = data.items.find(item => handoffKey(item) === handoffKey(task))
        if (!still) {
          message.info('本次接待已结束')
          closeDrawer()
        } else {
          currentTaskRef.current = still
          setCurrentTask(still)
        }
      }
    } catch {
      if (!request.signal.aborted) setQueueError(true)
    } finally {
      if (pendingRequest.current === request) {
        pendingRequest.current = null
        if (!silent) setLoading(false)
      }
    }
  }, [closeDrawer])

  const dialogueChanged = useCallback((task, conflict = false) => {
    const key = handoffKey(task)
    const saved = drafts.current.get(key)
    if (conflict || saved || draftRequest.current) message.warning('对话有新消息，请核对后重试。')
    draftRequest.current = null
    setDrafting(false)
    setConfirmClose(false)
    if (saved?.draft) {
      if (saved.reply === saved.draft) {
        drafts.current.delete(key)
        setReply('')
      } else drafts.current.set(key, { reply: saved.reply })
      setDraft('')
    }
    latestMessage.current = undefined
  }, [])

  const fetchHistory = useCallback(async (sessionId, silent = false) => {
    const task = currentTaskRef.current
    if (!task || sessionId !== task.session_id) return
    // A slow response must not be superseded on every poll.
    if (silent && historyInFlight.current) return
    historyInFlight.current = true
    const request = ++historyRequest.current
    if (!silent) setHistoryLoading(true)
    try {
      // 使用客服专用历史接口（含 human_agent 角色，过滤 ToolMessage）
      const res = await demoFetch(handoffUrl('history', task), {
        headers: AUTH_HEADERS, signal: AbortSignal.timeout(15000),
      })
      if (res.status === 409) {
        const error = await readError(res)
        if (request !== historyRequest.current) return
        if (error.code === 'human_closed') {
          // A different tab may finish first. Our own in-flight review handles its acknowledgement.
          if (!reviewInFlight.current) {
            finishHandoff(task)
            message.info('本次接待已结束')
            fetchPending()
          }
          return
        }
        fetchPending(true)
      }
      if (!res.ok) throw new Error('history failed')
      const data = await res.json()
      if (request !== historyRequest.current) return
      if ((data.session_id && data.session_id !== sessionId) || !Array.isArray(data.messages)) throw new Error('invalid history')
      // undefined means the drawer hasn't synced yet; null supports older servers without message IDs.
      const nextId = data.latest_message_id || null
      const saved = drafts.current.get(handoffKey(task))
      const previousId = latestMessage.current === undefined ? saved?.expectedId : latestMessage.current
      if (previousId !== undefined && previousId !== nextId) dialogueChanged(task)
      else if (latestMessage.current === undefined && saved?.draft && saved.reply === saved.draft) {
        setDraft(saved.draft)
        setReply(saved.reply)
      }
      latestMessage.current = nextId
      setHistoryError(false)
      // Tool calls are stored as assistant messages without text.
      setHistory(data.messages.filter((msg, index, all) => msg.content?.trim()
        && !(isNotice(msg) && msg.content === '【系统提示】正在转接人工客服' && index < all.length - 1)))
    } catch {
      if (request === historyRequest.current) setHistoryError(true)
    } finally {
      if (request === historyRequest.current) {
        historyInFlight.current = false
        setHistoryLoading(false)
      }
    }
  }, [dialogueChanged, fetchPending, finishHandoff])

  useEffect(() => {
    fetchPending()
    const timer = setInterval(() => fetchPending(true), 5000)
    return () => {
      clearInterval(timer)
      pendingRequest.current?.abort()
      invalidateSession()
    }
  }, [fetchPending, invalidateSession])

  const currentSessionId = currentTask?.session_id
  useEffect(() => {
    if (!drawerOpen || !currentSessionId) return undefined
    fetchHistory(currentSessionId)
    const onFocus = () => {
      if (!historyInFlight.current) fetchHistory(currentSessionId)
    }
    window.addEventListener('focus', onFocus)
    const timer = setInterval(() => {
      fetchHistory(currentSessionId, true)
    }, HISTORY_POLL_INTERVAL)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [drawerOpen, currentSessionId, fetchHistory])

  useEffect(() => {
    const log = historyRef.current
    if (!log) return undefined
    // The drawer settles its height after opening; stay on the latest message through it.
    const observer = new ResizeObserver(() => {
      if (followHistory.current) log.scrollTop = log.scrollHeight
    })
    observer.observe(log)
    return () => observer.disconnect()
  }, [history, historyLoading])

  /** 接手摘要只是参考：生成失败就沿用原来的摘要，不打断接待 */
  const loadAssist = async (task, id) => {
    let next = {}
    try {
      const res = await demoFetch(handoffUrl('assist', task), {
        method: 'POST', headers: AUTH_HEADERS, signal: AbortSignal.timeout(45000),
      })
      if (res.ok) next = await res.json()
    } catch { /* 保留原摘要 */ }
    if (selection.current === id) setAssist(next)
  }

  const historyBlocked = historyLoading || historyError
  const writeDraft = async () => {
    const expectedId = latestMessage.current
    if (historyBlocked || expectedId === undefined || draftRequest.current) return
    const request = Symbol()
    draftRequest.current = request
    const version = replyVersion.current
    setDrafting(true)
    try {
      const res = await demoFetch(handoffUrl('draft', currentTask, expectedId), {
        method: 'POST', headers: AUTH_HEADERS, signal: AbortSignal.timeout(45000),
      })
      if (!res.ok) throw await readError(res, '草稿没有生成出来，请直接回复')
      const { draft: text, latest_message_id: basedOn } = await res.json()
      if (request !== draftRequest.current) return
      if (basedOn && expectedId && basedOn !== expectedId) {
        dialogueChanged(currentTask, true)
        fetchHistory(currentTask.session_id)
        return
      }
      if (!text?.trim()) throw new Error('草稿没有生成出来，请直接回复')
      // An empty editor may also mean that staff have already sent their reply.
      if (version === replyVersion.current) {
        drafts.current.set(handoffKey(currentTask), { reply: text, draft: text, expectedId })
        setDraft(text)
        setReply(text)
      }
    } catch (error) {
      if (request !== draftRequest.current) return
      if (error.code === 'dialogue_changed') {
        dialogueChanged(currentTask, true)
        fetchHistory(currentTask.session_id)
      } else if (version === replyVersion.current) {
        message.error(error instanceof TypeError || error.name === 'TimeoutError' ? '网络异常，请直接回复' : error.message)
      }
    } finally {
      if (request === draftRequest.current) {
        draftRequest.current = null
        setDrafting(false)
      }
    }
  }

  const openSession = async (record, trigger) => {
    if (submitting || joining) return
    drawerTrigger.current = trigger
    setJoining(record.session_id)
    closeDrawer()
    const id = selection.current
    try {
      if (!PUBLIC_READ_ONLY) {
        const res = await demoFetch(handoffUrl('join', record), {
          method: 'POST', headers: AUTH_HEADERS, signal: AbortSignal.timeout(15000),
        })
        if (!res.ok) throw await readError(res, '接入失败')
        if (!(await res.json()).success) throw new Error('join failed')
      }
      if (selection.current !== id) return
      const key = handoffKey(record)
      const saved = drafts.current.get(key)
      // Only restore an untouched AI draft after syncing this handoff's latest message.
      setReply(saved?.reply === saved?.draft ? '' : saved?.reply || '')
      setFailedReview(failedReviews.current.get(key) || null)
      currentTaskRef.current = record
      setCurrentTask(record)
      setHistoryLoading(true)
      setDrawerOpen(true)
      loadAssist(record, id)
      if (!record.joined) fetchPending()
    } catch (error) {
      if (selection.current !== id) return
      message.error(error.code === 'human_closed' ? '本次接待已结束' : '接入失败，请重试')
      fetchPending()
    } finally {
      setJoining(null)
    }
  }

  const changeReply = text => {
    replyVersion.current++
    const key = handoffKey(currentTask)
    if (text) drafts.current.set(key, { reply: text, draft, expectedId: latestMessage.current })
    else {
      drafts.current.delete(key)
      setDraft('')
    }
    setReply(text)
  }

  const unconfirmedReply = failedReview?.action === 'continue' && failedReview.reply === reply.trim()
  const submitReview = async (action, text = '') => {
    if (!currentTask || reviewInFlight.current || PUBLIC_READ_ONLY) return
    if (historyBlocked || latestMessage.current === undefined) return
    if (action === 'close' && text && unconfirmedReply) return
    if (action === 'continue' && !text) return
    if (Array.from(text).length > REPLY_LIMIT) return
    const id = selection.current
    const version = replyVersion.current
    const key = handoffKey(currentTask)
    const previous = failedReviews.current.get(key)
    const body = previous?.action === action && previous.reply === (text || null)
      ? previous
      : { action, reply: text || null, reviewer_id: REVIEWER_ID,
          handoff_id: currentTask.handoff_id, expected_message_id: latestMessage.current || undefined,
          client_request_id: newRequestId() }
    const ending = action === 'close'
    reviewInFlight.current = true
    setSubmitting(action)
    setConfirmClose(false)
    let refresh = false
    try {
      const res = await demoFetch(`${API_BASE}/human/review/${encodeURIComponent(currentTask.session_id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20000),
      })
      if (!res.ok) throw await readError(res)
      const result = await res.json()
      if (!result.success || (result.session_id && result.session_id !== currentTask.session_id)
        || (result.action && result.action !== action)) throw new Error('invalid response')
      if (selection.current !== id) return
      refresh = true
      failedReviews.current.delete(key)
      setFailedReview(null)
      if (ending) {
        message.success('接待已结束')
        finishHandoff(currentTask)
      } else {
        if (version === replyVersion.current && text === reply.trim()) changeReply('')
        message.success('消息已发送')
        followHistory.current = true
        fetchHistory(currentTask.session_id)
      }
    } catch (error) {
      if (selection.current !== id) return
      if (error.code === 'dialogue_changed') {
        if (body === previous) {
          failedReviews.current.delete(key)
          setFailedReview(null)
        }
        dialogueChanged(currentTask, true)
        fetchHistory(currentTask.session_id)
      } else if (error.code === 'human_closed' || error.code === 'NO_PENDING_REVIEW') {
        message.info('本次接待已结束')
        finishHandoff(currentTask)
        refresh = true
      } else {
        // A lost acknowledgement is not proof that the write failed.
        failedReviews.current.set(key, body)
        setFailedReview(body)
        if (error.code === 'session_busy') message.warning('会话正在更新，请稍后重试')
        if (!ending) fetchHistory(currentTask.session_id, true)
      }
    } finally {
      reviewInFlight.current = false
      setSubmitting('')
      if (refresh) fetchPending()
    }
  }

  const untouchedDraft = !!draft && reply === draft
  const endSession = () => {
    if (reply.trim() && !untouchedDraft) setConfirmClose(true)
    else submitReview('close')
  }
  const sendMessage = () => submitReview('continue', reply.trim())
  const tooLong = Array.from(reply.trim()).length > REPLY_LIMIT
  const items = filter ? queue.rows.filter(item => item.state === filter) : queue.rows
  const noStats = (loading || queueError) && !queue.rows.length
  const columns = [
    {
      title: '玩家的问题',
      dataIndex: 'user_query',
      key: 'user_query',
      render: (query, record) => <button type="button" className="ticket-link" disabled={!!joining || !!submitting} onClick={e => openSession(record, e.currentTarget)}>
        <span className="ticket-title" title={query}>{query || '（没有文字内容）'}</span>
        <span className="ticket-id code" title={record.session_id}>{record.player_uid ? `UID ${record.player_uid}` : record.session_id}</span>
      </button>,
    },
    { title: '最近消息', dataIndex: 'last_message', key: 'last_message', render: (text, record) => {
      const summary = record.agent_response !== record.user_query ? record.agent_response : ''
      if (!text && !summary) return <span className="no-message cell-muted">—</span>
      return <span className="queue-preview cell-muted">
        {text ? (record.last_sender === 'player' ? '玩家' : '客服') : '摘要'} · {text || summary}
      </span>
    } },
    { title: '状态', dataIndex: 'state', key: 'state', width: 108, render: (state) =>
      <span className={`chip ${QUEUE_STATES[state].tone}`}>{QUEUE_STATES[state].label}</span> },
    { title: '玩家等待', dataIndex: 'elapsed', key: 'elapsed', width: 104, align: 'right',
      render: (sec) => <span className="wait-time num">{fmtSecs(sec)}</span> },
    {
      title: <span className="sr-only">操作</span>,
      key: 'action',
      width: 96,
      align: 'right',
      render: (_, record) => <Glass tone="accent" className="btn btn-sm btn-primary enter-btn"
        disabled={!!joining || !!submitting} onClick={e => openSession(record, e.currentTarget)}>
        {joining === record.session_id ? '接入中…' : record.state === 'pending' ? '接待' : '继续'}</Glass>,
    },
  ]

  return (
    <>
      <header className="admin-topbar">
        <div>
          <h1>人工接待</h1>
        </div>
        <div className="admin-topbar-actions">
          <Glass className="btn btn-sm" onClick={() => navigate('/accounts')}>测试账号</Glass>
        </div>
      </header>

      <div className="admin-content">
        <dl className="stat-strip queue-stats">
          {Object.entries(QUEUE_STATES).map(([state, { label }]) => <div key={state}>
            <dt>{label}</dt><dd className="stat-value num">{noStats ? '—' : queue.counts[state]}</dd>
          </div>)}
          <div><dt>平均排队</dt><dd className="stat-value num">{noStats ? '—' : fmtSecs(queue.average)}</dd></div>
          <div><dt>最长排队</dt><dd className="stat-value num">{noStats ? '—' : fmtSecs(queue.longest)}</dd></div>
        </dl>

        <section className="table-card queue-table" aria-label="会话队列">
          <div className="table-card-header queue-label">
            <h2>会话队列</h2>
            <GlassSelect className="tickets-filter" aria-label="按接待状态筛选" value={filter}
              active={!!filter} options={FILTERS} onChange={setFilter} placement="bottomRight" popupMatchSelectWidth={150} />
          </div>
          <Spin spinning={loading}>
            {queueError && <div role="alert" className="queue-error">
              <span>{queue.rows.length ? '刷新失败，当前仍显示上次的会话列表。' : '暂时无法加载会话队列。'}</span>
              <Glass className="btn btn-sm" disabled={loading} onClick={() => fetchPending()}>重新加载</Glass>
            </div>}
            {!items.length && !loading && !queueError && (
              <div className="tickets-empty">
                <h2>{filter ? '没有符合条件的会话' : '暂无等待接待的玩家'}</h2>
                {filter ? <Glass className="btn" onClick={() => setFilter('')}>查看全部</Glass>
                  : <Glass className="btn" onClick={() => navigate('/chat')}>去玩家端发起</Glass>}
              </div>
            )}
            {(items.length > 0 || loading) && (
              <Table key={filter} rowKey={handoffKey} columns={columns} dataSource={items} tableLayout="fixed"
                pagination={items.length > 20 ? { pageSize: 20, showSizeChanger: false } : false} />
            )}
          </Spin>
        </section>
      </div>

      <SupportDrawer returnFocus={drawerTrigger}
        className="session-drawer"
        title={currentTask ? '接待会话' : '会话详情'}
        open={drawerOpen}
        onClose={() => { if (!reviewInFlight.current && !confirmClose) closeDrawer() }}
        closable={!submitting}
        size={720}
        extra={
          !PUBLIC_READ_ONLY && <Glass className="btn btn-sm" onClick={endSession} disabled={historyBlocked || !!submitting}>
            {submitting === 'close' ? '正在结束…' : '结束接待'}
          </Glass>
        }
      >
        {currentTask && (
          <div className="drawer-body">
            <dl className="detail-list task-summary">
              {currentTask.player_uid && <><dt>玩家</dt><dd className="task-player">
                <span className="code">UID {currentTask.player_uid}</span>
                <Link target="_blank" rel="noopener" to={`/admin/tickets?player_uid=${encodeURIComponent(currentTask.player_uid)}`}>玩家工单</Link>
              </dd></>}
              <dt>玩家的问题</dt><dd>{assist?.issue || currentTask.agent_response || currentTask.user_query}</dd>
              {!assist && <><dt>已核实</dt><dd className="cell-muted" role="status">正在整理…</dd></>}
              {assist?.verified?.length > 0 && <><dt>已核实</dt><dd>{assist.verified.map((line, i) => <p key={i}>{line}</p>)}</dd></>}
              {assist?.unverified?.length > 0 && <><dt>待核实</dt><dd>{assist.unverified.map((line, i) => <p key={i}>{line}</p>)}</dd></>}
            </dl>

            <IdleTimers task={currentTask} />

            <h3 className="chat-section-label">对话记录</h3>
            <Spin spinning={historyLoading} wrapperClassName="chat-history-wrap">
              {historyError && <div role="alert" className="queue-error">
                <span>对话记录加载失败。</span>
                <Glass className="btn btn-sm" onClick={() => fetchHistory(currentSessionId)}>重新加载</Glass>
              </div>}
              <div className="chat-history" role="log" aria-live="polite" ref={historyRef}
                onScroll={event => {
                  const log = event.currentTarget
                  followHistory.current = log.scrollHeight - log.scrollTop - log.clientHeight <= 12
                }}>
                {history.length === 0 && !historyLoading && !historyError ? (
                  <p className="cell-muted">还没有对话记录。</p>
                ) : (
                  history.map((msg, idx) => {
                    const isUser = msg.role === 'user'
                    const key = msg.id || `${msg.timestamp}-${idx}`
                    if (isNotice(msg)) return <p key={key} className="chat-notice">{msg.content.replace(/^【系统提示】/, '')}</p>
                    const isHumanAgent = msg.role === 'human_agent'
                    const senderLabel = isUser ? '玩家' : isHumanAgent ? '人工客服' : '客服助手'
                    return (
                      <div key={key} className={`chat-bubble-row ${isUser ? 'user' : isHumanAgent ? 'agent human' : 'agent ai'}`}>
                        <span className="bubble-sender">{senderLabel}</span>
                        <div className="chat-bubble">{msg.content}</div>
                      </div>
                    )
                  })
                )}
              </div>
            </Spin>

            {!PUBLIC_READ_ONLY && <div className="reply-area">
              {failedReview && <div role="alert" className="queue-error">
                <span>{failedReview.action === 'close' ? '未能确认接待是否已结束。' : `未能确认发送结果：${failedReview.reply}`}</span>
                {failedReview.action === 'continue' &&
                  <Glass className="btn btn-sm" disabled={historyBlocked || !!submitting} onClick={() => submitReview('continue', failedReview.reply)}>重试发送</Glass>}
              </div>}
              <label htmlFor="agent-reply" className="sr-only">回复玩家</label>
              <Input.TextArea
                id="agent-reply"
                ref={replyInput}
                disabled={submitting === 'close'}
                autoSize={{ minRows: 3, maxRows: 6 }}
                value={reply}
                placeholder="回复玩家"
                aria-invalid={tooLong} aria-describedby={tooLong ? 'agent-reply-limit' : undefined}
                onChange={(e) => changeReply(e.target.value)}
                onPressEnter={(e) => {
                  if (!e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    sendMessage()
                  }
                }}
              />
              <div className="reply-actions">
                {tooLong ? <span className="reply-limit" role="alert" id="agent-reply-limit">回复不能超过 {REPLY_LIMIT} 字</span>
                  : untouchedDraft && <span className="chip chip-accent">AI 草稿</span>}
                <div className="reply-buttons">
                  <GlassSelect className="quick-replies" aria-label="常用回复" placeholder="常用回复"
                    placement="topLeft" popupMatchSelectWidth={168} options={QUICK_REPLIES}
                    value={undefined} disabled={!!submitting || !!reply.trim()}
                    onChange={text => {
                      changeReply(text)
                      requestAnimationFrame(() => replyInput.current?.focus({ cursor: 'end' }))
                    }} />
                  <Glass className="btn" onClick={writeDraft} disabled={historyBlocked || drafting || !!submitting || !!reply.trim()}>
                    {drafting ? '正在起草…' : '生成草稿'}
                  </Glass>
                  <Glass tone="accent" className="btn btn-primary" onClick={sendMessage} disabled={historyBlocked || !!submitting || !reply.trim() || tooLong}>
                    {submitting === 'continue' ? '正在发送…' : '发送'}
                  </Glass>
                </div>
              </div>
            </div>}
          </div>
        )}
      </SupportDrawer>
      <Modal open={confirmClose} title="结束接待前要发送这条回复吗？" onCancel={() => setConfirmClose(false)}
        footer={<div className="end-session-actions">
          <Glass className="btn" onClick={() => setConfirmClose(false)}>取消</Glass>
          <Glass className="btn" disabled={historyBlocked} onClick={() => submitReview('close')}>不发送，结束接待</Glass>
          <Glass tone="accent" className="btn btn-primary" disabled={historyBlocked || tooLong || unconfirmedReply} onClick={() => submitReview('close', reply.trim())}>发送并结束</Glass>
        </div>}>
        <p className="end-session-reply">{reply.trim()}</p>
        {unconfirmedReply && <p role="alert">这条回复可能已送达，请先取消并重试发送。</p>}
      </Modal>
    </>
  )
}

export default AdminPage
