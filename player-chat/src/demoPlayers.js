import { demoFetch } from './access'
import { API_BASE } from './config'

let request = null
let startedAt = 0

// 只合并首屏的并发读取，失败不缓存；后续页面可重新获取账号状态。
export function loadDemoPlayers() {
  if (request && Date.now() - startedAt < 5000) return request
  startedAt = Date.now()
  const early = window.__gsaBoot?.players
  if (early) window.__gsaBoot.players = null
  request = (early || demoFetch(`${API_BASE}/demo/players`).then(async response => {
    if (!response.ok) throw new Error(response.status === 503 ? '账号数据库暂时不可用，请稍后重试' : '获取测试账号失败')
    return response.json()
  })).catch(error => {
    request = null
    throw error
  })
  return request
}

export async function loginDemoPlayer(uid, signal) {
  const res = await demoFetch(`${API_BASE}/demo/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uid }),
    signal,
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
  return res.json()
}
