export async function demoFetch(url, options = {}) {
  const response = await fetch(url, { credentials: 'same-origin', ...options })
  if (response.redirected && new URL(response.url).pathname === '/login') {
    window.dispatchEvent(new Event('demo-access-expired'))
    return new Response(JSON.stringify({ detail: '访问已过期，请重新登录作品集', code: 'demo_access_required' }), {
      status: 401, headers: { 'Content-Type': 'application/json' },
    })
  }
  if (response.status === 401) {
    const body = await response.clone().json().catch(() => ({}))
    if (body.code === 'demo_access_required') window.dispatchEvent(new Event('demo-access-expired'))
  }
  return response
}
