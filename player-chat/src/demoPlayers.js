import { demoFetch } from './access'
import { API_BASE } from './config'

let request = null
let readyAt = 0

async function readPlayers() {
  const response = await demoFetch(`${API_BASE}/demo/players`, {
    signal: AbortSignal.timeout(10000),
    cache: 'no-store',
  })
  if (!response.ok) throw new Error(response.status === 503 ? '账号数据库暂时不可用，请稍后重试' : '获取测试账号失败')
  return response.json()
}

// 只合并首屏的并发读取，失败不缓存；后续页面可重新获取账号状态。
export function loadDemoPlayers() {
  if (request && (!readyAt || Date.now() - readyAt < 5000)) return request
  readyAt = 0
  const boot = window.__gsaBoot ||= {}
  const early = boot.players
  boot.players = null
  boot.playersClaimed = true
  // A failed speculative GET must not decide the destination of a later navigation.
  // Keep one bounded fallback read, and never replay the login POST automatically.
  const players = early ? early.catch(error => {
    if (error.noRetry) throw error
    return readPlayers()
  }) : readPlayers()
  request = players.then(data => {
    if (!Array.isArray(data)) throw new Error('获取测试账号失败')
    readyAt = Date.now()
    return data
  }).catch(error => {
    request = null
    throw error
  })
  return request
}

export async function loginDemoPlayer(uid, signal) {
  const timeout = AbortSignal.timeout(15000)
  const res = await demoFetch(`${API_BASE}/demo/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uid }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  if (!res.ok) {
    let detail = '登录失败，请稍后重试'
    try {
      const err = await res.json()
      detail = err.detail || detail
    } catch {
      if (res.status === 500) detail = '服务端未配置 GAME_JWT_SECRET'
    }
    throw new Error(detail)
  }
  const data = await res.json()
  if (!data?.token || !data?.player?.uid || String(data.player.uid) !== String(uid)) {
    throw new Error('账号信息不一致，请重新选择')
  }
  return data
}
