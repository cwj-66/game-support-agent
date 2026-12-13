import { demoFetch } from '../access'
import { useState, useEffect, useCallback, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Table,
  Input,
  message,
  Spin,
  Drawer,
} from 'antd'
import { API_BASE } from '../config'
import { AUTH_HEADERS, REVIEWER_ID, PUBLIC_READ_ONLY } from '../adminAuth'
import './AdminPage.css'

const HISTORY_POLL_INTERVAL = 3000
const IDLE_LIMIT_SECONDS = 300  // 与后端 HUMAN_USER_IDLE_SECONDS 保持一致

const RISK = {
  low: { text: '低风险', tone: 'ok' },
  medium: { text: '中风险', tone: 'warn' },
  high: { text: '高风险', tone: 'danger' },
}
const riskChip = (level) => {
  const info = RISK[level]
  return <span className={`chip${info ? ` chip-${info.tone}` : ''}`}>{info?.text || '未评估'}</span>
}

/** 计算距现在多少秒（isoStr 为 null 时返回 null） */
function secondsAgo(isoStr) {
  if (!isoStr) return null
  try {
    return Math.floor((Date.now() - new Date(isoStr).getTime()) / 1000)
  } catch {
    return null
  }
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
  const [loading, setLoading] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [currentTask, setCurrentTask] = useState(null)
  const [history, setHistory] = useState([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [reply, setReply] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [tick, setTick] = useState(0)
  const historyEndRef = useRef(null)
  const currentTaskRef = useRef(null)

  // 同步 ref，方便定时器里访问最新 currentTask
  useEffect(() => {
    currentTaskRef.current = currentTask
  }, [currentTask])

  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [])

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false)
    setCurrentTask(null)
    setReply('')
    setHistory([])
  }, [])

  const fetchPending = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      const res = await demoFetch(`${API_BASE}/human/pending`, {
        headers: AUTH_HEADERS,
      })
      if (!res.ok) throw new Error('fetch failed')
      const data = await res.json()
      setItems(data.items || [])

      // 若当前打开的会话已被后端清除（超时），自动关闭抽屉
      const task = currentTaskRef.current
      if (task && drawerOpen) {
        const still = (data.items || []).find((i) => i.session_id === task.session_id)
        if (!still) {
          message.info('用户长时间未回复，接待已自动结束')
          closeDrawer()
        } else {
          setCurrentTask(still)
        }
      }
    } catch {
      if (!silent) message.error('获取待接待列表失败')
    } finally {
      if (!silent) setLoading(false)
    }
  }, [drawerOpen, closeDrawer])

  const fetchHistory = useCallback(async (sessionId, silent = false) => {
    if (!silent) setHistoryLoading(true)
    try {
      // 使用客服专用历史接口（含 human_agent 角色，过滤 ToolMessage）
      const res = await demoFetch(`${API_BASE}/human/history/${sessionId}`, {
        headers: AUTH_HEADERS,
      })
      if (!res.ok) throw new Error('history failed')
      const data = await res.json()
      setHistory(data.messages || [])
    } catch {
      if (!silent) {
        message.error('获取对话历史失败')
        setHistory([])
      }
    } finally {
      if (!silent) setHistoryLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchPending()
    const timer = setInterval(() => fetchPending(true), 5000)
    return () => clearInterval(timer)
  }, [fetchPending])

  const currentSessionId = currentTask?.session_id
  useEffect(() => {
    if (!drawerOpen || !currentSessionId) return undefined
    fetchHistory(currentSessionId, true)
    const timer = setInterval(() => {
      fetchHistory(currentSessionId, true)
    }, HISTORY_POLL_INTERVAL)
    return () => clearInterval(timer)
  }, [drawerOpen, currentSessionId, fetchHistory])

  useEffect(() => {
    historyEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [history])

  const openSession = async (record) => {
    setCurrentTask(record)
    setReply('')
    setHistory([])
    setDrawerOpen(true)

    try {
      if (!PUBLIC_READ_ONLY) await demoFetch(`${API_BASE}/human/join/${record.session_id}`, {
        method: 'POST',
        headers: AUTH_HEADERS,
      })
    } catch (e) {
      console.error('Join failed', e)
    }

    fetchHistory(record.session_id)
  }

  /** 发送消息（继续接待） */
  const sendMessage = async () => {
    if (PUBLIC_READ_ONLY) return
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
      message.success('消息已发送')
      setReply('')
      fetchHistory(currentTask.session_id, true)
    } catch {
      message.error('发送失败')
    } finally {
      setSubmitting(false)
    }
  }

  /** 结束接待（可携带最后一条消息，也可为空） */
  const endSession = async () => {
    if (PUBLIC_READ_ONLY) return
    setSubmitting(true)
    try {
      const text = reply.trim()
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
      message.success('接待已结束')
      closeDrawer()
      fetchPending()
    } catch {
      message.error('结束接待失败')
    } finally {
      setSubmitting(false)
    }
  }

  const userIdleSecs = currentTask ? secondsAgo(currentTask.last_user_at) : null
  const agentIdleSecs = currentTask ? secondsAgo(currentTask.last_agent_at) : null
  const userIdleWarning = userIdleSecs !== null && userIdleSecs > IDLE_LIMIT_SECONDS * 0.6

  const highRiskCount = items.filter((i) => i.risk_level === 'high').length
  const avgWait = items.length
    ? Math.round(items.reduce((s, i) => s + (i.wait_time_seconds || 0), 0) / items.length)
    : 0

  const columns = [
    {
      title: '玩家的问题',
      dataIndex: 'user_query',
      key: 'user_query',
      render: (query, record) => <button type="button" className="ticket-link" onClick={() => openSession(record)}>
        <span className="ticket-title">{query || '（没有文字内容）'}</span>
        <span className="ticket-id code">{record.session_id}</span>
      </button>,
    },
    { title: '转人工原因', dataIndex: 'interrupt_reason', key: 'interrupt_reason', ellipsis: true, render: (v) => v || '—' },
    { title: '助手已做的处理', dataIndex: 'agent_response', key: 'agent_response', ellipsis: true, render: (v) => <span className="cell-muted">{v || '—'}</span> },
    { title: '风险', dataIndex: 'risk_level', key: 'risk_level', width: 96, render: riskChip },
    { title: '已等待', dataIndex: 'wait_time_seconds', key: 'wait_time_seconds', width: 96, align: 'right', render: (sec) => <span className="num">{fmtSecs(sec ?? 0)}</span> },
    {
      title: <span className="sr-only">操作</span>,
      key: 'action',
      width: 96,
      align: 'right',
      render: (_, record) => <button type="button" className="btn btn-sm btn-primary enter-btn" onClick={() => openSession(record)}>接待</button>,
    },
  ]

  return (
    <>
      <header className="admin-topbar">
        <div>
          <h1>待接待会话</h1>
          <p className="admin-topbar-meta">玩家确认转人工后进入这里，列表每 5 秒自动刷新。</p>
        </div>
        <div className="admin-topbar-actions">
          <button type="button" className="btn btn-sm" onClick={() => navigate('/accounts')}>退出</button>
        </div>
      </header>

      <div className="admin-content">
        <dl className="stat-strip">
          <div><dt>待接待</dt><dd className="stat-value num">{items.length}</dd></div>
          <div><dt>平均等待</dt><dd className="stat-value num">{fmtSecs(avgWait)}</dd></div>
          <div><dt>高风险</dt><dd className={`stat-value num${highRiskCount ? ' is-alert' : ''}`}>{highRiskCount}</dd></div>
        </dl>

        <section className="table-card" aria-label="会话队列">
          <Spin spinning={loading}>
            {items.length === 0 && !loading ? (
              <div className="tickets-empty">
                <h2>现在没有等待接待的玩家</h2>
                <p>在玩家端让助手转接人工客服（例如账号 10002 的封禁申诉），会话会出现在这里。</p>
                <button type="button" className="btn" onClick={() => navigate('/accounts')}>去玩家端发起</button>
              </div>
            ) : (
              <Table rowKey="session_id" columns={columns} dataSource={items} pagination={false} scroll={{ x: 900 }} />
            )}
          </Spin>
        </section>
      </div>

      <Drawer
        className="session-drawer"
        title={currentTask ? '接待会话' : '会话详情'}
        open={drawerOpen}
        onClose={closeDrawer}
        width={720}
        destroyOnHidden
        extra={
          <button type="button" className="btn btn-sm" onClick={endSession} disabled={submitting || PUBLIC_READ_ONLY}>
            结束接待
          </button>
        }
      >
        {currentTask && (
          <div className="drawer-body">
            <dl className="detail-list task-summary">
              <dt>玩家的问题</dt><dd>{currentTask.user_query}</dd>
              <dt>转人工原因</dt><dd>{currentTask.interrupt_reason || '未说明'}</dd>
              <dt>风险</dt><dd>{riskChip(currentTask.risk_level)}</dd>
              <dt>会话</dt><dd className="code">{currentTask.session_id}</dd>
            </dl>

            <div className={`idle-timers${userIdleWarning ? ' is-warning' : ''}`} key={tick} role={userIdleWarning ? 'alert' : undefined}>
              <span>{userIdleSecs === null ? '玩家还没有发言' : <>玩家 <b className="num">{fmtSecs(userIdleSecs)}</b> 未回复</>}</span>
              <span>{agentIdleSecs === null ? '客服还没有回复过' : <>客服 <b className="num">{fmtSecs(agentIdleSecs)}</b> 未回复</>}</span>
              {userIdleWarning && <span className="idle-warn">玩家超过 {Math.floor(IDLE_LIMIT_SECONDS / 60)} 分钟未回复会自动结束接待</span>}
            </div>

            <h3 className="chat-section-label">对话记录</h3>
            <Spin spinning={historyLoading}>
              <div className="chat-history" role="log" aria-live="polite">
                {history.length === 0 && !historyLoading ? (
                  <p className="cell-muted">还没有对话记录。</p>
                ) : (
                  history.map((msg, idx) => {
                    const isUser = msg.role === 'user'
                    const isHumanAgent = msg.role === 'human_agent'
                    const senderLabel = isUser ? '玩家' : isHumanAgent ? '人工客服' : '客服助手'
                    return (
                      <div key={`${msg.timestamp}-${idx}`} className={`chat-bubble-row ${isUser ? 'user' : isHumanAgent ? 'agent human' : 'agent ai'}`}>
                        <span className="bubble-sender">{senderLabel}</span>
                        <div className="chat-bubble">{msg.content}</div>
                      </div>
                    )
                  })
                )}
                <div ref={historyEndRef} />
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
                  if (!e.shiftKey) {
                    e.preventDefault()
                    sendMessage()
                  }
                }}
              />
              <div className="reply-actions">
                <span className="cell-muted">结束接待时，输入框里的内容会作为最后一条回复发出。</span>
                <button type="button" className="btn btn-primary" onClick={sendMessage} disabled={submitting || PUBLIC_READ_ONLY || !reply.trim()}>
                  {submitting ? '正在发送…' : '发送'}
                </button>
              </div>
            </div>
          </div>
        )}
      </Drawer>
    </>
  )
}

export default AdminPage
