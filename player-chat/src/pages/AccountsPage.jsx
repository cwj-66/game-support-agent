import { demoFetch } from '../access'
import { useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { API_BASE } from '../config'
import { loadDemoPlayers } from '../demoPlayers'
import { warmConversation } from '../conversationLoader'
import { useAuth } from '../auth'
import { DEMO_SCENARIOS } from '../demoScenarios'
import Glass from '../components/Glass'
import {
  STATUS_FILTERS,
  scenarioOf,
  statusTag,
} from '../PlayerProfile'
import './AccountsPage.css'

function AccountsPage() {
  const { player: current, login } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [players, setPlayers] = useState([])
  const [loading, setLoading] = useState(true)
  const [loggingUid, setLoggingUid] = useState('')
  const [loginElapsed, setLoginElapsed] = useState(0)
  const [notice, setNotice] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  useEffect(() => {
    setLoginElapsed(0)
    if (!loggingUid) return undefined
    const timer = setInterval(() => setLoginElapsed(value => value + 1), 1000)
    return () => clearInterval(timer)
  }, [loggingUid])

  useEffect(() => {
    if (!location.state?.needAccount) return
    setNotice('请先选择一个测试账号')
    navigate('.', { replace: true, state: { from: location.state.from } })
  }, [location.state, navigate])

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      setLoading(true)
      try {
        const data = await loadDemoPlayers()
        if (!cancelled) setPlayers(Array.isArray(data) ? data : [])
      } catch (error) {
        setNotice(error.message || '账号加载失败，请稍后重试')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => {
      cancelled = true
    }
  }, [])

  const visible = useMemo(() => {
    if (statusFilter === 'all') return players
    return players.filter((p) => p.status === statusFilter)
  }, [players, statusFilter])

  const handleLogin = async (uid) => {
    if (loggingUid) return
    setNotice('')
    setLoggingUid(uid)
    warmConversation().catch(() => {})
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 8000)
    try {
      const res = await demoFetch(`${API_BASE}/demo/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uid }),
        signal: controller.signal,
      })
      if (!res.ok) {
        let detail = '登录失败，请稍后重试'
        try {
          const err = await res.json()
          detail = err.detail || detail
        } catch {
          if (res.status === 500) detail = '服务端未配置 GAME_JWT_SECRET'
        }
        setNotice(detail)
        return
      }
      const data = await res.json()
      login(data.token, data.player)
      const to = location.state?.from?.pathname || '/chat'
      navigate(to, { replace: true })
    } catch (error) {
      setNotice(error.name === 'AbortError' ? '连接超时，请重新选择账号重试。' : '暂时无法连接演示，请稍后重试。')
    } finally {
      clearTimeout(timeout)
      setLoggingUid('')
    }
  }

  const enterLabel = (p, selected) => {
    if (loggingUid === p.uid) return loginElapsed < 3 ? '正在进入…' : `正在连接，${loginElapsed} 秒`
    return selected ? '继续对话' : '进入对话'
  }

  return (
    <div className="accounts-page">
      <section className="accounts-sheet material-sheet" aria-busy={loading}>
        <header className="page-head">
          <div>
            <h1>选择一个测试账号</h1>
            <p>五个账号各对应一种常见的客服场景。进入后可以直接点示例问题，也可以自己提问。</p>
          </div>
          <div className="segmented account-filters" role="group" aria-label="按账号状态筛选">
            {STATUS_FILTERS.map(option => <button type="button" key={option.value} aria-pressed={statusFilter === option.value} onClick={() => setStatusFilter(option.value)}>{option.label}</button>)}
          </div>
        </header>
        {notice && <p role="status" className="account-notice">{notice}</p>}

        {loading ? (
          <ul className="persona-grid" aria-hidden="true">
            {[0, 1, 2, 3, 4].map((row) => <li key={row} className="persona is-skeleton">
              <span className="skeleton-bar" style={{ width: '40%' }} /><span className="skeleton-bar" style={{ width: '70%', height: 20 }} />
              <span className="skeleton-bar" style={{ width: '90%' }} /><span className="skeleton-bar" style={{ width: '60%' }} />
            </li>)}
          </ul>
        ) : visible.length === 0 ? (
          <div className="tickets-empty">
            <h2>{players.length ? '没有这个状态的账号' : '暂时没有拿到测试账号'}</h2>
            <p>{players.length ? '换一个筛选条件看看。' : '刷新页面再试一次。'}</p>
            {players.length ? <button type="button" className="btn" onClick={() => setStatusFilter('all')}>显示全部账号</button>
              : <button type="button" className="btn" onClick={() => window.location.reload()}>刷新页面</button>}
          </div>
        ) : (
          <ul className="persona-grid">
            {visible.map((p) => {
              const selected = current?.uid === p.uid
              const scenario = DEMO_SCENARIOS[p.uid]
              return (
                <li key={p.uid} className={`persona account-card${selected ? ' is-current' : ''}`}>
                  <div className="persona-top">{statusTag(p.status)}{selected && <span className="chip chip-accent">当前账号</span>}</div>
                  <h2>{scenario?.title || p.nickname}</h2>
                  <p className="persona-desc">{scenario?.description || scenarioOf(p)}</p>
                  {scenario?.questions?.[0] && <p className="persona-try">可以问：{scenario.questions[0]}</p>}
                  {(p.ban_reason || p.abnormal_detail) && <p className="persona-flag">{p.ban_reason ? `封禁原因：${p.ban_reason}` : `充值异常：${p.abnormal_detail}`}</p>}
                  <dl className="persona-stats">
                    <div><dt>等级</dt><dd className="num">Lv.{p.level ?? '—'}</dd></div>
                    <div><dt>VIP</dt><dd className="num">{p.vip_level ?? 0}</dd></div>
                    <div><dt>累计充值</dt><dd className="num">¥{Number(p.recharge_total || 0).toFixed(0)}</dd></div>
                  </dl>
                  <p className="persona-who"><span>{p.nickname}</span><span className="num">UID {p.uid}</span><span>{p.server_id || '—'} 区服</span></p>
                  <Glass tone={selected ? 'accent' : 'clear'} className="persona-enter account-enter" disabled={Boolean(loggingUid)}
                    aria-label={`${enterLabel(p, selected)}：${p.nickname}`} onClick={() => handleLogin(p.uid)} glass={{ scale: 34, elasticity: 0.12 }}>
                    {enterLabel(p, selected)}
                  </Glass>
                </li>
              )
            })}
          </ul>
        )}
        <p className="accounts-foot">账号和资料都是模拟数据。你在演示中创建的工单只有你自己能看到。</p>
      </section>
    </div>
  )
}

export default AccountsPage
