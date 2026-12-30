import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Input, Modal, Skeleton, Table, message } from 'antd'
import SupportDrawer from '../components/SupportDrawer'
import Glass from '../components/Glass'
import GlassSelect from '../components/GlassSelect'
import { demoFetch } from '../access'
import { readError } from '../api'
import { API_BASE } from '../config'
import { AUTH_HEADERS, REVIEWER_ID } from '../adminAuth'
import { formatTime } from '../ticketMeta'
import './AdminPage.css'

const STATUS = {
  open: { label: '待处理', tone: 'chip-warn' },
  labeled: { label: '待修复', tone: 'chip-accent' },
  resolved: { label: '已解决', tone: 'chip-ok' },
  ignored: { label: '不处理', tone: '' },
}
const SOURCE = { feedback: '玩家反馈', no_evidence: '没查到资料', handoff: '转人工' }
const CAUSE = { missing_doc: '缺资料', wrong_answer: '答错了', should_handoff: '该转人工', other: '其他' }
const SPEAKER = { user: '玩家', agent: '客服助手', human: '人工客服' }
const ROW = { user: 'user', agent: 'agent ai', human: 'agent human' }
const options = (map) => Object.entries(map).map(([value, item]) => ({ value, label: item.label || item }))
const PAGE_SIZE = 10
const countChars = value => Array.from(value).length
const fieldCount = { max: 2000, strategy: countChars }

async function request(path, options = {}) {
  const res = await demoFetch(`${API_BASE}/improvements${path}`, {
    ...options, headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
  })
  if (!res.ok) {
    const error = await readError(res, '操作失败，请稍后再试')
    throw Object.assign(new Error(error.message), { status: res.status })
  }
  return res.json()
}
const report = (error) => message.error(error instanceof TypeError ? '网络异常，请稍后再试' : error.message)

export default function AdminImprovements() {
  const navigate = useNavigate()
  const [data, setData] = useState(null)
  const [failed, setFailed] = useState(false)
  const [filter, setFilter] = useState('')
  const [page, setPage] = useState(1)
  const [current, setCurrent] = useState(null)
  const [draft, setDraft] = useState({ question: '', cause: null, answer: '' })
  const [busy, setBusy] = useState('')
  const [conflict, setConflict] = useState(false)
  const [discard, setDiscard] = useState('')
  const trigger = useRef(null)
  const sequence = useRef(0)

  const load = useCallback(async () => {
    const id = ++sequence.current
    setFailed(false)
    try {
      const params = new URLSearchParams({ page: String(page), page_size: String(PAGE_SIZE) })
      if (filter) params.set('status', filter)
      const next = await request(`?${params}`)
      if (id !== sequence.current) return
      const last = Math.max(1, Math.ceil(next.total / PAGE_SIZE))
      if (page > last) setPage(last)
      else setData(next)
    } catch {
      if (id === sequence.current) { setData(null); setFailed(true) }
    }
  }, [page, filter])

  useEffect(() => {
    setData(null)
    load()
    const counter = sequence
    return () => { counter.current++ }
  }, [load])

  const show = (item) => {
    setConflict(false)
    setCurrent(item)
    setData(prev => prev && { ...prev, items: prev.items.map(row => row.id === item.id ? item : row) })
    setDraft({ question: item.question, cause: item.cause, answer: item.correct_answer || '' })
  }
  const dirty = current && (draft.question.trim() !== current.question || draft.cause !== current.cause
    || draft.answer.trim() !== (current.correct_answer || ''))
  const questionError = !draft.question.trim() ? '问题不能为空'
    : countChars(draft.question) > fieldCount.max ? '问题不能超过 2000 字' : ''
  const answerError = countChars(draft.answer) > fieldCount.max ? '正确答案不能超过 2000 字' : ''
  const invalid = !!(questionError || answerError)
  const ready = !invalid && draft.cause && draft.answer.trim()
  const blocked = !!busy || conflict

  const handleError = (error) => {
    if (error.status === 409) { setConflict(true); load() }
    else report(error)
  }

  const leave = async (action, confirmed = false) => {
    if (busy) return
    if (dirty && !confirmed) { setDiscard(action); return }
    setDiscard('')
    if (action === 'close') { setCurrent(null); return }
    setBusy('reload')
    try { show(await request(`/${current.id}`)) }
    catch (error) { report(error) } finally { setBusy('') }
  }

  const save = async (status, done) => {
    setBusy(status)
    try {
      await request(`/${current.id}`, { method: 'PATCH', body: JSON.stringify({
        status, question: draft.question.trim(), cause: draft.cause, correct_answer: draft.answer.trim(),
        reviewer_id: REVIEWER_ID, expected_revision: current.revision,
      }) }).then(show)
      message.success(done)
      load()
    } catch (error) { handleError(error) } finally { setBusy('') }
  }
  const retest = async () => {
    setBusy('retest')
    try {
      show(await request(`/${current.id}/retest`, {
        method: 'POST', body: JSON.stringify({ expected_revision: current.revision }),
      }))
      load()
    } catch (error) { handleError(error) } finally { setBusy('') }
  }

  const columns = [
    {
      title: '问题', dataIndex: 'question', key: 'question',
      render: (text, item) => <button type="button" className="ticket-link" onClick={(e) => { trigger.current = e.currentTarget; show(item) }}>
        <span className="ticket-title" title={text}>{text}</span><span className="ticket-id num">UID {item.player_uid}</span>
      </button>,
    },
    { title: '来源', dataIndex: 'source', key: 'source', width: 120, render: (v) => <span className="cell-muted">{SOURCE[v]}</span> },
    { title: '原因', dataIndex: 'cause', key: 'cause', width: 104, render: (v) => <span className="cell-muted">{CAUSE[v] || '—'}</span> },
    { title: '状态', dataIndex: 'status', key: 'status', width: 96, render: (v) => <span className={`chip ${STATUS[v].tone}`}>{STATUS[v].label}</span> },
    { title: '时间', dataIndex: 'created_at', key: 'created_at', width: 150, render: (v) => <span className="num cell-muted">{formatTime(v)}</span> },
  ]

  return (
    <>
      <header className="admin-topbar">
        <div><h1>待改进问题</h1></div>
        <div className="admin-topbar-actions">
          <Glass className="btn btn-sm" onClick={() => navigate('/accounts')}>测试账号</Glass>
        </div>
      </header>

      <div className="admin-content">
        <dl className="stat-strip improvement-stats" aria-label="待改进问题统计">
          {Object.entries(STATUS).map(([key, { label }]) => <div key={key}>
            <dt>{label}</dt><dd className="stat-value num">{data ? data.counts[key] : '—'}</dd>
          </div>)}
        </dl>

        <section className="table-card improvement-table" aria-label="问题列表">
          <div className="table-card-header">
            <span className="cell-muted">{data ? `共 ${data.total} 条` : failed ? '加载失败' : '正在加载…'}</span>
            <div className="admin-ticket-filters">
              <GlassSelect className="tickets-filter" active={!!filter} aria-label="按状态筛选" value={filter}
                options={[{ value: '', label: '全部状态' }, ...options(STATUS)]} popupMatchSelectWidth={160} placement="bottomRight"
                onChange={(value) => { setFilter(value); setPage(1) }} />
            </div>
          </div>
          {failed ? (
            <div role="alert" className="tickets-empty">
              <h2>问题没有加载出来</h2>
              <Glass className="btn" onClick={load}>重新加载</Glass>
            </div>
          ) : !data ? (
            <div role="status" className="table-skeleton"><Skeleton active paragraph={{ rows: 5 }} title={false} /></div>
          ) : !data.items.length ? (
            <div className="tickets-empty"><h2>{filter ? '没有符合条件的问题' : '暂无待改进问题'}</h2></div>
          ) : (
            <Table rowKey="id" columns={columns} dataSource={data.items} tableLayout="fixed"
              pagination={data.total > PAGE_SIZE ? { current: page, pageSize: PAGE_SIZE, total: data.total, showSizeChanger: false, onChange: setPage } : false} />
          )}
        </section>
      </div>

      <SupportDrawer returnFocus={trigger} className="improvement-drawer" size={600}
        title={current && <h2>{SOURCE[current.source]} <span className={`chip ${STATUS[current.status].tone}`}>{STATUS[current.status].label}</span></h2>}
        open={!!current} onClose={() => leave('close')}
        extra={current && current.status !== 'ignored' && current.status !== 'resolved'
          && <Glass className="btn btn-sm" disabled={blocked || invalid} onClick={() => save('ignored', '已标为不处理')}>不处理</Glass>}>
        {current && <>
          <section>
            <h3 className="chat-section-label">当时的对话</h3>
            {current.dialogue.length ? <div className="chat-history">
              {current.dialogue.map((line, index) => <div key={index} className={`chat-bubble-row ${ROW[line.role]}`}>
                <span className="bubble-sender">{SPEAKER[line.role]}</span>
                <div className="chat-bubble">{line.content}</div>
              </div>)}
            </div> : <p className="cell-muted">{current.ai_answer || '暂无对话记录'}</p>}
          </section>

          <section className="detail-section ticket-editor">
            <h3>标注</h3>
            <label className="field-label" htmlFor="improve-question">问题</label>
            <Input.TextArea id="improve-question" autoSize={{ minRows: 1, maxRows: 4 }} count={fieldCount}
              aria-invalid={!!questionError} aria-describedby={questionError ? 'improve-question-error' : undefined}
              readOnly={blocked} value={draft.question} onChange={(e) => setDraft({ ...draft, question: e.target.value })} />
            {questionError && <p id="improve-question-error" role="alert" className="queue-error">{questionError}</p>}
            <label className="field-label" htmlFor="improve-cause">原因</label>
            <GlassSelect id="improve-cause" aria-label="原因" value={draft.cause || undefined} placeholder="选择原因"
              disabled={blocked} options={options(CAUSE)} onChange={(cause) => setDraft({ ...draft, cause })} />
            <label className="field-label" htmlFor="improve-answer">正确答案</label>
            <Input.TextArea id="improve-answer" autoSize={{ minRows: 3, maxRows: 8 }} count={fieldCount}
              aria-invalid={!!answerError} aria-describedby={answerError ? 'improve-answer-error' : undefined}
              readOnly={blocked} value={draft.answer} onChange={(e) => setDraft({ ...draft, answer: e.target.value })} />
            {answerError && <p id="improve-answer-error" role="alert" className="queue-error">{answerError}</p>}
            {conflict ? <div role="alert" className="queue-error">
              <span>这条记录已更新，当前内容未提交。</span>
              <Glass className="btn" disabled={!!busy} onClick={() => leave('reload')}>查看最新版本</Glass>
            </div> : <Glass tone="accent" className="btn btn-primary" disabled={!!busy || !ready || (!dirty && ['labeled', 'resolved'].includes(current.status))}
              onClick={() => save('labeled', '标注已保存')}>{busy === 'labeled' ? '正在保存…' : '保存标注'}</Glass>}
          </section>

          {current.correct_answer && !dirty && !conflict && ['labeled', 'resolved'].includes(current.status) && <section className="detail-section">
            <h3>重测</h3>
            {current.retest_answer && <dl className="detail-list retest-result">
              <dt>现在的回答</dt><dd>{current.retest_answer}</dd>
              <dt>正确答案</dt><dd>{current.correct_answer}</dd>
              <dt>重测时间</dt><dd className="num">{formatTime(current.retest_at)}</dd>
            </dl>}
            <div className="offer-actions">
              <Glass className="btn" disabled={!!busy || dirty} onClick={retest}>{busy === 'retest' ? '正在提问…' : current.retest_answer ? '再测一次' : '重新提问'}</Glass>
              {current.retest_answer && current.status !== 'resolved' && <Glass tone="accent" className="btn btn-primary" disabled={!!busy || dirty}
                onClick={() => save('resolved', '已标为解决')}>标为已解决</Glass>}
            </div>
          </section>}
        </>}
      </SupportDrawer>
      <Modal open={!!discard} title="放弃尚未保存的标注？" onCancel={() => setDiscard('')}
        okText={discard === 'reload' ? '放弃并重新加载' : '放弃更改'} cancelText="取消"
        onOk={() => leave(discard, true)} okButtonProps={{ danger: true }} />
    </>
  )
}
