import { displayText } from './displayText'
import { statusTag, formatLastLogin, formatRecharge } from './PlayerProfile'

/** 玩家档案字段列表，供聊天页抽屉使用 */
export function PlayerProfileDesc({ player }) {
  if (!player) return null
  return (
    <dl className="detail-list player-profile-desc">
      <dt>昵称</dt><dd>{player.nickname || '—'}</dd>
      <dt>UID</dt><dd className="num">{player.uid}</dd>
      <dt>状态</dt><dd>{statusTag(player.status)}</dd>
      <dt>区服</dt><dd>{player.server_id || '—'}</dd>
      <dt>等级</dt><dd className="num">Lv.{player.level ?? '—'}</dd>
      <dt>VIP</dt><dd className="num">VIP{player.vip_level ?? 0}</dd>
      <dt>累计充值</dt><dd className="num">{formatRecharge(player.recharge_total)}</dd>
      <dt>最后登录</dt><dd className="num">{formatLastLogin(player.last_login)}</dd>
      {player.ban_reason ? <><dt>封禁原因</dt><dd>{displayText(player.ban_reason)}</dd></> : null}
      {player.abnormal_detail ? <><dt>充值异常</dt><dd>{displayText(player.abnormal_detail)}</dd></> : null}
    </dl>
  )
}
