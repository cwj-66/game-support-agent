let pending

export function warmConversation() {
  if (!pending) pending = Promise.all([import('./pages/ChatPage'), import('./UIProvider')]).catch(error => {
    pending = null
    throw error
  })
  return pending
}
