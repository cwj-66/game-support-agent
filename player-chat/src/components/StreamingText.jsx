import { useEffect, useRef, useState } from 'react'

const FADE_WINDOW = 28
const REDUCED = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Split text into plain and **bold** runs; an unclosed ** while streaming opens bold without printing the marks. */
function tokenize(text) {
  const runs = []
  let bold = false
  for (const [index, part] of text.split('**').entries()) {
    if (index > 0) bold = !bold
    if (part) runs.push({ text: part, bold })
  }
  return runs
}

/**
 * Reveals model output at a steady reading pace instead of in network-sized jumps.
 * Deltas arrive in bursts; the reveal is paced by backlog (faster when far behind, never slower than a calm
 * reading speed) and the newest characters fade in. Replies that were never live (restored history) render whole.
 */
export default function StreamingText({ text, live }) {
  const [wasLive, setWasLive] = useState(live)
  if (live && !wasLive) setWasLive(true)
  const animate = wasLive && !REDUCED
  const [shown, setShown] = useState(0)
  const shownRef = useRef(0)

  useEffect(() => {
    if (!animate) return undefined
    let raf = 0
    let last = performance.now()
    let carry = 0
    const step = (now) => {
      if (shownRef.current > text.length) shownRef.current = text.length
      const backlog = text.length - shownRef.current
      if (backlog <= 0) { setShown(shownRef.current); raf = 0; return }
      const dt = Math.min(250, now - last)
      last = now
      // characters per second: a calm reading pace at least, catching up when the network races ahead
      const cps = Math.min(700, Math.max(38, backlog * 4.5))
      carry += (cps * dt) / 1000
      const n = Math.floor(carry)
      if (n > 0) {
        carry -= n
        shownRef.current = Math.min(text.length, shownRef.current + n)
        setShown(shownRef.current)
      }
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [text, animate])

  const visibleLength = animate ? Math.min(shown, text.length) : text.length
  const revealing = animate && (live || visibleLength < text.length)
  const fadeFrom = revealing ? Math.max(0, visibleLength - FADE_WINDOW) : Infinity

  const nodes = []
  const runs = tokenize(text.slice(0, visibleLength))
  for (let runIndex = 0, start = 0; runIndex < runs.length; start += runs[runIndex].text.length, runIndex += 1) {
    const run = runs[runIndex]
    const end = start + run.text.length
    let content = run.text
    if (end > fadeFrom) {
      const cut = Math.max(0, fadeFrom - start)
      content = [run.text.slice(0, cut), ...[...run.text.slice(cut)].map((ch, i) => (
        <span className="ch" key={start + cut + i}>{ch}</span>
      ))]
    }
    nodes.push(run.bold ? <strong key={runIndex}>{content}</strong> : <span key={runIndex}>{content}</span>)
  }

  return <>{nodes}{revealing && <span className="caret" aria-hidden="true" />}</>
}
