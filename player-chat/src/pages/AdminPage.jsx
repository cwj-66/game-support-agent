import SupportDrawer from '../components/SupportDrawer'
import Glass from '../components/Glass'
import { displayText } from '../displayText'
import { demoFetch } from '../access'
import { useState, useEffect, useCallback, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Table,
  Input,
  message,
  Spin,
} from 'antd'
import { readError } from '../api'
import { API_BASE } from '../config'
import { AUTH_HEADERS, REVIEWER_ID, PUBLIC_READ_ONLY } from '../adminAuth'
import './AdminPage.css'

const HISTORY_POLL_INTERVAL = 3000
const IDLE_LIMIT_SECONDS = 300  // 与后端 HUMAN_USER_IDLE_SECONDS 保持一致

/** 计算距现在多少秒（isoStr 为 null 时返回 null） */
function secondsAgo(isoStr) {
  if (!isoStr) return null
  const time = Date.parse(isoStr)
  return Number.isFinite(time) ? Math.max(0, Math.floor((Date.now() - time) / 1000)) : null
}

/** 格式化秒数为「X分X秒」 */
function fmtSecs(s) {
  if (s === null || s === undefined) return '—'
  if (s < 60) return `${s}秒`
  return `${Math.floor(s / 60)}分${s % 60}秒`
}

function AdminPage() {
  const navigate = useNavigate()
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)
  const [queueError, setQueueError] = useState(false)
  const [historyError, setHistoryError] = useState(false)
  const [joining, setJoining] = useState(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [currentTask, setCurrentTask] = useState(null)
  const [history, setHistory] = useState([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [reply, setReply] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [assist, setAssist] = useState(null)
  const [drafting, setDrafting] = useState(false)
  const [draft, setDraft] = useState('')
  const [, setTick] = useState(0)
  const drawerTrigger = useRef(null)
  const historyRef = useRef(null)
  const followHistory = useRef(true)
  const pendingRequest = useRef(null)
  const historyInFlight = useRef(false)
  const currentTaskRef = useRef(null)

  const selection = useRef(0)
  const historyRequest = useRef(0)

  useEffect(() => {
    if (!drawerOpen) return
    const t = setInterval(() => setTick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [drawerOpen])

  const closeDrawer = useCallback(() => {
    selection.current++
    historyRequest.current++
    historyInFlight.current = false
    followHistory.current = true
    setHistoryError(false)
    currentTaskRef.current = null
    setDrawerOpen(false)
    setCurrentTask(null)
    setReply('')
    setHistory([])
    setAssist(null)
    setDrafting(false)
    setDraft('')
  }, [])

  const fetchPending = useCallback(async (silent = false) => {
    if (silent && pendingRequest.current) return
    const request = new AbortController()
    pendingRequest.current?.abort()
    pendingRequest.current = request
    const selected = selection.current
    if (!silent) setLoading(true)
    try {
      const res = await demoFetch(`${API_BASE}/human/pending`, {
        headers: AUTH_HEADERS, signal: request.signal,
      })
      if (!res.ok) throw new Error('fetch failed')
      const data = await res.json()
      if (request.signal.aborted) return
      setQueueError(false)
      setItems(data.items || [])

      // 若当前打开的会话已被后端清除（超时），自动关闭抽屉
      const task = currentTaskRef.current
      if (task && selected === selection.current) {
        const still = (data.items || []).find((i) => i.session_id === task.session_id)
        if (!still) {
          message.info('用户长时间未回复，接待已自动结束')
          closeDrawer()
        } else {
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

  const fetchHistory = useCallback(async (sessionId, silent = false) => {
    if (sessionId !== currentTaskRef.current?.session_id) return
    // A slow response must not be superseded on every poll.
    if (silent && historyInFlight.current) return
    historyInFlight.current = true
    const request = ++historyRequest.current
    if (!silent) setHistoryLoading(true)
    try {
      // 使用客服专用历史接口（含 human_agent 角色，过滤 ToolMessage）
      const res = await demoFetch(`${API_BASE}/human/history/${sessionId}`, {
        headers: AUTH_HEADERS,
      })
      if (!res.ok) throw new Error('history failed')
      const data = await res.json()
      if (request !== historyRequest.current) return
      setHistoryError(false)
      // Tool calls are stored as assistant messages without text.
      setHistory((data.messages || []).filter((msg, index, all) => msg.content?.trim()
        && !(msg.content === '【系统提示】正在转接人工客服' && index < all.length - 1)))
    } catch {
      if (request === historyRequest.current) setHistoryError(true)
    } finally {
      if (request === historyRequest.current) {
        historyInFlight.current = false
        setHistoryLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    fetchPending()
    const timer = setInterval(() => fetchPending(true), 5000)
    return () => {
      clearInterval(timer)
      pendingRequest.current?.abort()
    }
  }, [fetchPending])

  const currentSessionId = currentTask?.session_id
  useEffect(() => {
    if (!drawerOpen || !currentSessionId) return undefined
    fetchHistory(currentSessionId)
    const timer = setInterval(() => {
      fetchHistory(currentSessionId, true)
    }, HISTORY_POLL_INTERVAL)
    return () => clearInterval(timer)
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
  const loadAssist = async (sessionId, id) => {
    let next = {}
    try {
      const res = await demoFetch(`${API_BASE}/human/assist/${sessionId}`, { method: 'POST', headers: AUTH_HEADERS })
      if (res.ok) next = await res.json()
    } catch { /* 保留原摘要 */ }
    if (selection.current === id) setAssist(next)
  }

  const writeDraft = async () => {
    const id = selection.current
    setDrafting(true)
    try {
      const res = await demoFetch(`${API_BASE}/human/draft/${currentTask.session_id}`, { method: 'POST', headers: AUTH_HEADERS })
      if (!res.ok) throw new Error((await readError(res, '草稿没有生成出来，请直接回复')).message)
      const { draft: text } = await res.json()
      // 等待时客服可能已经开始打字，以客服写的为准
      if (selection.current === id) {
        setDraft(text)
        setReply((current) => current.trim() ? current : text)
      }
    } catch (error) {
      if (selection.current === id) message.error(error instanceof TypeError ? '网络异常，请直接回复' : error.message)
    } finally {
      if (selection.current === id) setDrafting(false)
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
        const res = await demoFetch(`${API_BASE}/human/join/${record.session_id}`, {
          method: 'POST', headers: AUTH_HEADERS,
        })
        if (!res.ok || !(await res.json()).success) throw new Error('join failed')
      }
      if (selection.current !== id) return
      currentTaskRef.current = record
      setCurrentTask(record)
      setHistoryLoading(true)
      setDrawerOpen(true)
      loadAssist(record.session_id, id)
    } catch {
      if (selection.current !== id) return
      message.error('接入失败，请刷新待接待列表后重试')
      fetchPending(true)
    } finally {
      setJoining(null)
    }
  }

  /** 发送消息（继续接待） */
  const sendMessage = async () => {
    if (!currentTask || submitting || PUBLIC_READ_ONLY) return
    const text = reply.trim()
    if (!text) {
      message.warning('请填写回复内容')
      return
    }
    setSubmitting(true)
    try {
      const res = await demoFetch(`${API_BASE}/human/review/${currentTask.session_id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
        body: JSON.stringify({ reply: text, reviewer_id: REVIEWER_ID, action: 'continue' }),
      })
      if (!res.ok) throw new Error('submit failed')
      if (currentTaskRef.current?.session_id !== currentTask.session_id) return
      message.success('消息已发送')
      // Keep a second draft started while the first POST was in flight.
      setReply(current => current === reply ? '' : current)
      followHistory.current = true
      fetchHistory(currentTask.session_id)
    } catch {
      message.error('发送失败')
    } finally {
      setSubmitting(false)
    }
  }

  /** 结束接待（可携带最后一条消息，也可为空） */
  const endSession = async () => {
    if (!currentTask || submitting || PUBLIC_READ_ONLY) return
    setSubmitting(true)
    try {
      // 客服没动过的 AI 草稿不能随结束接待发给玩家
      const text = untouchedDraft ? '' : reply.trim()
      const res = await demoFetch(`${API_BASE}/human/review/${currentTask.session_id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
        body: JSON.stringify({
          reply: text || null,
          reviewer_id: REVIEWER_ID,
          action: 'close',
        }),
      })
      if (!res.ok) throw new Error('close failed')
      if (currentTaskRef.current?.session_id !== currentTask.session_id) return
      message.success('接待已结束')
      closeDrawer()
      fetchPending()
    } catch {
      message.error('结束接待失败')
    } finally {
      setSubmitting(false)
    }
  }

  const untouchedDraft = !!draft && reply === draft
  const noStats = (loading || queueError) && !items.length
  const userIdleSecs = currentTask ? secondsAgo(currentTask.last_user_at) : null
  const agentIdleSecs = currentTask ? secondsAgo(currentTask.last_agent_at) : null
  const userIdleWarning = userIdleSecs !== null && userIdleSecs > IDLE_LIMIT_SECONDS * 0.6

  const avgWait = items.length
    ? Math.round(items.reduce((s, i) => s + (i.wait_time_seconds || 0), 0) / items.length)
    : 0

  const longestWait = Math.max(0, ...items.map(item => item.wait_time_seconds || 0))
  const columns = [
    {
      title: '玩家的问题',
      dataIndex: 'user_query',
      key: 'user_query',
      render: (query, record) => <button type="button" className="ticket-link" disabled={!!joining || submitting} onClick={e => openSession(record, e.currentTarget)}>
        <span className="ticket-title" title={displayText(query)}>{displayText(query) || '（没有文字内容）'}</span>
        <span className="ticket-id code" title={record.session_id}>{record.session_id}</span>
      </button>,
    },
    { title: '摘要', dataIndex: 'agent_response', key: 'agent_response', render: (v) => <span className="cell-muted">{displayText(v) || '—'}</span> },
    { title: '已等待', dataIndex: 'wait_time_seconds', key: 'wait_time_seconds', width: 96, align: 'right', render: (sec) => <span className="wait-time num">{fmtSecs(sec ?? 0)}
      <span className="wait-track" aria-hidden="true"><i style={{ width: (sec || 0) / (longestWait || 1) * 100 + '%' }} /></span>
    </span> },
    {
      title: <span className="sr-only">操作</span>,
      key: 'action',
      width: 96,
      align: 'right',
      render: (_, record) => <Glass tone="accent" className="btn btn-sm btn-primary enter-btn"
        disabled={!!joining || submitting} onClick={e => openSession(record, e.currentTarget)}>{joining === record.session_id ? '接入中…' : '接待'}</Glass>,
    },
  ]

  return (
    <>
      <header className="admin-topbar">
        <div>
          <h1>待接待会话</h1>
        </div>
        <div className="admin-topbar-actions">
          <Glass className="btn btn-sm" onClick={() => navigate('/accounts')}>退出</Glass>
        </div>
      </header>

      <div className="admin-content">
        <dl className="stat-strip queue-stats">
          <div><dt>待接待</dt><dd className="stat-value num">{noStats ? '—' : items.length}</dd></div>
          <div><dt>平均等待</dt><dd className="stat-value num">{noStats ? '—' : fmtSecs(avgWait)}</dd></div>
          <div><dt>最长等待</dt><dd className="stat-value num">{noStats ? '—' : fmtSecs(longestWait)}</dd></div>
        </dl>

        <section className="table-card queue-table" aria-label="会话队列">
          <div className="table-card-header queue-label">
            <h2>会话队列</h2>
          </div>
          <Spin spinning={loading}>
            {queueError && <div role="alert" className="queue-error">
              <span>{items.length ? '刷新失败，当前仍显示上次的会话列表。' : '暂时无法加载会话队列。'}</span>
              <Glass className="btn btn-sm" disabled={loading} onClick={() => fetchPending()}>重新加载</Glass>
            </div>}
            {!items.length && !loading && !queueError && (
              <div className="tickets-empty">
                <h2>暂无等待接待的玩家</h2>
                <Glass className="btn" onClick={() => navigate('/accounts')}>去玩家端发起</Glass>
              </div>
            )}
            {(items.length > 0 || loading) && (
              <Table rowKey="session_id" columns={columns} dataSource={items} tableLayout="fixed"
                pagination={items.length > 20 ? { pageSize: 20, showSizeChanger: false } : false} />
            )}
          </Spin>
        </section>
      </div>

      <SupportDrawer returnFocus={drawerTrigger}
        className="session-drawer"
        title={currentTask ? '接待会话' : '会话详情'}
        open={drawerOpen}
        onClose={closeDrawer}
        size={720}
        extra={
          <Glass className="btn btn-sm" onClick={endSession} disabled={submitting || PUBLIC_READ_ONLY}>
            结束接待
          </Glass>
        }
      >
        {currentTask && (
          <div className="drawer-body">
            <dl className="detail-list task-summary">
              <dt>玩家的问题</dt><dd>{displayText(assist?.issue || currentTask.agent_response || currentTask.user_query)}</dd>
              {!assist && <><dt>已核实</dt><dd className="cell-muted" role="status">正在整理…</dd></>}
              {assist?.verified?.length > 0 && <><dt>已核实</dt><dd>{assist.verified.map((line) => <p key={line}>{displayText(line)}</p>)}</dd></>}
              {assist?.unverified?.length > 0 && <><dt>待核实</dt><dd>{assist.unverified.map((line) => <p key={line}>{displayText(line)}</p>)}</dd></>}
              <dt>会话</dt><dd className="code">{currentTask.session_id}</dd>
            </dl>

            <div className={`idle-timers${userIdleWarning ? ' is-warning' : ''}`} role={userIdleWarning ? 'alert' : undefined}>
              <span>{userIdleSecs === null ? '玩家还没有发言' : <>玩家最后发言 <b className="num">{fmtSecs(userIdleSecs)}</b>前</>}</span>
              <span>{agentIdleSecs === null ? '客服还没有回复过' : <>客服最后回复 <b className="num">{fmtSecs(agentIdleSecs)}</b>前</>}</span>
              {userIdleWarning && <span className="idle-warn">玩家超过 {Math.floor(IDLE_LIMIT_SECONDS / 60)} 分钟未回复会自动结束接待</span>}
            </div>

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
                    if (msg.content.startsWith('【系统提示】')) return <p key={`${msg.timestamp}-${idx}`} className="chat-notice">{msg.content.slice(6)}</p>
                    const isHumanAgent = msg.role === 'human_agent'
                    const senderLabel = isUser ? '玩家' : isHumanAgent ? '人工客服' : '客服助手'
                    return (
                      <div key={`${msg.timestamp}-${idx}`} className={`chat-bubble-row ${isUser ? 'user' : isHumanAgent ? 'agent human' : 'agent ai'}`}>
                        <span className="bubble-sender">{senderLabel}</span>
                        <div className="chat-bubble">{displayText(msg.content).replaceAll('**', '')}</div>
                      </div>
                    )
                  })
                )}
              </div>
            </Spin>

            <div className="reply-area">
              <label htmlFor="agent-reply" className="sr-only">回复玩家</label>
              <Input.TextArea
                id="agent-reply"
                disabled={PUBLIC_READ_ONLY}
                autoSize={{ minRows: 3, maxRows: 6 }}
                value={reply}
                placeholder={PUBLIC_READ_ONLY ? '公开演示仅展示会话；请在本机客服工作台回复玩家。' : '回复玩家，Enter 发送，Shift + Enter 换行'}
                onChange={(e) => setReply(e.target.value)}
                onPressEnter={(e) => {
                  if (!e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    sendMessage()
                  }
                }}
              />
              <div className="reply-actions">
                <span className="cell-muted">{untouchedDraft ? '草稿点「发送」才会发出。' : '结束接待时，输入框里的内容会作为最后一条回复发出。'}</span>
                <div className="reply-buttons">
                  <Glass className="btn" onClick={writeDraft} disabled={drafting || submitting || PUBLIC_READ_ONLY || !!reply.trim()}>
                    {drafting ? '正在起草…' : '生成草稿'}
                  </Glass>
                  <Glass tone="accent" className="btn btn-primary" onClick={sendMessage} disabled={submitting || PUBLIC_READ_ONLY || !reply.trim()}>
                    {submitting ? '正在发送…' : '发送'}
                  </Glass>
                </div>
              </div>
            </div>
          </div>
        )}
      </SupportDrawer>
    </>
  )
}

export default AdminPage
