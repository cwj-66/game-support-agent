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
