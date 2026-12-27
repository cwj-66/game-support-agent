import { Spin } from 'antd'
import SupportDrawer from './SupportDrawer'
import { PlayerProfileDesc } from '../PlayerProfileDesc'
import { scenarioOf } from '../PlayerProfile'

export default function AccountProfileDrawer({ player, loading, ...props }) {
  return <SupportDrawer title="账号资料" placement="right" size={380} {...props}>
    <Spin spinning={loading}>
      <PlayerProfileDesc player={player} />
      {player && <section className="detail-section"><h3>测试场景</h3><p className="chat-profile-hint">{scenarioOf(player)}</p></section>}
    </Spin>
  </SupportDrawer>
}
