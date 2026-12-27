// 文献平台 LiquidSelector 的双边运动曲线。每个位置以选项为单位，
// 绘制时再映射到实际宽高，兼容不同字数、纵向分组和窗口缩放。
const smooth = value => {
  const t = Math.max(0, Math.min(1, value))
  return t * t * (3 - 2 * t)
}
const mix = (a, b, t) => a + (b - a) * t

export function attachSelector(root, vertical) {
  const lens = root.querySelector('.lsel-lens')
  const controls = [...root.querySelectorAll('.lsel-item')]
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  const axis = vertical ? 'clientY' : 'clientX'
  const max = controls.length - 1
  let cells, travel, drag, selected = -1
  let frame = 0, last = 0, press = 0, tail = 0, suppressClick = false

  function measure() {
    cells = controls.map(item => {
      const start = vertical ? item.offsetTop : item.offsetLeft
      const end = start + (vertical ? item.offsetHeight : item.offsetWidth)
      const cross = vertical ? item.offsetLeft : item.offsetTop
      const size = vertical ? item.offsetWidth : item.offsetHeight
      return { start, end, center: (start + end) / 2, cross, size }
    })
    paint(performance.now())
  }

  function at(index, key) {
    const i = Math.floor(index)
    return mix(cells[i][key], cells[Math.min(max, i + 1)][key], index - i)
  }

  function indexAt(position) {
    if (position <= cells[0].center) return 0
    const i = cells.findIndex(cell => position <= cell.center)
    if (i === -1) return max
    const left = cells[i - 1].center
    return i - 1 + (position - left) / (cells[i].center - left)
  }

  // Carry the interpolated edges into interrupted moves, including a drag reversal.
  function span(now) {
    if (drag?.moved) return { a: drag.center, b: drag.center }
    if (!travel || reduced.matches) return { a: selected, b: selected }
    const { a, b, time, duration } = travel
    const t = (now - time) / duration
    const lead = smooth(t / .69), trail = smooth((t - .22) / .78)
    const forward = selected >= (a + b) / 2
    return { a: mix(a, selected, forward ? trail : lead), b: mix(b, selected, forward ? lead : trail), moving: t < 1 }
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(paint)
  }

  function paint(now) {
    cancelAnimationFrame(frame)
    frame = 0
    if (selected < 0 || !cells[selected].size) return
    const dt = Math.max(0, Math.min(64, now - last))
    last = now
    const { a, b, moving } = span(now)
    const goal = drag ? 1 : 0
    press = reduced.matches ? goal : mix(press, goal, 1 - Math.exp(-dt / 56))
    if (Math.abs(press - goal) < .01) press = goal
    const velocity = drag?.moved && now - drag.time < 48 ? Math.max(-1, Math.min(1, drag.velocity * 2.4)) : 0
    const tau = Math.abs(velocity) > Math.abs(tail) ? 29 : 66
    tail = reduced.matches ? 0 : mix(tail, velocity, 1 - Math.exp(-dt / tau))
    if (Math.abs(tail) < .005) tail = 0
    const middle = (a + b) / 2
    const grow = reduced.matches ? 0 : 6 * press
    const stretch = Math.abs(tail) * 10
    const start = at(a, 'start') - grow - (tail < 0 ? stretch : 0)
    const length = at(b, 'end') - at(a, 'start') + 2 * grow + stretch
    const lift = grow * .8 - Math.min(5, (b - a) * 6) - Math.abs(tail) * 3
    const cross = at(middle, 'cross') - lift / 2
    const size = at(middle, 'size') + lift
    lens.style.width = `${vertical ? size : length}px`
    lens.style.height = `${vertical ? length : size}px`
    lens.style.transform = `translate3d(${vertical ? cross : start}px, ${vertical ? start : cross}px, 0)`
    lens.style.setProperty('--press', press.toFixed(3))
    root.toggleAttribute('data-held', press > .35)
    if (moving || press !== goal || tail !== 0) schedule()
  }

  function select(next, from) {
    const now = performance.now()
    const current = from ?? (selected >= 0 ? span(now) : null)
    selected = next
    lens.hidden = selected < 0
    const distance = current ? Math.abs(next - (current.a + current.b) / 2) : 0
    const duration = vertical ? Math.min(255, 178 + distance * 16) : Math.min(500, 350 + distance * 65)
    travel = current && !reduced.matches ? { a: current.a, b: current.b, time: now, duration } : null
    paint(now)
  }

  function down(event) {
    if (event.button !== 0 || !event.isPrimary || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    suppressClick = false
    if (!controls[selected]?.contains(event.target)) return
    const { a, b } = span(performance.now())
    const center = (a + b) / 2
    drag = { id: event.pointerId, start: event[axis], origin: at(center, 'center'), center, time: performance.now(), moved: false }
    controls[selected].setPointerCapture(event.pointerId)
    schedule()
  }

  function move(event) {
    if (!drag || event.pointerId !== drag.id) return
    const delta = event[axis] - drag.start
    if (!drag.moved && Math.abs(delta) < 5) return
    const now = performance.now()
    const center = indexAt(drag.origin + delta)
    drag.velocity = (center - drag.center) * 16 / Math.max(8, now - drag.time)
    Object.assign(drag, { center, time: now, moved: true })
    schedule()
  }

  function finish(event) {
    if (!drag || (event.type !== 'blur' && event.pointerId !== drag.id)) return
    const { moved, center } = drag
    drag = null
    schedule()
    if (!moved) return
    suppressClick = true
    // Use the target's normal click path so login guards and link behavior are preserved.
    // Spring back if navigation is cancelled or the selected item doesn't change.
    const target = Math.round(center)
    select(selected, { a: center, b: center })
    if (event.type === 'pointerup' && target !== selected) {
      controls[target].focus({ preventScroll: true })
      controls[target].click()
    }
  }

  const events = new AbortController()
  const { signal } = events
  root.addEventListener('pointerdown', down, { signal })
  root.addEventListener('pointermove', move, { signal })
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) root.addEventListener(type, finish, { signal })
  window.addEventListener('blur', finish, { signal })
  root.addEventListener('click', event => {
    if (!suppressClick || !event.detail) return
    suppressClick = false
    event.preventDefault()
    event.stopPropagation()
  }, { capture: true, signal })
  const resize = new ResizeObserver(measure)
  resize.observe(root)
  controls.forEach(item => resize.observe(item))
  measure()
  return {
    select,
    destroy() {
      cancelAnimationFrame(frame)
      resize.disconnect()
      events.abort()
    },
  }
}
