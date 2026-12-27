import Glass from '../components/Glass'
import LiquidSelector from '../components/LiquidSelector'
import { displayText } from '../displayText'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { loadDemoPlayers, loginDemoPlayer } from '../demoPlayers'
import { warmConversation } from '../conversationLoader'
import { useAuth } from '../auth'
import { DEMO_SCENARIOS } from '../demoScenarios'
import {
  STATUS_FILTERS,
  formatRecharge,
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
  const loginRequest = useRef(null)
  useEffect(() => () => loginRequest.current?.abort(), [])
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
    loginRequest.current = controller
    const timeout = setTimeout(() => controller.abort(), 8000)
    try {
      const data = await loginDemoPlayer(uid, controller.signal)
      if (controller.signal.aborted) return
      login(data.token, data.player)
      const to = location.state?.from?.pathname || '/chat'
      navigate(to, { replace: true })
    } catch (error) {
      setNotice(error.name === 'AbortError' ? '连接超时，请重新选择账号重试。' : '暂时无法连接演示，请稍后重试。')
    } finally {
      clearTimeout(timeout)
      loginRequest.current = null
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
          </div>
          <LiquidSelector className="account-filters" label="按账号状态筛选"
            items={STATUS_FILTERS} value={statusFilter} onChange={setStatusFilter} />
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
            {players.length ? <Glass className="btn" onClick={() => setStatusFilter('all')}>显示全部账号</Glass>
              : <Glass className="btn" onClick={() => window.location.reload()}>刷新页面</Glass>}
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
                  {(p.ban_reason || p.abnormal_detail) && <p className="persona-flag">{p.ban_reason ? `封禁原因：${displayText(p.ban_reason)}` : `充值异常：${displayText(p.abnormal_detail)}`}</p>}
                  <dl className="persona-stats">
                    <div><dt>等级</dt><dd className="num">Lv.{p.level ?? '—'}</dd></div>
                    <div><dt>VIP</dt><dd className="num">{p.vip_level ?? 0}</dd></div>
                    <div><dt>累计充值</dt><dd className="num">{formatRecharge(p.recharge_total)}</dd></div>
                  </dl>
                  <p className="persona-who"><span>{p.nickname}</span><span className="num">UID {p.uid}</span><span>{p.server_id || '—'} 区服</span></p>
                  <Glass tone={selected ? 'accent' : 'clear'} className={`btn persona-enter account-enter ${selected ? 'btn-primary' : ''}`} disabled={Boolean(loggingUid)}
                    aria-label={`${enterLabel(p, selected)}：${p.nickname}`} onClick={() => handleLogin(p.uid)}>
                    {enterLabel(p, selected)}
                  </Glass>
                </li>
              )
            })}
          </ul>
        )}
        <p className="accounts-foot">账号和资料均为模拟数据</p>
      </section>
    </div>
  )
}

export default AccountsPage
