import { useEffect, useState } from 'react'
import message from 'antd/es/message'
import { CopyOutlined } from '@ant-design/icons'
import { DEMO_SCENARIOS } from '../demoScenarios'
import knowledgeQuestions from '../knowledgeExamples.json'
import multiTurnExamples from '../multiTurnExamples.json'
import handoffExamples from '../handoffExamples.json'

export function ExamplePanel({ uid, onUse }) {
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
  const isBoundary = (q) => knowledgeQuestions.find((item) => item.question === q)?.expected_no_answer
  const item = (q, step) => <li key={q}>
    <button type="button" className="ask example-question" onClick={() => onUse(q)}>
      {step != null && <span className="ask-step">{step}</span>}
      <span>
        {q}
        {isBoundary(q) && <span className="ask-note">边界测试：知识库故意没有这题的资料，预期回答“无法确认”。</span>}
      </span>
    </button>
    <button type="button" className="ask-copy" onClick={() => copy(q)} aria-label={`复制：${q}`} title="复制"><CopyOutlined aria-hidden="true" /></button>
  </li>
  const group = (title, questions) => questions.length > 0 && <section>
    <h3>{title}</h3>
    <ul className="ask-list">{questions.map((q) => item(q))}</ul>
  </section>
  const threads = multiTurnExamples.filter((q) => q.allAccounts || q.uid === uid)
  return <aside className="side examples example-panel" aria-label="示例问题">
    <header className="side-head"><h2>可以这样问</h2></header>
    <p className="side-note">点一下问题会填进输入框，发送前可以修改。</p>
    <div className="scenario"><strong>{scenario.title}</strong><span>{scenario.description}</span></div>
    {group('这个账号的问题', [...scenario.questions, '我上次那个问题解决没有？'])}
    {group('知识库问答', knowledgeQuestions.filter((q) => q.player_uids.includes(String(uid || '10001'))).map((q) => q.question))}
    {group('工单与人工客服', handoffExamples.filter((q) => q.uid === String(uid)).map((q) => q.question))}
    {threads.length > 0 && <section>
      <h3>多轮追问</h3>
      <p className="side-note">按顺序发送，等上一轮回复完再问下一句。</p>
      {threads.map((example) => <div className="ask-thread" key={example.id}>
        <h4>{example.title}</h4>
        <ul className="ask-list">{example.questions.map((q, index) => item(q, index + 1))}</ul>
      </div>)}
    </section>}
    <p className="side-foot">每个测试账号的示例不同，换个账号可以看到别的场景。</p>
  </aside>
}

const PHASE_LABELS = { connecting: '提交中', queued: '排队中', running: '处理中' }
const GHOST_STEPS = ['分析请求', '执行工具', '组织回复']

/** 等待提示：排队位置只在服务端给出时展示；入场前不展示任何执行步骤 */
function waitingText(phase, queuePosition) {
  if (phase === 'queued') return queuePosition ? `排队中，当前第 ${queuePosition} 位。` : '排队中，等待空闲名额。'
  if (phase === 'running') return '已开始处理，等待第一个步骤…'
  return '正在连接助手…'
}

const seconds = (ms) => `${(ms / 1000).toFixed(1)} 秒`

/** Steps, tool calls and knowledge evidence of one turn. Shared by the inspector and the in-thread process row. */
export function TraceDetail({ trace, compact = false }) {
  const detail = trace?.execution_trace
  if (!detail) return null
  const sources = trace?.sources || []
  return <div className={`trace-detail${compact ? ' is-compact' : ''}`}>
    <h3>步骤</h3>
    <ol className="ledger">{detail.stages.map((step, i) => {
      const running = step.status === 'running'
      return <li key={`${step.name}-${i}`} className="ledger-row">
        <span className={`ledger-mark ${running ? 'is-running' : 'is-done'}`} aria-hidden="true" />
        <span className="ledger-label">{step.label}<span className="code">{step.name}</span></span>
        <span className={`ledger-value num ${running ? 'is-running' : ''}`}>{running ? '进行中' : step.duration_ms != null ? seconds(step.duration_ms) : ''}</span>
      </li>
    })}</ol>

    <h3>工具调用 <span className="count num">{detail.tools.length}</span></h3>
    {detail.tools.length ? <ul className="ledger">{detail.tools.map((tool, i) => {
      const state = tool.status === 'failed' ? 'is-failed' : tool.status === 'running' ? 'is-running' : 'is-done'
      return <li key={`${tool.name}-${i}`} className="ledger-row">
        <span className={`ledger-mark ${state}`} aria-hidden="true" />
        <span className="ledger-label">{tool.label}<span className="code">{tool.name}</span></span>
        <span className={`ledger-value ${state}`}>{tool.status === 'failed' ? '失败' : tool.status === 'running' ? '进行中' : '完成'}</span>
      </li>
    })}</ul> : <p className="side-note">这一轮没有调用外部工具。</p>}

    <h3>知识库片段 <span className="count num">{detail.source_count}</span></h3>
    {detail.source_count > 0 ? <div className="evidence trace-evidence">
      <p className="evidence-note">{trace.knowledge_evidence?.status === 'verified' ? '已核对原文，回答以此为依据。' : '下面只是检索到的候选片段，没有通过依据校验，回答没有采用。'}</p>
      {trace.knowledge_evidence?.quote && <details open={!compact}><summary>回答采用的原文</summary><blockquote>{trace.knowledge_evidence.quote}</blockquote></details>}
      {sources.map((source, index) => <details key={index}>
        <summary>片段 {index + 1}：{String(source.source || '知识库文档').split(/[\\/]/).pop()}{source.page != null ? `，第 ${source.page} 页` : ''}</summary>
        <div className="source-text">{source.text || '该片段未返回正文。'}</div>
      </details>)}
    </div> : <p className="side-note">这一轮没有检索知识库。</p>}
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
  return <aside className="side trace trace-panel material-panel" aria-label="处理过程">
    <header className="side-head"><h2>处理过程</h2><span className={`chip ${statusTone}`} role="status">{statusLabel}</span></header>
    <p className="side-note">每一轮回复经过哪些步骤、调用了哪些工具、引用了哪段原文，都记在这里。</p>

    {(sending || trace) && <div className="trace-clock"><strong className="num">{elapsed.toFixed(1)}</strong><span>秒，{sending && phase !== 'running' ? '已等待' : '本轮用时'}</span></div>}

    {error ? <p className="trace-error" role="alert">{error}</p> : trace?.execution_trace ? <TraceDetail trace={trace} /> : <>
      <p className="trace-empty-text">{sending ? waitingText(phase, queuePosition) : humanMode ? '当前由人工客服接待，助手不参与回复。' : '发送一个问题后，这里会依次列出处理步骤。'}</p>
      {!humanMode && <ol className="ledger trace-ghost" aria-hidden="true">{GHOST_STEPS.map((label) => <li key={label} className="ledger-row">
        <span className="ledger-mark" /><span className="ledger-label">{label}</span><span className="ledger-value">—</span>
      </li>)}</ol>}
    </>}
  </aside>
}
