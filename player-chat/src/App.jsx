import { BrowserRouter, Link, Navigate, Routes, Route, useNavigate } from 'react-router-dom'
import { lazy, Suspense, useEffect, useState } from 'react'
import { AuthProvider, RequireAuth, useAuth } from './auth'
import PlayerLayout from './layout/PlayerLayout'
import AccountsPage from './pages/AccountsPage'

import { loadDemoPlayers, loginDemoPlayer } from './demoPlayers'
import { warmConversation } from './conversationLoader'

const AdminLayout = lazy(() => import('./layout/AdminLayout'))
const TicketsPage = lazy(() => import('./pages/TicketsPage'))
const AdminPage = lazy(() => import('./pages/AdminPage'))
const AdminTickets = lazy(() => import('./pages/AdminTickets'))
const AdminImprovements = lazy(() => import('./pages/AdminImprovements'))
const UIProvider = lazy(() => import('./UIProvider'))

function ChatEntry() {
  const { player, login } = useAuth()
  const navigate = useNavigate()
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (player || failed) return
    const controller = new AbortController()
    const { signal } = controller
    warmConversation().catch(() => {})
    async function enter() {
      try {
        const players = await loadDemoPlayers()
        if (signal.aborted) return
        const account = players.find(p => p.status === 'normal')
        if (!account) return navigate('/accounts', { replace: true })
        const data = await loginDemoPlayer(account.uid, signal)
        if (!signal.aborted) login(data.token, data.player)
      } catch {
        if (!signal.aborted) setFailed(true)
      }
    }
    enter()
    return () => controller.abort()
  }, [player, login, navigate, failed])

  if (player) return null
  if (failed) return (
    <div className="route-loading entry-error">
      <p role="alert">暂时无法打开对话</p>
      <button type="button" className="btn btn-primary" onClick={() => setFailed(false)}>重新连接</button>
      <Link className="btn" to="/accounts">选择测试账号</Link>
    </div>
  )
  return <div role="status" className="route-loading">正在打开对话…</div>
}

function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Suspense fallback={<div role="status" className="route-loading">正在打开页面…</div>}><Routes>
          <Route path="/" element={<Navigate to="/chat" replace />} />
          <Route path="/demo/game-support" element={<Navigate to="/chat" replace />} />
          <Route path="/admin" element={<UIProvider><AdminLayout /></UIProvider>}>
            <Route index element={<AdminPage />} />
            <Route path="tickets" element={<AdminTickets />} />
            <Route path="improvements" element={<AdminImprovements />} />
          </Route>
          <Route path="*" element={
            <main className="access-screen">
              <div className="access-card material-sheet">
                <h1>找不到这个页面</h1>
                <p>链接可能有误，或页面已移至其他位置。</p>
                <Link to="/chat" replace className="btn btn-primary">返回客服对话</Link>
              </div>
            </main>
          } />
          <Route element={<PlayerLayout />}>
            <Route path="/chat" element={<ChatEntry />} />
            <Route path="/accounts" element={<AccountsPage />} />
            <Route
              path="/tickets"
              element={
                <RequireAuth>
                  <UIProvider><TicketsPage /></UIProvider>
                </RequireAuth>
              }
            />
          </Route>
        </Routes></Suspense>
      </BrowserRouter>
    </AuthProvider>
  )
}

export default App
