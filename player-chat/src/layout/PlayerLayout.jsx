import { Link, Outlet, useNavigate, useLocation } from 'react-router-dom'
import { LogoutOutlined } from '@ant-design/icons'
import { useAuth } from '../auth'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import BrandMark from '../components/BrandMark'
import SlidingNav from '../components/SlidingNav'
import { useGlass } from '../glass/useGlass'
import './PlayerLayout.css'

const ChatPage = lazy(() => import('../pages/ChatPage'))
const UIProvider = lazy(() => import('../UIProvider'))

function PlayerLayout() {
  const { player, logout } = useAuth()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [notice, setNotice] = useState('')
  const noticeTimer = useRef(null)
  const barRef = useRef(null)
  useGlass(barRef, { scale: 26, aberration: 1.4, blur: 4, elasticity: 0 })
  useEffect(() => () => clearTimeout(noticeTimer.current), [])
  const notify = (text, duration = 1800) => {
    clearTimeout(noticeTimer.current)
    setNotice(text)
    noticeTimer.current = setTimeout(() => setNotice(''), duration)
  }

  const handleLogout = () => {
    notify('已退出当前账号', 1200)
    logout()
    navigate('/accounts', { replace: true })
  }

  const requireAccount = (event) => {
    if (player) return
    event.preventDefault()
    notify('请先选择一个测试账号')
  }

  const items = [
    { to: '/chat', label: '对话', end: true, onClick: requireAccount },
    { to: '/tickets', label: '我的工单', onClick: requireAccount },
    { to: '/accounts', label: '测试账号' },
  ]

  return (
    <div className={`player-layout${pathname === '/chat' ? ' is-chat' : ''}`}>
      {notice && <div className="player-notice" role="status">{notice}</div>}
      <header className="topbar">
        <div className="topbar-bar lg lg--clear" ref={barRef}>
          <span className="lg__warp" aria-hidden="true" />
          <Link to={player ? '/chat' : '/accounts'} className="brand" aria-label="游戏客服助手，回到对话">
            <BrandMark />
            <span className="brand-name">游戏客服助手</span>
          </Link>
          <SlidingNav items={items} label="玩家端" className="topnav" />
          <div className="topbar-end">
            {player ? (
              <div className="account-pill">
                <span className="account-pill-text"><b>{player.nickname}</b><span className="num">UID {player.uid}</span></span>
                <button type="button" className="account-pill-exit logout-button" onClick={handleLogout} aria-label="退出当前账号" title="退出当前账号">
                  <LogoutOutlined aria-hidden="true" />
                </button>
              </div>
            ) : (
              <span className="topbar-hint">还没有选择账号</span>
            )}
            <Link to="/admin" className="btn btn-sm">客服工作台</Link>
            <a href="/" className="topbar-back">返回作品集</a>
          </div>
          <span className="lg__rim" aria-hidden="true" />
        </div>
      </header>
      <main className="player-main">
        {player && <div className="chat-host" hidden={pathname !== '/chat'}><Suspense fallback={<div role="status" className="route-loading">正在打开对话…</div>}><UIProvider><ChatPage key={player.uid} /></UIProvider></Suspense></div>}
        <Outlet />
      </main>
    </div>
  )
}

export default PlayerLayout
