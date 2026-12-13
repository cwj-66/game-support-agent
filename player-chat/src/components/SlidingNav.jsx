import { useLayoutEffect, useRef, useState } from 'react'
import { NavLink, useLocation } from 'react-router-dom'

/** Nav links with one white pill that slides to the current page instead of each link lighting up on its own. */
export default function SlidingNav({ items, label, className = '' }) {
  const { pathname } = useLocation()
  const listRef = useRef(null)
  const [thumb, setThumb] = useState(null)

  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return undefined
    const measure = () => {
      const active = list.querySelector('a.is-active')
      setThumb(active ? { x: active.offsetLeft, w: active.offsetWidth } : null)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(list)
    return () => observer.disconnect()
  }, [pathname])

  return (
    <nav ref={listRef} className={`sliding-nav ${className}`.trim()} aria-label={label}>
      {thumb && <span className="sliding-nav-thumb" aria-hidden="true" style={{ width: thumb.w, transform: `translateX(${thumb.x}px)` }} />}
      {items.map((item) => (
        <NavLink key={item.to} to={item.to} end={item.end} onClick={item.onClick}
          className={({ isActive }) => `sliding-nav-link${isActive ? ' is-active' : ''}`}>
          {item.label}
        </NavLink>
      ))}
    </nav>
  )
}
