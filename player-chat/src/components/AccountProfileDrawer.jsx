import { Spin } from 'antd'
import SupportDrawer from './SupportDrawer'
import { PlayerProfileDesc } from '../PlayerProfileDesc'

export default function AccountProfileDrawer({ player, loading, ...props }) {
  return <SupportDrawer title="账号资料" placement="right" size={380} {...props}>
    <Spin spinning={loading}>
      <PlayerProfileDesc player={player} />
    </Spin>
  </SupportDrawer>
}
