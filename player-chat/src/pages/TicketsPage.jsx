import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  Table,
  Select,
  Drawer,
  Spin,
  message,
  Grid,
  Pagination,
} from 'antd'
import { apiFetch, readError } from '../api'
import { useAuth } from '../auth'
import {
  STATUS_OPTIONS,
  CATEGORY_MAP,
  formatTime,
  statusChip,
  priorityChip,
} from '../ticketMeta'
import './TicketsPage.css'

function TicketsPage() {
  const screens = Grid.useBreakpoint()
  const { player, logout } = useAuth()
  const [tickets, setTickets] = useState([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [statusFilter, setStatusFilter] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)

  const [drawerOpen, setDrawerOpen] = useState(false)
  const [detailLoading, setDetailLoading] = useState(false)
  const [currentTicket, setCurrentTicket] = useState(null)

  const fetchTickets = useCallback(async () => {
    setLoading(true)
    setLoadError(false)
    try {
      const params = new URLSearchParams({
        page: String(page),
        page_size: String(pageSize),
      })
      if (statusFilter) params.set('status', statusFilter)

      const res = await apiFetch(`/ticket/list?${params}`)
      if (!res.ok) {
        if (res.status === 401) {
          logout()
          message.error('登录已过期，请重新选择测试账号')
        } else {
          setLoadError(true)
          message.error((await readError(res, '工单暂时加载失败，请稍后重试')).message)
        }
        return
      }
      const data = await res.json()
      setTickets(data.tickets || [])
      setTotal(data.total || 0)
    } catch {
      setLoadError(true)
      message.error('工单暂时无法加载，请稍后重试；若访问已过期，请重新登录作品集')
    } finally {
      setLoading(false)
    }
  }, [page, pageSize, statusFilter, logout])

  useEffect(() => {
    fetchTickets()
  }, [fetchTickets])

  const openDetail = async (ticketId) => {
    setDrawerOpen(true)
    setDetailLoading(true)
    setCurrentTicket(null)
    try {
      const res = await apiFetch(`/ticket/${ticketId}`)
      if (!res.ok) {
        message.error('获取工单详情失败')
        setDrawerOpen(false)
        return
      }
      const data = await res.json()
      setCurrentTicket(data)
    } catch {
      message.error('网络异常')
      setDrawerOpen(false)
    } finally {
      setDetailLoading(false)
    }
  }

  const closeDrawer = () => {
    setDrawerOpen(false)
    setCurrentTicket(null)
  }

  const followups = (record) => record.followup_count > 0 && <span className="chip chip-warn">已催办 {record.followup_count} 次</span>

  const columns = [
    {
      title: '工单',
      dataIndex: 'title',
      key: 'title',
      render: (title, record) => <button type="button" className="ticket-link" onClick={() => openDetail(record.ticket_id)}>
        <span className="ticket-title">{title}</span><span className="ticket-id num">{record.ticket_id}</span>
      </button>,
    },
    { title: '状态', dataIndex: 'status', key: 'status', width: 110, render: statusChip },
    {
      title: '优先级',
      dataIndex: 'priority',
      key: 'priority',
      width: 190,
      render: (priority, record) => <span className="chip-row">{priorityChip(priority)}{followups(record)}</span>,
    },
    { title: '创建时间', dataIndex: 'created_at', key: 'created_at', width: 190, render: (val) => <span className="num cell-muted">{formatTime(val)}</span> },
  ]

  const isEmpty = tickets.length === 0 && !loading

  return (
    <div className="tickets-page material-sheet">
      <header className="page-head">
        <div>
          <h1>我的工单</h1>
          <p>{player?.nickname}，UID {player?.uid}。这里只显示这个账号提交的工单，点标题查看处理进展。</p>
        </div>
        <label className="tickets-filter">
          <span className="sr-only">按状态筛选</span>
          <Select
            value={statusFilter}
            options={STATUS_OPTIONS}
            style={{ width: 140 }}
            aria-label="按状态筛选"
            onChange={(val) => {
              setStatusFilter(val)
              setPage(1)
            }}
          />
        </label>
      </header>

      <div className="tickets-panel">
        <Spin spinning={loading}>
          {loadError && !loading ? (
            <div className="tickets-empty" role="alert">
              <h2>工单没有加载出来</h2>
              <p>可能是网络波动或登录已过期。重试一次；仍然不行就回到「测试账号」重新选择账号。</p>
              <button type="button" className="btn" onClick={fetchTickets}>重新加载</button>
            </div>
          ) : isEmpty ? (
            <div className="tickets-empty">
              <h2>{statusFilter ? '没有这个状态的工单' : '这个账号还没有工单'}</h2>
              <p>{statusFilter ? '换一个状态看看，或者清除筛选。' : '在对话里描述问题，助手判断需要人工跟进时会提议帮你创建工单。'}</p>
              {statusFilter
                ? <button type="button" className="btn" onClick={() => { setStatusFilter(''); setPage(1) }}>清除筛选</button>
                : <Link to="/chat" className="btn btn-primary">去对话</Link>}
            </div>
          ) : !screens.md ? (
            <div className="ticket-mobile-list">
              {tickets.map(ticket => (
                <article className="ticket-mobile-item ticket-card" key={ticket.ticket_id}>
                  <button type="button" className="ticket-link" onClick={() => openDetail(ticket.ticket_id)}>
                    <span className="ticket-title">{ticket.title}</span><span className="ticket-id num">{ticket.ticket_id}</span>
                  </button>
                  <div className="chip-row">{statusChip(ticket.status)}{priorityChip(ticket.priority)}{followups(ticket)}</div>
                  <small className="num">{formatTime(ticket.created_at)}</small>
                </article>
              ))}
              <Pagination current={page} pageSize={pageSize} total={total} simple onChange={setPage} />
            </div>
          ) : (
            <Table
              rowKey="ticket_id"
              columns={columns}
              dataSource={tickets}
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
        </Spin>
      </div>

      <Drawer
        title={currentTicket ? currentTicket.title : '工单详情'}
        open={drawerOpen}
        onClose={closeDrawer}
        width={480}
        destroyOnHidden
      >
        <Spin spinning={detailLoading}>
          {currentTicket && <>
            <dl className="detail-list">
              <dt>工单号</dt><dd className="num">{currentTicket.ticket_id}</dd>
              <dt>状态</dt><dd>{statusChip(currentTicket.status)}</dd>
              <dt>优先级</dt><dd>{priorityChip(currentTicket.priority)}</dd>
              {currentTicket.category && <><dt>分类</dt><dd>{CATEGORY_MAP[currentTicket.category] || currentTicket.category}</dd></>}
              <dt>创建时间</dt><dd className="num">{formatTime(currentTicket.created_at)}</dd>
              {currentTicket.resolved_at && <><dt>解决时间</dt><dd className="num">{formatTime(currentTicket.resolved_at)}</dd></>}
              <dt>人工处理</dt><dd>{currentTicket.human_reviewed ? '已由客服处理' : '还没有'}</dd>
              {currentTicket.interrupt_reason && <><dt>转人工原因</dt><dd>{currentTicket.interrupt_reason}</dd></>}
            </dl>
            <section className="detail-section">
              <h3>问题描述</h3>
              <p className="detail-text">{currentTicket.description}</p>
            </section>
            <section className="detail-section">
              <h3>客服回复</h3>
              {currentTicket.agent_reply ? <p className="detail-reply">{currentTicket.agent_reply}</p> : <p className="cell-muted">客服还没有回复，处理后会显示在这里。</p>}
            </section>
          </>}
        </Spin>
      </Drawer>
    </div>
  )
}

export default TicketsPage
