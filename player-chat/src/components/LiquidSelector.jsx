import { Fragment, useLayoutEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import { attachSelector } from '../glass/selectorMotion'
import '../styles/liquid-selector.css'

// Keep the links and buttons stationary. Only the lens moves.
export default function LiquidSelector({ items, label, value, onChange, vertical = false, className = '' }) {
  const root = useRef(null)
  const motion = useRef(null)
  const itemKeys = JSON.stringify(items.map(item => item.to ?? item.value))
  const index = items.findIndex(item => (item.to ?? item.value) === value)
  const Tag = items[0]?.to ? 'nav' : 'div'

  useLayoutEffect(() => {
    const engine = attachSelector(root.current, vertical)
    motion.current = engine
    return () => engine.destroy()
  }, [vertical, itemKeys])

  useLayoutEffect(() => { motion.current.select(index) }, [index, vertical, itemKeys])

  function onKeyDown(event) {
    const previous = vertical ? 'ArrowUp' : 'ArrowLeft'
    const next = vertical ? 'ArrowDown' : 'ArrowRight'
    if (![previous, next, 'Home', 'End'].includes(event.key)) return
    const buttons = [...root.current.querySelectorAll('.lsel-item')]
    const current = buttons.indexOf(event.target)
    if (current < 0) return
    event.preventDefault()
    const target = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
      : (current + (event.key === next ? 1 : -1) + buttons.length) % buttons.length
    buttons[target].focus()
    if (!items[target].to) onChange(items[target].value)
  }

  return <Tag ref={root} aria-label={label} role={Tag === 'div' ? 'group' : undefined}
    className={`lsel ${vertical ? 'lsel--rail' : 'lsel--track'} ${className}`} onKeyDown={onKeyDown}>
    <span className="lsel-lens" aria-hidden="true"><span className="lsel-lens-rim" /></span>
    {items.map((item, i) => {
      const selected = i === index
      const content = <>{item.icon && <span className="lsel-icon" aria-hidden="true">{item.icon}</span>}{item.label}</>
      return <Fragment key={item.to ?? item.value}>
        {item.heading && <h2 className="admin-nav-group">{item.heading}</h2>}
        {item.to
          ? <Link className={`lsel-item ${vertical ? 'admin-nav-item' : 'sliding-nav-link'}${selected ? ' active' : ''}`}
              draggable={false} to={item.to} title={item.title} onClick={item.onClick}
              aria-current={selected ? 'page' : undefined}>{content}</Link>
          : <button type="button" className="lsel-item" aria-pressed={selected}
              tabIndex={selected ? 0 : -1} onClick={() => onChange(item.value)}>{content}</button>}
      </Fragment>
    })}
  </Tag>
}
