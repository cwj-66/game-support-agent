import { Link, NavLink, Outlet, useNavigate, useLocation } from 'react-router-dom'
import { REVIEWER_ID } from '../adminAuth'
import BrandMark from '../components/BrandMark'
import '../pages/AdminPage.css'
import { SUPPORT_TEAMS } from '../supportTeams'

function AdminLayout() {
  const navigate = useNavigate()
  const location = useLocation()
  const queue = new URLSearchParams(location.search).get('queue')
  const itemClass = (active) => `admin-nav-item${active ? ' active' : ''}`

  return (
    <div className="admin-layout">
      <aside className="admin-sidebar material-panel">
        <div className="admin-sidebar-brand">
          <BrandMark size={20} />
          <span>客服工作台</span>
        </div>
        <nav className="admin-sidebar-nav" aria-label="客服工作台">
          <h2 className="admin-nav-group">接待</h2>
          <NavLink to="/admin" end className={({ isActive }) => itemClass(isActive && !queue)}>待接待会话</NavLink>
          <NavLink to="/admin/tickets" className={({ isActive }) => itemClass(isActive && !queue)}>全部工单</NavLink>
          <h2 className="admin-nav-group">工单队列</h2>
          {SUPPORT_TEAMS.map((team) => <Link key={team.id}
            className={itemClass(location.pathname === '/admin/tickets' && queue === team.id)}
            to={`/admin/tickets?queue=${team.id}`} title={team.description}>{team.name}</Link>)}
          <Link className={itemClass(queue === 'unassigned')} to="/admin/tickets?queue=unassigned">待分派</Link>
        </nav>
        <div className="admin-sidebar-footer">
          <span>当前客服 <span className="code">{REVIEWER_ID}</span></span>
          <button type="button" className="btn btn-sm admin-exit-btn" onClick={() => navigate('/accounts')}>返回玩家端</button>
        </div>
      </aside>
      <div className="admin-main material-sheet">
        <nav className="admin-mobile-queues" aria-label="客服工作台导航">
          <label htmlFor="support-queue-navigation">客服工作台</label>
          <select id="support-queue-navigation" value={location.pathname === '/admin' ? '/admin' : location.pathname + (queue ? `?queue=${queue}` : '')}
            onChange={(event) => navigate(event.target.value)}>
            <option value="/admin">待接待会话</option><option value="/admin/tickets">全部工单</option>
            {SUPPORT_TEAMS.map((team) => <option key={team.id} value={`/admin/tickets?queue=${team.id}`}>{team.name}</option>)}
            <option value="/admin/tickets?queue=unassigned">待分派</option>
          </select>
        </nav>
        <Outlet />
      </div>
    </div>
  )
}

export default AdminLayout
