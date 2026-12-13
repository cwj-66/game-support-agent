import { Drawer, Spin } from 'antd'
import { PlayerProfileDesc } from '../PlayerProfileDesc'
import { scenarioOf } from '../PlayerProfile'

export default function AccountProfileDrawer({ player, loading, onClose }) {
  return <Drawer title="账号资料" placement="right" width={380} open onClose={onClose}>
    <Spin spinning={loading}>
      <PlayerProfileDesc player={player} />
      {player && <section className="detail-section"><h3>测试场景</h3><p className="chat-profile-hint">{scenarioOf(player)}</p></section>}
    </Spin>
  </Drawer>
}
