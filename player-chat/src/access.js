export function demoFetch(url, options = {}) {
  return fetch(url, { credentials: 'same-origin', ...options })
}
