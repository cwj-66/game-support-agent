import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  Spin,
  message,
  Grid,
  Pagination,
} from 'antd'
import {
  CheckOutlined, ClockCircleOutlined, CopyOutlined,
  CustomerServiceOutlined, FileTextOutlined,
  ExclamationCircleOutlined, MessageOutlined, ReloadOutlined, RightOutlined,
} from '@ant-design/icons'
import SupportDrawer from '../components/SupportDrawer'
import Glass from '../components/Glass'
import { StatusFilter, TicketStatus } from '../components/GlassSelect'
import { routingLabel } from '../supportTeams'
import { readError } from '../api'
import usePlayerApi from '../usePlayerApi'
import {
  CATEGORY_MAP,
  formatTime,
  STATUS_MAP,
  priorityChip,
} from '../ticketMeta'
import './TicketsPage.css'

function TicketRow({ ticket, selected, onSelect }) {
  const { ticket_id, title, status, created_at } = ticket
  return (
    <button type="button" className="ticket-card" aria-current={selected || undefined}
      onClick={event => onSelect(ticket, event.currentTarget)}>
      <span className="request-line">
        <TicketStatus status={status} />
        <time dateTime={created_at} className="num" title={formatTime(created_at)}>
          {formatTime(created_at).replace(/^\d{4}-/, '')}
        </time>
      </span>
      <span className="request-line">
        <strong>{title}</strong>
        <RightOutlined aria-hidden="true" />
      </span>
      <span className="request-ref"><span className="code">{ticket_id}</span>
        {ticket.followup_count > 0 && <span className="chip chip-warn">已催办 {ticket.followup_count} 次</span>}
      </span>
    </button>
  )
}

function ProgressItem({ icon, title, date, children }) {
  return <li>
    <span className="progress-icon" aria-hidden="true">{icon}</span>
    <div>
      <div className="progress-heading"><h4>{title}</h4>
        {date && <time dateTime={date} className="num">{formatTime(date)}</time>}
      </div>
      {children && <p>{children}</p>}
    </div>
  </li>
}

function TicketDetail({ ticket }) {
  const { ticket_id, status, routing, category, agent_reply, human_reviewed, updated_at, resolved_at } = ticket
  const team = routingLabel(routing)
  const copyId = async () => {
    try {
      await navigator.clipboard.writeText(ticket_id)
      message.success('已复制工单号')
    } catch {
      message.info('请选中工单号手动复制')
    }
  }
  return (
    <article className="request-detail" aria-label="工单详情">
      <header>
        <div className="request-number">
          <span className="code">{ticket_id}</span>
          <button type="button" onClick={copyId} aria-label="复制工单号" title="复制工单号"><CopyOutlined /></button>
        </div>
        <div className="request-title">
          <h2>{ticket.title}</h2>
          <TicketStatus status={status} />
        </div>
      </header>
      <dl className="request-meta">
        <div><dt>问题分类</dt><dd>{CATEGORY_MAP[category] || category || '待分类'}</dd></div>
        <div><dt>优先级</dt><dd>{priorityChip(ticket.priority)}</dd></div>
        <div className="meta-time"><dt>提交时间</dt><dd className="num">{formatTime(ticket.created_at)}</dd></div>
        {human_reviewed != null && <div><dt>人工复核</dt><dd>{human_reviewed ? '已复核' : '未经复核'}</dd></div>}
      </dl>
      <section>
        <div className="progress-head">
          <h3>处理进展</h3>
          {updated_at && <span className="num">更新于 {formatTime(updated_at)}</span>}
        </div>
        <ol className="request-progress">
          <ProgressItem icon={<FileTextOutlined />} title="问题描述">
            {ticket.description}
          </ProgressItem>
          {ticket.interrupt_reason && <ProgressItem icon={<CustomerServiceOutlined />} title="转人工处理">
            {ticket.interrupt_reason}
          </ProgressItem>}
          {team !== '待分派' &&
            <ProgressItem icon={<CustomerServiceOutlined />} title={`已分派给${team}`} date={routing.classified_at} />}
          {ticket.expedited_at && <ProgressItem icon={<ClockCircleOutlined />} title="已催办" date={ticket.expedited_at} />}
          {agent_reply ? (
            <ProgressItem icon={<MessageOutlined />} title="客服回复">{agent_reply}</ProgressItem>
          ) : (
            <ProgressItem icon={<ClockCircleOutlined />} title={status === 'resolved' ? '暂无客服回复' : '等待客服回复'} />
          )}
          {status === 'resolved' && <ProgressItem icon={<CheckOutlined />} title="已解决" date={resolved_at} />}
        </ol>
      </section>
    </article>
  )
}

function TicketsPage() {
  const screens = Grid.useBreakpoint()
  const apiFetch = usePlayerApi()
  const [tickets, setTickets] = useState([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [statusFilter, setStatusFilter] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)

  const [drawerOpen, setDrawerOpen] = useState(false)
  const [detailLoading, setDetailLoading] = useState(false)
  const [currentTicket, setCurrentTicket] = useState(null)

  const listRequest = useRef(null)
  const detailRequest = useRef(null)
  const drawerTrigger = useRef(null)
  const fetchTickets = useCallback(async () => {
    listRequest.current?.abort()
    const controller = new AbortController()
    listRequest.current = controller
    setLoading(true)
    setLoadError(false)
    try {
      const params = new URLSearchParams({
        page: String(page),
        page_size: String(pageSize),
      })
      if (statusFilter) params.set('status', statusFilter)

      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20000)])
      const res = await apiFetch(`/ticket/list?${params}`, { signal })
      if (controller.signal.aborted) return
      if (!res.ok) {
        if (res.status !== 401) {
          const detail = await readError(res, '工单暂时加载失败，请稍后重试')
          if (controller.signal.aborted) return
          setLoadError(true)
          message.error(detail.message)
        }
        return
      }
      const data = await res.json()
      if (controller.signal.aborted) return
      const lastPage = Math.max(1, Math.ceil((data.total || 0) / pageSize))
      if (page > lastPage) {
        setPage(lastPage)
        return
      }
      const rows = data.tickets || []
      setTickets(rows)
      setCurrentTicket(previous => rows.find(row => row.ticket_id === previous?.ticket_id) || null)
      setTotal(data.total || 0)
    } catch {
      if (controller.signal.aborted) return
      setLoadError(true)
      message.error('工单暂时无法加载，请稍后重试')
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [page, pageSize, statusFilter, apiFetch])

  useEffect(() => {
    fetchTickets()
    return () => {
      listRequest.current?.abort()
      detailRequest.current?.abort()
    }
  }, [fetchTickets])

  const openDetail = async (ticket, trigger) => {
    drawerTrigger.current = trigger
    detailRequest.current?.abort()
    const controller = new AbortController()
    detailRequest.current = controller
    setDrawerOpen(!screens.md)
    setDetailLoading(true)
    setCurrentTicket(ticket)
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20000)])
      const res = await apiFetch(`/ticket/${ticket.ticket_id}`, { signal })
      if (controller.signal.aborted) return
      if (!res.ok) {
        if (res.status === 401) return
        if (res.status === 403 || res.status === 404) {
          closeDrawer()
          message.warning('这张工单已不可用，正在刷新列表')
          fetchTickets()
          return
        }
        message.error('工单详情暂时无法更新，已保留上次的记录')
        return
      }
      const data = await res.json()
      if (!controller.signal.aborted) setCurrentTicket(data)
    } catch {
      if (controller.signal.aborted) return
      message.error('网络异常，已保留上次的记录')
    } finally {
      if (!controller.signal.aborted) setDetailLoading(false)
    }
  }

  const closeDrawer = () => {
    detailRequest.current?.abort()
    setDrawerOpen(false)
    setCurrentTicket(null)
    setDetailLoading(false)
  }

  // The list contains full tickets. Show the first one without an extra request.
  const selected = currentTicket || tickets[0]
  const changeFilter = value => {
    closeDrawer()
    setStatusFilter(value)
    setPage(1)
  }

  return (
    <div className="tickets-page material-sheet">
      <section className="ticket-inbox" aria-label="工单列表">
        <header className="inbox-head">
          <h1>我的工单{!loadError && <span className="num">{total}</span>}</h1>
          <StatusFilter value={statusFilter} onChange={changeFilter} />
        </header>
        <div className="tickets-panel" aria-busy={loading} data-empty={loadError || tickets.length === 0}>
          {loading && tickets.length === 0 ? (
            <Spin key="initial" aria-label="正在加载工单" />
          ) : loadError ? (
            <div className="tickets-empty" role="alert">
              <ExclamationCircleOutlined aria-hidden="true" />
              <h2>工单没有加载出来</h2>
              <Glass className="btn" onClick={fetchTickets}>重新加载</Glass>
            </div>
          ) : tickets.length === 0 ? (
            <div className="tickets-empty" role="status">
              {!screens.md && <FileTextOutlined aria-hidden="true" />}
              <h2>{statusFilter ? `暂无${STATUS_MAP[statusFilter].text}的工单` : '这个账号还没有工单'}</h2>
              {statusFilter
                ? <Glass className="btn" onClick={() => changeFilter('')}>清除筛选</Glass>
                : <Glass as={Link} tone="accent" to="/chat" className="btn btn-primary">去对话</Glass>}
            </div>
          ) : (
            <Spin spinning={loading}>
              <div className="ticket-options" key={`${page}-${statusFilter}`}>
                {tickets.map(ticket => (
                  <TicketRow key={ticket.ticket_id} ticket={ticket} onSelect={openDetail}
                    selected={screens.md && selected?.ticket_id === ticket.ticket_id} />
                ))}
              </div>
            </Spin>
          )}
        </div>
        <footer className="inbox-foot">
          <Glass className="btn btn-quiet btn-sm" disabled={loading || detailLoading}
            onClick={fetchTickets}>
            <ReloadOutlined spin={loading} aria-hidden="true" />刷新
          </Glass>
          {total > pageSize && !loadError && <Pagination simple size="small" current={page}
            pageSize={pageSize} total={total} showSizeChanger={!!screens.lg}
            onChange={(p, ps) => { closeDrawer(); setPage(p); setPageSize(ps) }} />}
        </footer>
      </section>
      {screens.md ? (
        selected && !loadError
          ? <div className="ticket-reader" key={selected.ticket_id} aria-live="polite" aria-busy={detailLoading}>
              <TicketDetail ticket={selected} />
            </div>
          : <div className="reader-empty" aria-hidden="true">
              <svg width="148" height="136" viewBox="0 0 148 136" fill="none" stroke="currentColor" strokeWidth="1.5">
                <rect x="28" y="17" width="84" height="103" rx="10" transform="rotate(-10 70 69)" fill="#f6f8fb" />
                <rect x="38" y="14" width="84" height="105" rx="10" fill="white" />
                <path d="M39 54h82M59 77v16" />
                <path d="M55 34h21" stroke="#b9c4d5" strokeWidth="5" strokeLinecap="round" />
                <path d="M55 44h45M72 73h32M72 96h21" strokeWidth="4" strokeLinecap="round" />
                <circle cx="59" cy="73" r="4" fill="#edf1fd" stroke="#9aafe4" />
                <circle cx="59" cy="96" r="4" fill="white" />
              </svg>
            </div>
      ) : (
        <SupportDrawer returnFocus={drawerTrigger} title="工单详情" open={drawerOpen} onClose={closeDrawer} size="min(100vw, 480px)"
          className="request-drawer">
          <Spin spinning={detailLoading}>
            {currentTicket && <TicketDetail ticket={currentTicket} />}
          </Spin>
        </SupportDrawer>
      )}
    </div>
  )
}

export default TicketsPage
