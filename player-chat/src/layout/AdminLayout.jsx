import Glass from '../components/Glass'
import GlassSelect from '../components/GlassSelect'
import LiquidSelector from '../components/LiquidSelector'
import { InboxOutlined, FileTextOutlined, FormOutlined, SafetyOutlined, StopOutlined, CreditCardOutlined, ToolOutlined, TrophyOutlined, CustomerServiceOutlined, QuestionCircleOutlined, ArrowLeftOutlined } from '@ant-design/icons'
import { displayText } from '../displayText'
import { Link, Outlet, useNavigate, useLocation } from 'react-router-dom'
import { REVIEWER_ID } from '../adminAuth'
import BrandMark from '../components/BrandMark'
import '../pages/AdminPage.css'
import { SUPPORT_TEAMS } from '../supportTeams'

const icons = {
  account_security: <SafetyOutlined />, ban_appeal: <StopOutlined />, payment: <CreditCardOutlined />,
  technical: <ToolOutlined />, gameplay: <TrophyOutlined />, general: <CustomerServiceOutlined />,
}

const queues = [
  { heading: '接待', to: '/admin', icon: <InboxOutlined />, label: '待接待会话' },
  { to: '/admin/tickets', icon: <FileTextOutlined />, label: '全部工单' },
  { to: '/admin/improvements', icon: <FormOutlined />, label: '待改进问题' },
  ...SUPPORT_TEAMS.map((team, i) => ({
    heading: i === 0 ? '工单队列' : null,
    to: '/admin/tickets?queue=' + team.id,
    title: displayText(team.description),
    icon: icons[team.id],
    label: team.name,
  })),
  { to: '/admin/tickets?queue=unassigned', icon: <QuestionCircleOutlined />, label: '待分派' },
]

function AdminLayout() {
  const navigate = useNavigate()
  const location = useLocation()
  const queue = new URLSearchParams(location.search).get('queue')
  const path = location.pathname.toLowerCase().replace(/\/+$/, '')
  const current = path === '/admin' ? path : path + (queue ? '?queue=' + queue : '')

  return (
    <div className="admin-layout">
      <aside className="admin-sidebar material-panel">
        <div className="admin-sidebar-brand">
          <BrandMark size={20} />
          <span>客服工作台</span>
        </div>
        <LiquidSelector vertical className="admin-sidebar-nav" label="客服工作台" items={queues} value={current} />
        <div className="admin-sidebar-footer">
          <span>当前客服 <span className="code">{REVIEWER_ID}</span></span>
          <Glass className="btn btn-sm admin-exit-btn" onClick={() => navigate('/chat')}><ArrowLeftOutlined />返回玩家端</Glass>
        </div>
      </aside>
      <main className="admin-main material-sheet">
        <nav className="admin-mobile-queues" aria-label="客服工作台导航">
          <label htmlFor="support-queue-navigation">客服工作台</label>
          <GlassSelect id="support-queue-navigation" value={current} onChange={to => navigate(to)}
            popupMatchSelectWidth={194} listHeight={308}
            options={queues.map(({ to, label }) => ({ value: to, label }))} />
          <Glass as={Link} className="btn mobile-back" to="/chat" aria-label="返回玩家端"><ArrowLeftOutlined /></Glass>
        </nav>
        <Outlet />
      </main>
    </div>
  )
}

export default AdminLayout
