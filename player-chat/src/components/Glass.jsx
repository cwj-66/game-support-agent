import { forwardRef, useImperativeHandle, useRef } from 'react'
import { useGlass } from '../glass/useGlass'

/**
 * Liquid glass control. Renders `as` (button by default) with the refraction layer behind its children.
 * tone: 'clear' (white glass) | 'accent' (blue-tinted glass for the primary action).
 */
const Glass = forwardRef(function Glass({ as: Tag = 'button', tone = 'clear', className = '', glass, children, ...props }, ref) {
  const node = useRef(null)
  useImperativeHandle(ref, () => node.current)
  useGlass(node, glass)
  const extra = Tag === 'button' && !props.type ? { type: 'button' } : {}
  const control = Tag === 'span' ? '' : 'lg-control '
  return (
    <Tag ref={node} className={`${control}lg lg--${tone} ${className}`.trim()} {...extra} {...props}>
      <span className="lg__warp" aria-hidden="true" />
      <span className="lg__label">{children}</span>
      <span className="lg__rim" aria-hidden="true" />
    </Tag>
  )
})

export default Glass
