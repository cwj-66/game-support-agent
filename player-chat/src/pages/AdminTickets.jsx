import { demoFetch } from '../access'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  Table,
  Select,
  Input,
  Drawer,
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

function AdminTickets() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const queue = searchParams.get('queue') || ''
  const team = TEAM_BY_ID[queue]
  const [tickets, setTickets] = useState([])
  const [total, setTotal] = useState(0)
  const [stats, setStats] = useState(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const requestSequence = useRef(0)
  const [statusFilter, setStatusFilter] = useState('')
  const [uidFilter, setUidFilter] = useState('')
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

  const fetchStats = useCallback(async () => {
    try {
      const res = await demoFetch(`${API_BASE}/ticket/stats`, { headers: AUTH_HEADERS })
      if (res.ok) setStats(await res.json())
    } catch {
      // 列表失败时再提示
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
      if (uidFilter.trim()) params.set('player_uid', uidFilter.trim())
      if (queue) params.set('queue', queue)

      const res = await demoFetch(`${API_BASE}/ticket/admin/list?${params}`, {
        headers: AUTH_HEADERS,
      })
      if (!res.ok) {
        throw new Error('获取工单列表失败')
      }
      const data = await res.json()
      if (sequence !== requestSequence.current) return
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

  useEffect(() => { setPage(1) }, [queue])

  useEffect(() => {
    fetchStats()
  }, [fetchStats])

  useEffect(() => {
    fetchTickets()
  }, [fetchTickets])

  const openDetail = async (ticketId) => {
    setDrawerOpen(true)
    setDetailLoading(true)
    setCurrentTicket(null)
    try {
      const res = await demoFetch(`${API_BASE}/ticket/admin/${ticketId}`, {
        headers: AUTH_HEADERS,
      })
      if (!res.ok) {
        message.error('获取工单详情失败')
        setDrawerOpen(false)
        return
      }
      const ticket = await res.json()
      setCurrentTicket(ticket)
      setEditStatus(ticket.status)
      setEditReply(ticket.agent_reply || '')
      setAssignment(ticket.routing?.category || '')
    } catch {
      message.error('网络异常')
      setDrawerOpen(false)
    } finally {
      setDetailLoading(false)
    }
  }

  const saveTicket = async () => {
    if (!currentTicket || saving) return
    setSaving(true)
    try {
      const response = await demoFetch(`${API_BASE}/ticket/${currentTicket.ticket_id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
        body: JSON.stringify({ status: editStatus, agent_reply: editReply, reviewer_id: REVIEWER_ID }),
      })
      if (!response.ok) throw new Error('保存工单失败')
      setCurrentTicket(await response.json())
      message.success('工单处理结果已保存')
      fetchTickets(); fetchStats()
    } catch (error) { message.error(error.message || '保存失败，请重试') }
    finally { setSaving(false) }
  }

  const assignTicket = async () => {
    if (!assignment || !currentTicket || assigning) return
    setAssigning(true)
    try {
      const response = await demoFetch(`${API_BASE}/ticket/admin/${currentTicket.ticket_id}/assign`, {
        method: 'POST', headers: { ...AUTH_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ category: assignment }),
      })
      if (!response.ok) throw new Error('分派保存失败')
      setCurrentTicket(await response.json()); fetchTickets()
      message.success('已分派至对应客服队列')
    } catch (error) { message.error(error.message || '分派保存失败') }
    finally { setAssigning(false) }
  }

  const routingChip = (routing) => <span className={`chip ${routing?.status === 'assigned' ? '' : 'chip-warn'}`}>{routingLabel(routing)}</span>

  const columns = [
    {
      title: '工单',
      dataIndex: 'title',
      key: 'title',
      render: (title, record) => <button type="button" className="ticket-link" onClick={() => openDetail(record.ticket_id)}>
        <span className="ticket-title">{title}</span><span className="ticket-id num">{record.ticket_id}</span>
      </button>,
    },
    { title: '玩家', dataIndex: 'player_uid', key: 'player_uid', width: 96, render: (uid) => <span className="num">{uid}</span> },
    { title: '状态', dataIndex: 'status', key: 'status', width: 96, render: statusChip },
    { title: '优先级', dataIndex: 'priority', key: 'priority', width: 104, render: priorityChip },
    {
      title: '分派', key: 'routing', width: 190,
      render: (_, record) => <>{routingChip(record.routing)}
        <div className="ticket-assignee code">{record.routing?.assignee_id || '等待人工确认'}</div></>,
    },
    { title: '创建时间', dataIndex: 'created_at', key: 'created_at', width: 150, render: (val) => <span className="num cell-muted">{formatTime(val)}</span> },
  ]

  const statValue = (value) => (loading || !stats ? <Skeleton.Input active size="small" style={{ width: 40, minWidth: 40 }} /> : value)
  const heading = team?.name || (queue === 'unassigned' ? '待分派工单' : '全部工单')

  return (
    <>
      <header className="admin-topbar">
        <div>
          <h1>{heading}</h1>
          <p className="admin-topbar-meta">
            {team ? `${team.description} 接单岗位 ${team.agent_id}。`
              : queue === 'unassigned' ? '尚未分类、信息不足、模型信心低或自动分派失败的工单。打开详情可以人工指定客服队列。'
              : '所有玩家提交的工单。助手会按问题类型自动分派到对应客服队列。'}
          </p>
        </div>
        <div className="admin-topbar-actions">
          <button type="button" className="btn btn-sm" onClick={() => navigate('/accounts')}>退出</button>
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

        <section className="table-card" aria-label={heading}>
          <div className="table-card-header">
            <span className="cell-muted">{loading ? '正在加载…' : `共 ${total} 条`}</span>
            <div className="admin-ticket-filters">
              <Input.Search
                allowClear
                placeholder="按玩家 UID 查找"
                aria-label="按玩家 UID 查找"
                style={{ width: 180 }}
                onSearch={(val) => {
                  setUidFilter(val)
                  setPage(1)
                }}
              />
              <Select
                value={statusFilter}
                options={STATUS_OPTIONS}
                aria-label="按状态筛选"
                style={{ width: 130 }}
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
              <p>可能是网络波动或访问已过期。</p>
              <button type="button" className="btn" onClick={fetchTickets}>重新加载</button>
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
              scroll={{ x: 960 }}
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

      <Drawer
        title={currentTicket ? currentTicket.title : '工单详情'}
        open={drawerOpen}
        onClose={() => {
          setDrawerOpen(false)
          setCurrentTicket(null)
        }}
        width={540}
        destroyOnHidden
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

              <section className="detail-section">
                <h3>自动分派</h3>
                <dl className="detail-list">
                  <dt>接单客服</dt><dd>{routingChip(currentTicket.routing)}</dd>
                  <dt>分派结果</dt><dd>{currentTicket.routing?.status === 'assigned' ? <>已分派给 <span className="code">{currentTicket.routing.assignee_id}</span></> : '待分派'}</dd>
                  <dt>分派依据</dt><dd>{currentTicket.routing?.reason || '历史工单尚未进行自动分类。'}</dd>
                  {currentTicket.routing?.confidence != null && <><dt>模型自评信心</dt><dd className="num">{Math.round(currentTicket.routing.confidence * 100)}%</dd></>}
                </dl>
                <div className="ticket-assignment-form">
                  <label htmlFor="ticket-assignee">改派到</label>
                  <Select id="ticket-assignee" aria-label="接单客服" value={assignment || undefined} placeholder="选择客服队列" options={TEAM_OPTIONS} onChange={setAssignment} />
                  <button type="button" className="btn" disabled={!assignment || assigning} onClick={assignTicket}>{assigning ? '正在分派…' : '确认分派'}</button>
                </div>
              </section>

              <section className="detail-section ticket-editor">
                <h3>处理工单</h3>
                <label className="field-label" htmlFor="ticket-status">工单状态</label>
                <Select id="ticket-status" aria-label="工单处理状态" style={{ width: '100%' }}
                  value={editStatus} options={STATUS_OPTIONS.filter((o) => o.value)} onChange={setEditStatus} />
                <label className="field-label" htmlFor="ticket-reply">回复玩家</label>
                <Input.TextArea id="ticket-reply" aria-label="工单处理结果" autoSize={{ minRows: 4, maxRows: 10 }} maxLength={2000} showCount
                  value={editReply} onChange={(e) => setEditReply(e.target.value)} />
                <p className="field-help">玩家在「我的工单」里会看到这段回复。</p>
                <button type="button" className="btn btn-primary" disabled={saving} onClick={saveTicket}>{saving ? '正在保存…' : '保存处理结果'}</button>
              </section>
            </>
          )}
        </Spin>
      </Drawer>
    </>
  )
}

export default AdminTickets
