import Glass from '../components/Glass'
import { Link, Outlet, useNavigate, useMatch } from 'react-router-dom'
import { LogoutOutlined, CustomerServiceOutlined } from '@ant-design/icons'
import { useAuth } from '../auth'
import { lazy, startTransition, Suspense, useEffect, useRef, useState } from 'react'
import BrandMark from '../components/BrandMark'
import LiquidSelector from '../components/LiquidSelector'
import './PlayerLayout.css'

const ChatPage = lazy(() => import('../pages/ChatPage'))
const UIProvider = lazy(() => import('../UIProvider'))

const initials = Intl.Segmenter && new Intl.Segmenter('zh', { granularity: 'grapheme' })

function PlayerLayout() {
  const { player, logout } = useAuth()
  const navigate = useNavigate()
  // Match the router's handling of trailing slashes and case in direct links.
  const pathname = useMatch('/:page')?.params.page?.toLowerCase()
  const active = '/' + pathname
  const nickname = player?.nickname?.trim() || player?.uid || ''
  const [notice, setNotice] = useState('')
  const noticeTimer = useRef(null)
  useEffect(() => () => clearTimeout(noticeTimer.current), [])
  const notify = (text, duration = 1800) => {
    clearTimeout(noticeTimer.current)
    setNotice(text)
    noticeTimer.current = setTimeout(() => setNotice(''), duration)
  }

  const handleLogout = () => {
    notify('已退出当前账号', 1200)
    startTransition(() => {
      navigate('/accounts', { replace: true })
      logout()
    })
  }

  const requireAccount = (event) => {
    if (player) return
    event.preventDefault()
    notify('请先选择一个测试账号')
  }

  const items = [
    { to: '/chat', label: '对话', onClick: requireAccount },
    { to: '/tickets', label: '我的工单', onClick: requireAccount },
    { to: '/accounts', label: '测试账号' },
  ]

  return (
    <div className={`player-layout${active === '/chat' ? ' is-chat' : ''}`}>
      {notice && <div className="player-notice" role="status">{notice}</div>}
      <header className="topbar">
        <div className="topbar-bar">
          <Link to={player ? '/chat' : '/accounts'} className="brand" aria-label="游戏客服助手，回到对话">
            <BrandMark />
            <span className="brand-name">游戏客服助手</span>
          </Link>
          <LiquidSelector value={active} items={items} label="玩家端" className="topnav" />
          <div className="topbar-end">
            {player ? (
              <div className="account-pill">
                <span className="initial" aria-hidden="true">{initials?.segment(nickname).containing(0)?.segment || Array.from(nickname)[0]}</span>
                <span className="account-pill-text"><b title={nickname}>{nickname}</b><span className="num">UID {player.uid}</span></span>
                <Glass tone="quiet" className="account-pill-exit logout-button" onClick={handleLogout} aria-label="退出当前账号" title="退出当前账号">
                  <LogoutOutlined aria-hidden="true" />
                </Glass>
              </div>
            ) : (
              <span className="topbar-hint">还没有选择账号</span>
            )}
            <Glass as={Link} to="/admin" className="btn btn-sm"><CustomerServiceOutlined />客服工作台</Glass>
            {import.meta.env.VITE_PORTFOLIO_URL && <a href={import.meta.env.VITE_PORTFOLIO_URL} className="topbar-back">返回作品集</a>}
          </div>
        </div>
      </header>
      <main className="player-main">
        {player && <div className="chat-host" hidden={active !== '/chat'}><Suspense fallback={<div role="status" className="route-loading">正在打开对话…</div>}><UIProvider><ChatPage key={player.uid} /></UIProvider></Suspense></div>}
        <Outlet />
      </main>
    </div>
  )
}

export default PlayerLayout
