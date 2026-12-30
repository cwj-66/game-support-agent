import { useRef } from 'react'
import Input from 'antd/es/input'
import Glass from './Glass'
import SupportDrawer from './SupportDrawer'

export default function HumanRequestDrawer({ compact, draft, limit, pending, error, onChange, onSubmit, onClose, trigger }) {
  const field = useRef(null)
  const text = (draft || '').trim()
  const excess = Array.from(text).length - limit
  return (
    <SupportDrawer open={draft !== null} title="转接人工客服" className="handoff-drawer"
      placement={compact ? 'bottom' : 'right'} size={compact ? 'min(360px, 90dvh)' : 420}
      returnFocus={trigger} afterOpenChange={open => { if (open) field.current?.focus() }}
      closable={!pending} onClose={onClose}>
      <label htmlFor="handoff-question">问题描述</label>
      <Input.TextArea id="handoff-question" ref={field} rows={5}
        aria-invalid={excess > 0 || undefined}
        aria-describedby={excess > 0 || error ? 'handoff-error' : undefined}
        value={draft || ''} disabled={pending} onChange={e => onChange(e.target.value)} />
      {(excess > 0 || error) && <p className="composer-error" id="handoff-error" role="alert">
        {excess > 0 ? `问题描述最多 ${limit} 个字符，请删减 ${excess} 个字符。` : error}
      </p>}
      <div className="offer-actions">
        <Glass className="btn" disabled={pending} onClick={onClose}>取消</Glass>
        <Glass tone="accent" className="btn btn-primary" disabled={!text || excess > 0 || pending}
          onClick={() => onSubmit(text)}>{pending ? '正在转接…' : '确认转接'}</Glass>
      </div>
    </SupportDrawer>
  )
}
