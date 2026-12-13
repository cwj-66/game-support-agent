import { lazy, Suspense, useEffect, useState } from 'react'
import { API_BASE } from './config'
import { loadDemoPlayers } from './demoPlayers'
const AccessLogin = lazy(() => import('./AccessLogin'))

export default function AccessGate({ children }) {
  const [allowed, setAllowed] = useState(false)
  const [checking, setChecking] = useState(true)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [elapsed, setElapsed] = useState(0)
  const [connectionFailed, setConnectionFailed] = useState(false)
  useEffect(() => {
    if (!checking) return undefined
    const timer = setInterval(() => setElapsed(value => value + 1), 1000)
    return () => clearInterval(timer)
  }, [checking])
  useEffect(() => {
    let cancelled = false
    let portalManaged = false
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 8000)
    if (/^\/(chat|accounts)\/?$/.test(window.location.pathname)) loadDemoPlayers().catch(() => {})
    const aborted = new Promise((_, reject) => controller.signal.addEventListener('abort', () => reject(new DOMException('连接超时', 'AbortError')), { once: true }))
    const statusRequest = window.__gsaBoot?.status || fetch(`${API_BASE}/access/status`, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
    Promise.race([statusRequest, aborted])
      .then((r) => { if (!r.ok) throw new Error(); return r.json() })
      .then((data) => {
        portalManaged = data.portal_managed
        if (!cancelled && portalManaged && !data.authenticated) window.location.replace('/login?next=' + encodeURIComponent(window.location.pathname + window.location.search))
        if (!cancelled) setAllowed(data.authenticated)
      })
      .catch(() => { if (!cancelled) { setConnectionFailed(true); setError('暂时无法连接演示，请重试。') } })
      .finally(() => { clearTimeout(timeout); if (!cancelled) setChecking(false) })
    const expired = () => {
      if (portalManaged) { window.location.replace('/login?next=' + encodeURIComponent(window.location.pathname + window.location.search)); return }
      setAllowed(false); setError('访问已过期，请重新输入密码。')
    }
    window.addEventListener('demo-access-expired', expired)
    return () => { cancelled = true; clearTimeout(timeout); controller.abort(); window.removeEventListener('demo-access-expired', expired) }
  }, [])
  const login = async (event) => {
    event.preventDefault()
    if (busy || !password.trim()) return
    setBusy(true); setError('')
    try {
      const response = await fetch(`${API_BASE}/access/session`, {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: password.trim() }),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.detail || '验证失败，请重试。')
      setPassword(''); setAllowed(true)
    } catch (e) { setPassword(''); setError(e.message || '连接失败，请稍后重试。') }
    finally { setBusy(false) }
  }
  if (checking) return <div className="access-screen"><div className="access-card" role="status" aria-live="polite">
    <span className="bootstrap-spinner" aria-hidden="true" /><h1>正在连接演示</h1>
    <p>{elapsed < 3 ? '正在验证访问权限…' : elapsed < 8 ? '正在等待演示服务响应…' : '连接较慢，仍在等待服务响应，请稍候…'}</p>
    <small>已等待 {elapsed} 秒，验证完成后会自动进入。</small>
  </div></div>
  if (connectionFailed) return <div className="access-screen"><div className="access-card">
    <h1>连接暂未完成</h1><p role="alert">{error}</p>
    <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>重新连接</button>
  </div></div>
  if (allowed) return children
  return <Suspense fallback={<div className="route-loading" role="status">正在打开登录页面…</div>}><AccessLogin login={login} password={password} setPassword={setPassword} error={error} busy={busy} /></Suspense>
}
