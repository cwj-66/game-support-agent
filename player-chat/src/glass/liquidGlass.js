// 液态玻璃：折射、毛玻璃、边缘高光和跟随鼠标的弹性。与作品集 portfolio-assets/liquid-glass.js 同源，
// 这里改成可卸载的模块，供 React 组件挂载。
// 注意：玻璃元素和它的祖先都不能有 filter / opacity<1 / mix-blend-mode / mask，否则背后的画面取不到。
// 做法：位移贴图由圆角矩形 SDF 逐像素算出 → SVG feDisplacementMap 经 backdrop-filter 扭曲背后的画面，
// 红绿蓝三通道错开一点做色散。Chrome / Edge 能看到折射；Safari、Firefox 退回毛玻璃（原项目也是如此）。
//
// Adapted from liquid-glass-react — Copyright 2025 Max Rovensky, MIT License
// (displacement shader adapted from shuding/liquid-glass).
// Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
// associated documentation files (the "Software"), to deal in the Software without restriction,
// including without limitation the rights to use, copy, modify, merge, publish, distribute,
// sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions: The above copyright notice and this
// permission notice shall be included in all copies or substantial portions of the Software.
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED.

const SVG_NS = 'http://www.w3.org/2000/svg'
let uid = 0
let defs = null
const mapCache = new Map()

const smooth = (a, b, t) => { t = Math.max(0, Math.min(1, (t - a) / (b - a))); return t * t * (3 - 2 * t) }
function roundedRectSDF(x, y, w, h, r) {
  const qx = Math.abs(x) - w + r
  const qy = Math.abs(y) - h + r
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r
}

// 越靠近边缘，采样点越往中心收，形成透镜一样的边缘折射
function displacementMap(w, h) {
  const key = `${w}x${h}`
  if (mapCache.has(key)) return mapCache.get(key)
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const x = c.getContext('2d')
  const raw = new Float32Array(w * h * 2)
  let max = 0
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const ix = i / w - 0.5
    const iy = j / h - 0.5
    const d = roundedRectSDF(ix, iy, 0.3, 0.2, 0.6)
    const s = smooth(0, 1, smooth(0.8, 0, d - 0.15))
    const dx = (ix * s + 0.5) * w - i
    const dy = (iy * s + 0.5) * h - j
    const k = (j * w + i) * 2
    raw[k] = dx
    raw[k + 1] = dy
    max = Math.max(max, Math.abs(dx), Math.abs(dy))
  }
  max = Math.max(max, 1)
  const img = x.createImageData(w, h)
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const k = (j * w + i) * 2
    const p = (j * w + i) * 4
    const edge = Math.min(1, Math.min(i, j, w - i - 1, h - j - 1) / 2)
    const r = raw[k] * edge / max + 0.5
    const g = raw[k + 1] * edge / max + 0.5
    img.data[p] = r * 255
    img.data[p + 1] = g * 255
    img.data[p + 2] = g * 255
    img.data[p + 3] = 255
  }
  x.putImageData(img, 0, 0)
  const url = c.toDataURL()
  mapCache.set(key, url)
  return url
}

function svg(tag, attrs, parent) {
  const n = document.createElementNS(SVG_NS, tag)
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v)
  if (parent) parent.appendChild(n)
  return n
}

function makeFilter(id, map, scale, aberration) {
  if (!defs || !defs.isConnected) {
    const root = svg('svg', { width: 0, height: 0, 'aria-hidden': 'true', style: 'position:absolute;width:0;height:0;overflow:hidden' })
    defs = svg('defs', {}, root)
    document.body.appendChild(root)
  }
  const f = svg('filter', { id, x: 0, y: 0, width: '100%', height: '100%', 'color-interpolation-filters': 'sRGB' }, defs)
  svg('feImage', { x: 0, y: 0, width: '100%', height: '100%', result: 'MAP', href: map, preserveAspectRatio: 'none' }, f)
  svg('feColorMatrix', { in: 'MAP', type: 'matrix', values: '0.3 0.3 0.3 0 0  0.3 0.3 0.3 0 0  0.3 0.3 0.3 0 0  0 0 0 1 0', result: 'EDGE_INTENSITY' }, f)
  const ct = svg('feComponentTransfer', { in: 'EDGE_INTENSITY', result: 'EDGE_MASK' }, f)
  svg('feFuncA', { type: 'discrete', tableValues: `0 ${aberration * 0.05} 1` }, ct)
  svg('feOffset', { in: 'SourceGraphic', dx: 0, dy: 0, result: 'CENTER' }, f)
  const channels = [['R', 0, '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0'], ['G', 0.05, '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0'], ['B', 0.1, '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0']]
  for (const [c, off, m] of channels) {
    svg('feDisplacementMap', { in: 'SourceGraphic', in2: 'MAP', scale: scale * (1 - aberration * off), xChannelSelector: 'R', yChannelSelector: 'B', result: `${c}D` }, f)
    svg('feColorMatrix', { in: `${c}D`, type: 'matrix', values: m, result: `${c}C` }, f)
  }
  svg('feBlend', { in: 'GC', in2: 'BC', mode: 'screen', result: 'GB' }, f)
  svg('feBlend', { in: 'RC', in2: 'GB', mode: 'screen', result: 'RGB' }, f)
  svg('feGaussianBlur', { in: 'RGB', stdDeviation: Math.max(0.1, 0.5 - aberration * 0.1), result: 'SOFT' }, f)
  svg('feComposite', { in: 'SOFT', in2: 'EDGE_MASK', operator: 'in', result: 'EDGE_AB' }, f)
  const inv = svg('feComponentTransfer', { in: 'EDGE_MASK', result: 'INV' }, f)
  svg('feFuncA', { type: 'table', tableValues: '1 0' }, inv)
  svg('feComposite', { in: 'CENTER', in2: 'INV', operator: 'in', result: 'CENTER_CLEAN' }, f)
  svg('feComposite', { in: 'EDGE_AB', in2: 'CENTER_CLEAN', operator: 'over' }, f)
  return f
}

const canRefract = typeof navigator !== 'undefined'
  && !/firefox/i.test(navigator.userAgent)
  && /Chrome|Chromium|Edg\//.test(navigator.userAgent)
  && typeof CSS !== 'undefined' && CSS.supports('backdrop-filter', 'url(#lg) blur(1px)')

// One pointer listener drives every glass element on the page.
const live = new Set()
let pointer = { x: -1e5, y: -1e5 }
let frame = 0
const reduced = typeof matchMedia !== 'undefined' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: true }
const finePointer = typeof matchMedia !== 'undefined' ? matchMedia('(hover: hover) and (pointer: fine)') : { matches: false }
const tick = () => { frame = 0; live.forEach((item) => item.apply()) }
const schedule = () => { if (!frame) frame = requestAnimationFrame(tick) }
const onMove = (e) => { pointer = { x: e.clientX, y: e.clientY }; schedule() }
const onLeave = () => { pointer = { x: -1e5, y: -1e5 }; schedule() }
function listen(on) {
  const method = on ? 'addEventListener' : 'removeEventListener'
  window[method]('pointermove', onMove, { passive: true })
  document[method]('mouseleave', onLeave)
}

/**
 * Turns `node` (which must contain `.lg__warp`) into refracting glass.
 * Options: scale (refraction strength), aberration, blur (px), elasticity (pointer pull; 0 to disable).
 */
export function enhanceGlass(node, { scale = 48, aberration = 2, blur = 2, elasticity = 0.15 } = {}) {
  const warp = node.querySelector(':scope > .lg__warp')
  let filter = null
  let mapKey = ''
  const build = () => {
    if (!canRefract || !warp) return
    const w = Math.max(8, Math.round(node.offsetWidth))
    const h = Math.max(8, Math.round(node.offsetHeight))
    const key = `${w}x${h}`
    if (key === mapKey) return
    mapKey = key
    filter?.remove()
    const id = `lg-${++uid}`
    filter = makeFilter(id, displacementMap(w, h), scale, aberration)
    warp.style.backdropFilter = `url(#${id}) blur(${blur}px) saturate(170%)`
  }
  build()
  const resize = new ResizeObserver(build)
  resize.observe(node)

  let pressed = false
  const item = {
    apply() {
      if (reduced.matches || !finePointer.matches || !elasticity) { node.style.transform = pressed ? 'scale(.97)' : ''; return }
      const r = node.getBoundingClientRect()
      const dx = pointer.x - (r.left + r.width / 2)
      const dy = pointer.y - (r.top + r.height / 2)
      const edge = Math.hypot(Math.max(0, Math.abs(dx) - r.width / 2), Math.max(0, Math.abs(dy) - r.height / 2))
      const fade = edge > 200 ? 0 : 1 - edge / 200
      const dist = Math.hypot(dx, dy) || 1
      const nx = dx / dist
      const ny = dy / dist
      const k = Math.min(dist / 300, 1) * elasticity * fade
      const sx = Math.max(0.8, 1 + Math.abs(nx) * k * 0.3 - Math.abs(ny) * k * 0.15)
      const sy = Math.max(0.8, 1 + Math.abs(ny) * k * 0.3 - Math.abs(nx) * k * 0.15)
      const tx = dx * elasticity * 0.1 * fade
      const ty = dy * elasticity * 0.1 * fade
      node.style.transform = `translate(${tx.toFixed(2)}px, ${ty.toFixed(2)}px) ${pressed ? 'scale(.96)' : `scaleX(${sx.toFixed(4)}) scaleY(${sy.toFixed(4)})`}`
      const ox = Math.max(-50, Math.min(50, dx / r.width * 100))
      const oy = Math.max(-50, Math.min(50, dy / r.height * 100))
      node.style.setProperty('--lg-angle', `${(135 + ox * 1.2).toFixed(1)}deg`)
      node.style.setProperty('--lg-hi', (0.4 + Math.abs(ox) * 0.012 * fade).toFixed(3))
      node.style.setProperty('--lg-mid', `${Math.max(10, 33 + oy * 0.3).toFixed(1)}%`)
    },
  }
  const down = () => { pressed = true; schedule() }
  const up = () => { if (pressed) { pressed = false; schedule() } }
  node.addEventListener('pointerdown', down)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', up)
  if (!live.size) listen(true)
  live.add(item)

  return () => {
    live.delete(item)
    if (!live.size) listen(false)
    resize.disconnect()
    node.removeEventListener('pointerdown', down)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', up)
    filter?.remove()
  }
}
