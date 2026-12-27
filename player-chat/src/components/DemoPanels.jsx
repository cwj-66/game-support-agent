import LiquidSelector from './LiquidSelector'
import { displayText } from '../displayText'
import { useEffect, useState } from 'react'
import message from 'antd/es/message'
import { CopyOutlined, CheckOutlined, ThunderboltOutlined, CommentOutlined, ArrowRightOutlined, BookOutlined,
  CustomerServiceOutlined, PushpinOutlined, DownOutlined, ReadOutlined } from '@ant-design/icons'
import { DEMO_SCENARIOS } from '../demoScenarios'
import knowledgeQuestions from '../knowledgeExamples.json'
import multiTurnExamples from '../multiTurnExamples.json'
import handoffExamples from '../handoffExamples.json'

// Only the button label is shortened. The composer and clipboard use the full prompt.
const topicLabels = {
  '10001': ['查询账号状态', '查看等级和累计充值'],
  '10002': ['查询封禁原因', '了解申诉流程', '转人工处理申诉'],
  '10003': ['充值未到账，查一下进度', '需要哪些证明材料？', '跟进充值异常工单'],
  '10004': ['查询上次的工单进度', '查看活动奖励工单', '转人工补充工单信息'],
  '10005': ['查看我的账号信息', '游戏问题如何提交工单？'],
}
const followupLabels = {
  mc_01: ['充值记录有异常吗？', '上次的工单进展如何？'],
  mc_02: ['查工单 TK-20260501-1001', '客服具体怎么回复的？'],
  mc_03: ['怎样拿到黑珍珠海报？', '在哪个宝箱里？'],
  mc_04: ['我的账号被封了吗？', '帮我建一张申诉工单'],
  mc_05: ['创世结晶 24 小时未到账', '截图需要带什么号码？'],
}
const questionLabels = {
  rag_boundary_price: '海报在商城卖多少钱？',
  rag_01: '如何获得「黑珍珠」海报？',
  rag_02: '创世结晶 24 小时未到账',
  rag_03: '原手机号注销后怎么换绑？',
  rag_04: '原石被盗用后能找回吗？',
  rag_05: '对封禁有异议，怎样申诉？',
  rag_account_deletion: '注销后多久会删除账号？',
  hil_ban: '转人工核实解封进度',
  hil_new: '联系人工客服',
  hil_02: '投诉充值问题，转人工',
  hil_03: '提交奖励未到账的反馈',
  hil_04: '联系人工客服',
  hil_05: '投诉客服，转人工处理',
}

export function ExamplePanel({ uid, onUse, input, disabled }) {
  const [multi, setMulti] = useState(false)
  const [expanded, setExpanded] = useState({})
  const scenario = DEMO_SCENARIOS[uid] || DEMO_SCENARIOS['10001']
  const copy = async (text) => {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text)
      } else {
        const area = document.createElement('textarea')
        area.value = text
        area.style.cssText = 'position:fixed;opacity:0;top:0;left:0'
        document.body.appendChild(area)
        area.select()
        const copied = document.execCommand('copy')
        area.remove()
        if (!copied) throw new Error('copy unavailable')
      }
      message.success('已复制问题')
    } catch {
      onUse(text)
      message.info('问题已填入输入框，可直接发送或手动复制')
    }
  }
  const item = ({ question, id, label, expected_no_answer: boundary }, step) => {
    const selected = input === question
    return <li key={question} className={selected ? 'is-filled' : ''}>
      <button type="button" className="ask example-question" disabled={disabled}
        onClick={() => onUse(question)} title={question} aria-description={question}>
        {step != null && <span className="ask-step">{step}</span>}
        <span>
          {label || questionLabels[id] || question}
          {boundary && <span className="ask-note example-boundary-note">边界测试，知识库中没有价格信息</span>}
        </span>
        {selected ? <CheckOutlined className="ask-arrow" aria-label="已填入" /> :
          <ArrowRightOutlined className="ask-arrow" aria-label="填入输入框" />}
      </button>
      <button type="button" className="ask-copy" onClick={() => copy(question)} aria-label={`复制：${question}`} title="复制完整问题">
        <CopyOutlined aria-hidden="true" />
      </button>
    </li>
  }
  const group = (title, icon, questions, numbered = false) => questions.length > 0 && (
    <section className="example-group" key={title}>
      <h3>{icon}{title}</h3>
      <ul className="ask-list">
        {questions.slice(0, expanded[title] ? undefined : 3).map((q, i) => item(q, numbered ? i + 1 : null))}
      </ul>
      {questions.length > 3 && <button type="button" className="more" aria-expanded={!!expanded[title]}
        onClick={() => setExpanded(old => ({ ...old, [title]: !old[title] }))}>
        {expanded[title] ? '收起' : `更多问题（${questions.length - 3}）`} <DownOutlined aria-hidden="true" />
      </button>}
    </section>
  )
  const threads = multiTurnExamples.filter((q) => q.allAccounts || q.uid === uid)
  return <aside className="side examples example-panel" aria-label="示例问题">
    <LiquidSelector className="example-modes" label="提问方式" value={multi} onChange={setMulti}
      items={[
        { value: false, icon: <ThunderboltOutlined />, label: '快捷提问' },
        { value: true, icon: <CommentOutlined />, label: '多轮追问' },
      ]} />
    <div className="example-scroll" key={String(multi)}>
      <p className="example-hint">{multi ? '按顺序逐句提问' : '点选后可编辑再发送'}</p>
      {multi ? threads.map(thread => group(thread.title, null,
        thread.questions.map((question, i) => ({ question, label: followupLabels[thread.id]?.[i] })), true,
      )) : <>
        {group(scenario.title, <PushpinOutlined />,
          scenario.questions.map((question, i) => ({ question, label: topicLabels[uid]?.[i] })))}
        {group('常见问题', <BookOutlined />, knowledgeQuestions.filter(q => q.player_uids.includes(String(uid || '10001'))))}
        {group('工单与人工客服', <CustomerServiceOutlined />, [
          { question: '我上次那个问题解决没有？', label: '上次的问题解决了吗？' },
          ...handoffExamples.filter(q => q.uid === String(uid)),
        ])}
      </>}
    </div>
  </aside>
}

const PHASE_LABELS = { connecting: '提交中', queued: '排队中', running: '处理中' }
const GHOST_STEPS = ['分析请求', '执行工具', '组织回复']

/** 等待提示：排队位置只在服务端给出时展示；入场前不展示任何执行步骤 */
function waitingText(phase, queuePosition) {
  if (phase === 'queued') return queuePosition ? `排队中，当前第 ${queuePosition} 位。` : '排队中，等待空闲名额。'
  if (phase === 'running') return '已开始处理…'
  return '正在连接助手…'
}

const colors = { reasoning: 'reason', tool_exec: 'tool', generate: 'answer' }

function ToolRows({ tools }) {
  return <ul className="subtools">{tools.map((tool, i) =>
    <li key={tool.id || i}>
      <code title={displayText(tool.label)}>{tool.name}</code>
      {tool.status === 'failed' ? '失败' : tool.status === 'running' ? '进行中' : <CheckOutlined aria-label="完成" />}
    </li>)}</ul>
}

function sourceLabel(source) {
  const file = String(source.source || '知识库文档').split(/[\\/]/).pop()
  return file.replace(/\.\w{2,4}$/, '') + (source.page != null ? `，第 ${source.page} 页` : '')
}

function DurationStrip({ stages, durations, total }) {
  if (!total || !durations.some(Boolean)) return null
  return <div className="duration-strip" aria-hidden="true">
    {stages.map((step, i) => <i key={i}
      title={`${displayText(step.label)}：${durations[i]} ms`}
      style={{ width: durations[i] / total * 100 + '%', background: `var(--phase-${colors[step.name] || 'reason'})` }} />)}
  </div>
}

function TraceDetail({ trace, complete = false, clock }) {
  const detail = trace?.execution_trace
  if (!detail) return null
  // "finish" only closes the graph; it has no work of its own to show.
  const stages = (Array.isArray(detail.stages) ? detail.stages : []).filter(step => step.name !== 'finish')
  const tools = Array.isArray(detail.tools) ? detail.tools : []
  const durations = stages.map(step => Math.max(0, step.duration_ms ?? 0))
  const offsets = [0]
  for (const ms of durations) offsets.push(offsets.at(-1) + ms)
  const total = Math.max(trace.execution_time_ms || 0, offsets.at(-1))
  const toolIndex = stages.findLastIndex(step => step.name === 'tool_exec')
  const verified = trace.knowledge_evidence?.status === 'verified'
  const quote = verified && trace.knowledge_evidence?.quote
  const quotedSource = quote && trace.sources?.find(source => source.text?.replace(/\s/g, '').includes(quote.replace(/\s/g, '')))
  return <div className="trace-detail">
    {clock && <div className="trace-clock">{clock}<DurationStrip stages={stages} durations={durations} total={total} /></div>}
    <h3>执行步骤</h3>
    {total > 0 && <div className="axis num">
      {[0, 1, 2, 3, 4].map(tick => {
        const ms = Math.round(total * tick / 4)
        return <span key={tick}>{total >= 1000 ? Math.round(ms / 10) / 100 : ms / 1000}s</span>
      })}
    </div>}
    <ol className="ledger">{stages.map((step, i) => {
      const running = step.status === 'running'
      const start = offsets[i]
      return <li key={i}>
        <div className="phase">
          {running && <i className="pulse" />}
          {displayText(step.label)} <code>{step.name}</code>
          <span className="num">{running ? '进行中' : step.duration_ms != null ? step.duration_ms + ' ms' : '—'}</span>
        </div>
        <div className="rail">{total > 0 && durations[i] > 0 && <i className={complete ? 'grow' : ''} style={{
          marginLeft: start / total * 100 + '%', width: durations[i] / total * 100 + '%',
          background: `var(--phase-${colors[step.name] || 'reason'})`,
          animationDelay: Math.min(i * 60, 300) + 'ms',
        }} />}</div>
        {i === toolIndex && tools.length > 0 && <ToolRows tools={tools} />}
      </li>
    })}</ol>
    {toolIndex < 0 && tools.length > 0 && <ToolRows tools={tools} />}
    <h3><ReadOutlined aria-hidden="true" />知识库片段 <span className="count num">{detail.source_count}</span></h3>
    {detail.source_count > 0 ? <div className="evidence trace-evidence">
      {!verified && <p className="evidence-note">以下片段未被回答采用</p>}
      {quote && <details open className="is-quoted">
        <summary><span>回答采用的原文{quotedSource && <small>{sourceLabel(quotedSource)}</small>}</span><DownOutlined /></summary>
        <blockquote>{quote}</blockquote>
      </details>}
      {trace.sources?.filter(source => source !== quotedSource).map((source, index) => <details key={index} open={!quote && index === 0}>
        <summary><span>{sourceLabel(source)}<small>{source.text?.trim().slice(0, 40)}</small></span><DownOutlined /></summary>
        <div className="source-text">{source.text || '该片段未返回正文。'}</div>
      </details>)}
    </div> : <p className="side-note">{complete ? '本轮未检索' : '暂无'}</p>}
  </div>
}

export function TracePanel({ trace, sending, phase = 'idle', queuePosition = null, startedAt, error, humanMode }) {
  const [clock, setClock] = useState(0)
  useEffect(() => {
    if (!sending) return undefined
    const timer = setInterval(() => setClock(Date.now()), 100)
    return () => clearInterval(timer)
  }, [sending])
  const elapsed = sending ? Math.max(0, (clock - startedAt) / 1000) : (trace?.execution_time_ms || 0) / 1000
  const statusLabel = sending ? PHASE_LABELS[phase] || '处理中' : error ? '未完成' : trace ? '已完成' : '等待提问'
  const statusTone = sending ? 'chip-accent chip-live' : error ? 'chip-danger' : trace ? 'chip-ok' : ''
  const timer = (sending || trace?.execution_time_ms != null) && <>
    <span>{sending && phase !== 'running' ? '已等待' : '本轮用时'}</span>
    <strong className="num">{elapsed.toFixed(1)}</strong><span>秒</span>
  </>
  return <aside className="side trace trace-panel material-panel" aria-label="处理过程">
    <header className="side-head"><h2><svg width="19" height="19" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" fill="none" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
        <path d="M2 12h5l3-9 4 18 3-9h5" />
      </svg>运行轨迹</h2><span className={`chip ${statusTone}`} role="status">{statusLabel}</span></header>

    {(error || !trace?.execution_trace) && timer && <div className="trace-clock">{timer}</div>}

    {error ? <p className="trace-error" role="alert">{error}</p> : trace?.execution_trace ? <TraceDetail trace={trace} clock={timer} complete={!sending && !!startedAt} /> : <>
      <p className="trace-empty-text">{sending ? waitingText(phase, queuePosition) : humanMode ? '人工客服接待中' : '提问后显示处理步骤'}</p>
      {!humanMode && <ol className="ledger trace-ghost" aria-hidden="true">{GHOST_STEPS.map((label) => <li key={label} className="ledger-row">
        <span className="ledger-mark" /><span className="ledger-label">{label}</span><span className="ledger-value">—</span>
      </li>)}</ol>}
    </>}
  </aside>
}
