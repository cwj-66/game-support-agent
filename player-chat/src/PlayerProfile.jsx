import { DEMO_SCENARIOS } from './demoScenarios'

export const STATUS_META = {
  normal: { text: '正常', color: 'ok' },
  banned: { text: '已封禁', color: 'danger' },
  recharge_abnormal: { text: '充值异常', color: 'warn' },
}

export const STATUS_FILTERS = [
  { value: 'all', label: '全部' },
  { value: 'normal', label: '正常' },
  { value: 'banned', label: '已封禁' },
  { value: 'recharge_abnormal', label: '充值异常' },
]

export function scenarioOf(player) {
  if (DEMO_SCENARIOS[player.uid]) return DEMO_SCENARIOS[player.uid].description
  if (player.status === 'banned') return '可以测试解封申诉、账号状态查询'
  if (player.status === 'recharge_abnormal') return '可以测试充值未到账、风控核实'
  return '可以测试攻略咨询、账号查询、工单'
}

export function formatRecharge(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—'
  const amount = Number(value)
  return '¥' + amount.toFixed(Number.isInteger(amount) ? 0 : 2)
}

export function formatLastLogin(value) {
  if (!value) return '—'
  return String(value).replace('T', ' ').replace('Z', '').slice(0, 16)
}

export function statusTag(status) {
  const meta = STATUS_META[status] || { text: status || '未知', color: '' }
  return <span className={`chip${meta.color ? ` chip-${meta.color}` : ''}`}>{meta.text}</span>
}
