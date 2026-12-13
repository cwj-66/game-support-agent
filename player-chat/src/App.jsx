import { BrowserRouter, Routes, Route } from 'react-router-dom'
import { lazy, Suspense } from 'react'
import { AuthProvider, RequireAuth } from './auth'
import AccessGate from './AccessGate'
import PlayerLayout from './layout/PlayerLayout'
import AccountsPage from './pages/AccountsPage'

const PortfolioPage = lazy(() => import('./pages/PortfolioPage'))
const AdminLayout = lazy(() => import('./layout/AdminLayout'))
const TicketsPage = lazy(() => import('./pages/TicketsPage'))
const AdminPage = lazy(() => import('./pages/AdminPage'))
const AdminTickets = lazy(() => import('./pages/AdminTickets'))
const UIProvider = lazy(() => import('./UIProvider'))

function App() {
  return (
    <AccessGate><AuthProvider>
      <BrowserRouter>
        <Suspense fallback={<div role="status" className="route-loading">正在打开页面…</div>}><Routes>
          <Route path="/" element={<PortfolioPage />} />
          <Route path="/admin" element={<UIProvider><AdminLayout /></UIProvider>}>
            <Route index element={<AdminPage />} />
            <Route path="tickets" element={<AdminTickets />} />
          </Route>
          <Route element={<PlayerLayout />}>
            <Route path="/chat" element={<RequireAuth>{null}</RequireAuth>} />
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
    </AuthProvider></AccessGate>
  )
}

export default App
