export const QUEUE_STATES = {
  pending: { label: '待接待', tone: 'chip-warn' },
  reply: { label: '待回复', tone: 'chip-accent' },
  waiting: { label: '等待玩家', tone: '' },
}

// A single chat thread can transfer to staff again after the previous handoff ends.
export const handoffKey = task => JSON.stringify([task.session_id, task.handoff_id || ''])

function stateOf(task) {
  if (!task.joined && !task.last_agent_at) return 'pending'
  // The server knows who spoke last even when both timestamps round to the
  // same millisecond in the browser. Older servers only sent timestamps.
  if ('idle_deadline' in task) return task.idle_deadline ? 'waiting' : 'reply'
  if (!task.last_agent_at || Date.parse(task.last_user_at) > Date.parse(task.last_agent_at)) return 'reply'
  return 'waiting'
}

export function secondsAgo(isoStr, now) {
  const time = Date.parse(isoStr)
  return Number.isFinite(time) ? Math.max(0, Math.floor((now - time) / 1000)) : null
}

export function fmtSecs(s) {
  if (s == null) return '—'
  if (s < 60) return `${s}秒`
  return `${Math.floor(s / 60)}分${s % 60}秒`
}

export function queueSnapshot(items, now) {
  const counts = { pending: 0, reply: 0, waiting: 0 }
  let total = 0, longest = 0
  const rows = items.map(task => {
    const state = stateOf(task)
    counts[state]++
    const wait = Math.max(0, task.wait_time_seconds || 0)
    if (state === 'pending') {
      longest = Math.max(longest, wait)
      total += wait
    }
    // Show the current wait, not the time to the first pickup for past turns.
    const elapsed = state === 'waiting' ? null : state === 'pending' ? wait
      : secondsAgo(task.last_user_at, now) ?? wait
    return { ...task, state, elapsed }
  })
  rows.sort((a, b) => (b.elapsed ?? -1) - (a.elapsed ?? -1))
  return { rows, counts, longest, average: counts.pending ? Math.round(total / counts.pending) : 0 }
}

// Older endpoints did not tag their system notifications. A player's text
// must always be attributed to the player, even when it matches a notice.
const LEGACY_NOTICES = new Set([
  '【系统提示】正在转接人工客服',
  '【系统提示】人工客服已接入',
  '【系统提示】本次接待已结束',
  '【系统提示】长时间没有回复，本次接待已结束',
  '【系统提示】还在吗？长时间没有回复会结束接待',
  '【系统提示】还在吗？5 分钟内没有回复会结束接待',
])

export function isNotice(msg) {
  return msg.role !== 'user' && (msg.is_system ?? LEGACY_NOTICES.has(msg.content))
}
