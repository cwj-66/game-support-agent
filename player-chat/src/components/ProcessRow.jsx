import { useId, useState } from 'react'
import { CheckOutlined, DownOutlined } from '@ant-design/icons'
import { TraceDetail } from './DemoPanels'

function currentStep(detail) {
  const runningTool = [...(detail?.tools || [])].reverse().find((tool) => tool.status === 'running')
  if (runningTool) return `正在${runningTool.label}`
  const runningStage = [...(detail?.stages || [])].reverse().find((stage) => stage.status === 'running')
  if (runningStage) return `正在${runningStage.label}`
  return ''
}

function summaryOf(trace, receipt) {
  const tools = receipt?.tools ?? [...new Set((trace?.execution_trace?.tools || []).filter((t) => t.status !== 'failed').map((t) => t.label))]
  const ms = receipt?.ms ?? trace?.execution_time_ms
  const did = tools.length ? `调用了${tools.join('、')}` : '直接回答'
  return ms != null ? `${did}，用时 ${(ms / 1000).toFixed(1)} 秒` : did
}

/**
 * The assistant's work for one reply, shown above it in the thread.
 * While live: what it is doing right now, and each tool as it completes.
 * Afterwards: one line that opens into the full steps, tools and cited source.
 */
export default function ProcessRow({ live, trace, receipt, waiting }) {
  const [open, setOpen] = useState(false)
  const bodyId = useId()
  const detail = trace?.execution_trace

  if (live) {
    const done = (detail?.tools || []).filter((tool) => tool.status !== 'running')
    return (
      <div className="process is-live" role="status">
        <p className="process-now"><span className="process-spinner" aria-hidden="true" /><span className="shimmer">{currentStep(detail) || waiting || '正在处理'}…</span></p>
        {done.length > 0 && <ul className="process-tools">{done.map((tool) => (
          <li key={tool.id || tool.name} className={tool.status === 'failed' ? 'is-failed' : ''}>
            {tool.status === 'failed' ? '未完成' : <CheckOutlined aria-hidden="true" />}{tool.label}
          </li>
        ))}</ul>}
      </div>
    )
  }

  if (!trace && !receipt) return null
  const evidence = trace?.knowledge_evidence?.status ?? (receipt?.sources > 0 ? (receipt.verified ? 'verified' : 'insufficient') : null)
  const sourceCount = trace?.execution_trace?.source_count ?? receipt?.sources ?? 0
  return (
    <div className={`process${open ? ' is-open' : ''}`}>
      <div className="process-line">
        {detail ? (
          <button type="button" className="process-toggle" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((value) => !value)}>
            <span>{summaryOf(trace, receipt)}</span>
            <DownOutlined className="process-caret" aria-hidden="true" />
          </button>
        ) : <span className="process-toggle is-static">{summaryOf(trace, receipt)}</span>}
        {sourceCount > 0 && (evidence === 'verified'
          ? <span className="chip chip-ok">有原文依据</span>
          : <span className="chip chip-warn">知识库未找到依据</span>)}
      </div>
      {detail && <div className="process-body" id={bodyId} hidden={!open}>
        <TraceDetail trace={trace} compact />
      </div>}
    </div>
  )
}
