import SupportDrawer from '../components/SupportDrawer'
import Glass from '../components/Glass'
import GlassSelect, { StatusFilter, TicketStatus } from '../components/GlassSelect'
import { displayText } from '../displayText'
import { demoFetch } from '../access'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  Table,
  Input,
  Spin,
  message,
  Skeleton,
} from 'antd'
import { API_BASE } from '../config'
import { AUTH_HEADERS, REVIEWER_ID } from '../adminAuth'
import {
  STATUS_OPTIONS,
  CATEGORY_MAP,
  formatTime,
  statusChip,
  priorityChip,
} from '../ticketMeta'
import './AdminPage.css'
import { TEAM_BY_ID, TEAM_OPTIONS, routingLabel } from '../supportTeams'

const REPLY_LIMIT = 2000
const replyLength = text => Array.from(text).length
const showRouting = ticket => ticket.status !== 'resolved' || ticket.routing?.status === 'assigned'

function AdminTickets() {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const queue = searchParams.get('queue') || ''
  const uidFilter = searchParams.get('player_uid')?.trim() || ''
  const team = TEAM_BY_ID[queue]
  const [tickets, setTickets] = useState([])
  const [total, setTotal] = useState(0)
  const [stats, setStats] = useState(null)
  const [statsError, setStatsError] = useState(false)
  const statsSequence = useRef(0)
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const requestSequence = useRef(0)
  const drawerTrigger = useRef(null)
  const detailSequence = useRef(0)
  const [statusFilter, setStatusFilter] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [detailLoading, setDetailLoading] = useState(false)
  const [currentTicket, setCurrentTicket] = useState(null)
  const [editStatus, setEditStatus] = useState('pending')
  const [editReply, setEditReply] = useState('')
  const [saving, setSaving] = useState(false)
  const [assignment, setAssignment] = useState('')
  const [assigning, setAssigning] = useState(false)
  const [conflict, setConflict] = useState('')
  const [savedDraft, setSavedDraft] = useState(null)
  const busy = saving || assigning || detailLoading || !!conflict
  const replyError = editStatus === 'resolved' && !editReply.trim()
    ? '请先填写给玩家的处理结果'
    : replyLength(editReply) > REPLY_LIMIT ? `处理结果不能超过 ${REPLY_LIMIT} 字` : ''

  const fetchStats = useCallback(async () => {
    const sequence = ++statsSequence.current
    try {
      const res = await demoFetch(`${API_BASE}/ticket/stats`, { headers: AUTH_HEADERS })
      if (!res.ok) throw new Error()
      const data = await res.json()
      if (sequence !== statsSequence.current) return
      setStats(data)
      setStatsError(false)
    } catch {
      if (sequence === statsSequence.current) setStatsError(true)
    }
  }, [])

  const fetchTickets = useCallback(async () => {
    const sequence = ++requestSequence.current
    setLoading(true)
    setLoadError(false)
    try {
      const params = new URLSearchParams({
        page: String(page),
        page_size: String(pageSize),
      })
      if (statusFilter) params.set('status', statusFilter)
      if (uidFilter) params.set('player_uid', uidFilter)
      if (queue) params.set('queue', queue)

      const res = await demoFetch(`${API_BASE}/ticket/admin/list?${params}`, {
        headers: AUTH_HEADERS,
      })
      if (!res.ok) {
        throw new Error('获取工单列表失败')
      }
      const data = await res.json()
      if (sequence !== requestSequence.current) return
      const lastPage = Math.max(1, Math.ceil((data.total || 0) / pageSize))
      if (page > lastPage) {
        setPage(lastPage)
        return
      }
      setTickets(data.tickets || [])
      setTotal(data.total || 0)
    } catch {
      if (sequence !== requestSequence.current) return
      setLoadError(true)
      message.error('工单加载失败，请重试')
    } finally {
      if (sequence === requestSequence.current) setLoading(false)
    }
  }, [page, pageSize, statusFilter, uidFilter, queue])

  useEffect(() => { setPage(1) }, [queue, uidFilter])

  useEffect(() => {
    fetchStats()
  }, [fetchStats])

  useEffect(() => {
    fetchTickets()
  }, [fetchTickets, revision])

  const openDetail = async (ticketId, trigger, reopening = false) => {
    drawerTrigger.current = trigger
    const sequence = ++detailSequence.current
    setDrawerOpen(true)
    setDetailLoading(true)
    if (!reopening) {
      setCurrentTicket(null)
      setConflict('')
      setSavedDraft(null)
    }
    try {
      const res = await demoFetch(`${API_BASE}/ticket/admin/${ticketId}`, {
        headers: AUTH_HEADERS,
      })
      if (sequence !== detailSequence.current) return
      if (!res.ok) throw new Error()
      const ticket = await res.json()
      if (sequence !== detailSequence.current) return
      const hasDraft = reopening && editReply !== (currentTicket.agent_reply || '')
      const sameResult = reopening && ticket.status === currentTicket.status
        && ticket.agent_reply === currentTicket.agent_reply
      // A routing conflict can be independent of an unsaved reply. If the
      // result also changed, show it first and let staff recover their text.
      setSavedDraft(!sameResult && hasDraft && editReply && editReply !== ticket.agent_reply ? editReply : null)
      setCurrentTicket(ticket)
      setEditStatus(sameResult ? editStatus : ticket.status)
      setEditReply(sameResult ? editReply : ticket.agent_reply || '')
      setAssignment(ticket.routing?.category || '')
      setConflict('')
    } catch {
      if (sequence !== detailSequence.current) return
      message.error('获取工单详情失败，请重试')
      if (!reopening) setDrawerOpen(false)
    } finally {
      if (sequence === detailSequence.current) setDetailLoading(false)
    }
  }

  const reportConflict = (sequence, operation) => {
    if (sequence === detailSequence.current) setConflict(operation)
    else message.warning('工单已变更，请重新打开后再操作')
    setRevision(previous => previous + 1)
    fetchStats()
  }

  const saveTicket = async () => {
    if (!currentTicket || busy || replyError) return
    const sequence = detailSequence.current
    setSaving(true)
    try {
      const response = await demoFetch(`${API_BASE}/ticket/${currentTicket.ticket_id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
        body: JSON.stringify({ expected_status: currentTicket.status, expected_reply: currentTicket.agent_reply, status: editStatus, agent_reply: editReply, reviewer_id: REVIEWER_ID }),
      })
      if (response.status === 409) return reportConflict(sequence, 'save')
      if (!response.ok) throw new Error('保存工单失败')
      const updated = await response.json()
      if (sequence === detailSequence.current) {
        setCurrentTicket(updated)
        setEditStatus(updated.status)
        setEditReply(updated.agent_reply || '')
        setAssignment(updated.routing?.category || '')
        setSavedDraft(null)
      }
      message.success('工单处理结果已保存')
      // Refresh with the active queue, filters and page even if they changed during save.
      setRevision(previous => previous + 1)
      fetchStats()
    } catch (error) { message.error(error instanceof TypeError ? '网络异常，工单未能保存，请重试' : error.message) }
    finally { setSaving(false) }
  }

  const assignTicket = async () => {
    if (!assignment || !currentTicket || currentTicket.status === 'resolved' || busy) return
    const sequence = detailSequence.current
    setAssigning(true)
    try {
      const response = await demoFetch(`${API_BASE}/ticket/admin/${currentTicket.ticket_id}/assign`, {
        method: 'POST', headers: { ...AUTH_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ category: assignment, expected_classified_at: currentTicket.routing?.classified_at ?? null }),
      })
      if (response.status === 409) return reportConflict(sequence, 'assign')
      if (!response.ok) throw new Error('分派保存失败')
      const updated = await response.json()
      if (sequence === detailSequence.current) {
        setCurrentTicket((prev) => prev && { ...prev, routing: updated.routing })
      }
      setRevision(previous => previous + 1)
      message.success('已分派至对应客服队列')
    } catch (error) { message.error(error instanceof TypeError ? '网络异常，请重试分派' : error.message) }
    finally { setAssigning(false) }
  }

  const routingChip = (routing) => <span className={`chip ${routing?.status === 'assigned' ? '' : 'chip-warn'}`}>{routingLabel(routing)}</span>
  const conflictNotice = conflict && <div role="alert" className="queue-error">
    <span>{conflict === 'assign' ? '工单分派已变更，请重新打开后再操作' : '工单已被修改，请重新打开后再保存'}</span>
    <Glass className="btn btn-sm" disabled={detailLoading} onClick={() => openDetail(currentTicket.ticket_id, drawerTrigger.current, true)}>重新打开</Glass>
  </div>

  const columns = [
    {
      title: '工单',
      dataIndex: 'title',
      key: 'title',
      render: (title, record) => <button type="button" className="ticket-link" onClick={e => openDetail(record.ticket_id, e.currentTarget)}>
        <span className="ticket-title" title={title}>{title}</span><span className="ticket-id num" title={record.ticket_id}>{record.ticket_id}</span>
      </button>,
    },
    { title: '玩家', dataIndex: 'player_uid', key: 'player_uid', width: 96, render: (uid) => <span className="num">{uid}</span> },
    { title: '状态', dataIndex: 'status', key: 'status', width: 96, render: statusChip },
    { title: '优先级', dataIndex: 'priority', key: 'priority', width: 104, render: priorityChip },
    {
      title: '分派', key: 'routing', width: 190,
      render: (_, record) => !showRouting(record) ? '—' : <>{routingChip(record.routing)}
        <div className="ticket-assignee code">{record.routing?.assignee_id || '等待人工确认'}</div></>,
    },
    { title: '创建时间', dataIndex: 'created_at', key: 'created_at', width: 150, render: (val) => <span className="num cell-muted">{formatTime(val)}</span> },
  ]

  const statValue = (value) => statsError ? '—' : (!stats ? <Skeleton.Input active size="small" style={{ width: 40, minWidth: 40 }} /> : value)
  const heading = team?.name || (queue === 'unassigned' ? '待分派工单' : '全部工单')

  return (
    <>
      <header className="admin-topbar">
        <div>
          <h1>{heading}</h1>
          {team && <p className="admin-topbar-meta">{displayText(team.description)} 接单岗位 {team.agent_id}</p>}
        </div>
        <div className="admin-topbar-actions">
          <Glass className="btn btn-sm" onClick={() => navigate('/accounts')}>测试账号</Glass>
        </div>
      </header>

      <div className="admin-content">
        <dl className="stat-strip" aria-label="全部工单统计">
          <div><dt>全部</dt><dd className="stat-value num">{statValue(stats?.total)}</dd></div>
          <div><dt>待处理</dt><dd className="stat-value num">{statValue(stats?.pending)}</dd></div>
          <div><dt>处理中</dt><dd className="stat-value num">{statValue(stats?.processing)}</dd></div>
          <div><dt>已解决</dt><dd className="stat-value num">{statValue(stats?.resolved)}</dd></div>
          <div><dt>已升级</dt><dd className={`stat-value num${stats?.escalated ? ' is-alert' : ''}`}>{statValue(stats?.escalated)}</dd></div>
        </dl>

        {statsError && <div className="queue-error" role="alert">
          <span>工单统计暂时不可用。</span>
          <Glass className="btn btn-sm" onClick={fetchStats}>重试统计</Glass>
        </div>}

        <section className="table-card ticket-table" aria-label={heading}>
          <div className="table-card-header">
            <span className="cell-muted">{loading ? '正在加载…' : loadError ? '加载失败' : `共 ${total} 条`}</span>
            <div className="admin-ticket-filters">
              <Input.Search
                key={uidFilter}
                defaultValue={uidFilter}
                allowClear
                placeholder="搜索玩家 UID"
                aria-label="按玩家 UID 查找"
                style={{ width: 180 }}
                onSearch={(val) => {
                  const next = new URLSearchParams(searchParams)
                  if (val.trim()) next.set('player_uid', val.trim())
                  else next.delete('player_uid')
                  setSearchParams(next, { replace: true })
                  setPage(1)
                }}
              />
              <StatusFilter
                value={statusFilter}
                onChange={(val) => {
                  setStatusFilter(val)
                  setPage(1)
                }}
              />
            </div>
          </div>
          {loading ? (
            <div role="status" className="table-skeleton"><Skeleton active paragraph={{ rows: 5 }} title={false} /><span className="sr-only">正在加载工单…</span></div>
          ) : loadError ? (
            <div role="alert" className="tickets-empty">
              <h2>工单没有加载出来</h2>
              <p>可能是网络波动，请稍后重试。</p>
              <Glass className="btn" onClick={fetchTickets}>重新加载</Glass>
            </div>
          ) : tickets.length === 0 ? (
            <div className="tickets-empty">
              <h2>没有符合条件的工单</h2>
              <p>{uidFilter || statusFilter ? '换个筛选条件试试。' : '这个队列现在是空的。'}</p>
            </div>
          ) : (
            <Table
              rowKey="ticket_id"
              columns={columns}
              dataSource={tickets}
              tableLayout="fixed"
              pagination={total > pageSize ? {
                current: page,
                pageSize,
                total,
                showSizeChanger: true,
                showTotal: (t) => `共 ${t} 条`,
                onChange: (p, ps) => {
                  setPage(p)
                  setPageSize(ps)
                },
              } : false}
            />
          )}
        </section>
      </div>

      <SupportDrawer returnFocus={drawerTrigger}
        className="admin-ticket-drawer"
        title={<h2>{currentTicket ? currentTicket.title : '工单详情'}</h2>}
        open={drawerOpen}
        onClose={() => {
          detailSequence.current++
          setDrawerOpen(false)
          setCurrentTicket(null)
        }}
        size={540}
      >
        <Spin spinning={detailLoading}>
          {currentTicket && (
            <>
              <dl className="detail-list">
                <dt>工单号</dt><dd className="num">{currentTicket.ticket_id}</dd>
                <dt>玩家</dt><dd className="num">UID {currentTicket.player_uid}</dd>
                <dt>状态</dt><dd>{statusChip(currentTicket.status)}</dd>
                <dt>优先级</dt><dd>{priorityChip(currentTicket.priority)}</dd>
                {currentTicket.category && <><dt>分类</dt><dd>{CATEGORY_MAP[currentTicket.category] || currentTicket.category}</dd></>}
                <dt>创建时间</dt><dd className="num">{formatTime(currentTicket.created_at)}</dd>
                {currentTicket.resolved_at && <><dt>解决时间</dt><dd className="num">{formatTime(currentTicket.resolved_at)}</dd></>}
                {currentTicket.interrupt_reason && <><dt>转人工原因</dt><dd>{currentTicket.interrupt_reason}</dd></>}
                <dt>人工处理</dt><dd>{currentTicket.human_reviewed ? `是${currentTicket.reviewer_id ? `，处理人 ${currentTicket.reviewer_id}` : ''}` : '否'}</dd>
              </dl>

              <section className="detail-section">
                <h3>问题描述</h3>
                <p className="detail-text">{currentTicket.description}</p>
              </section>

              {showRouting(currentTicket) && <section className="detail-section">
                <h3>工单分派</h3>
                <dl className="detail-list">
                  <dt>接单客服</dt><dd>{routingChip(currentTicket.routing)}</dd>
                  <dt>分派结果</dt><dd>{currentTicket.routing?.status === 'assigned' ? <>已分派给 <span className="code">{currentTicket.routing.assignee_id}</span></> : '待分派'}</dd>
                  <dt>分派依据</dt><dd>{currentTicket.routing?.reason || '未自动分类'}</dd>
                  {currentTicket.routing?.confidence != null && <><dt>模型自评信心</dt><dd className="num">{Math.round(currentTicket.routing.confidence * 100)}%</dd></>}
                </dl>
                {currentTicket.status !== 'resolved' && <div className="ticket-assignment-form">
                  <label htmlFor="ticket-assignee">{currentTicket.routing?.status === 'assigned' ? '改派到' : '分派到'}</label>
                  <GlassSelect id="ticket-assignee" aria-label="接单客服" disabled={busy} value={assignment || undefined} placeholder="选择客服队列" options={TEAM_OPTIONS} onChange={setAssignment} />
                  {conflict !== 'assign' && <Glass className="btn" disabled={!assignment || busy} onClick={assignTicket}>{assigning ? '正在分派…' : '确认分派'}</Glass>}
                </div>}
                {conflict === 'assign' && conflictNotice}
              </section>}

              <section className="detail-section ticket-editor">
                <h3>处理工单</h3>
                <label className="field-label" htmlFor="ticket-status">工单状态</label>
                <GlassSelect id="ticket-status" aria-label="工单处理状态" disabled={busy}
                  optionRender={({ value }) => <TicketStatus status={value} />}
                  value={editStatus} options={STATUS_OPTIONS.filter((o) => o.value)} onChange={setEditStatus} />
                <div className="field-label ticket-reply-label">
                  <label htmlFor="ticket-reply">回复玩家</label>
                  {savedDraft && <Glass className="btn btn-sm" disabled={busy}
                    onClick={() => { setEditReply(savedDraft); setSavedDraft(null) }}>恢复上次草稿</Glass>}
                </div>
                <Input.TextArea id="ticket-reply" aria-label="工单处理结果" autoSize={{ minRows: 4, maxRows: 10 }}
                  count={{ show: true, max: REPLY_LIMIT, strategy: replyLength }} disabled={busy}
                  aria-invalid={!!replyError} aria-describedby={replyError ? 'ticket-reply-error' : undefined}
                  value={editReply} onChange={(e) => { setEditReply(e.target.value); setSavedDraft(null) }} />
                {replyError && <p id="ticket-reply-error" className="reply-limit" role="alert">{replyError}</p>}
                {conflict !== 'save' && <Glass tone="accent" className="btn btn-primary" disabled={busy || !!replyError} onClick={saveTicket}>{saving ? '正在保存…' : '保存处理结果'}</Glass>}
                {conflict === 'save' && conflictNotice}
              </section>
            </>
          )}
        </Spin>
      </SupportDrawer>
    </>
  )
}

export default AdminTickets
