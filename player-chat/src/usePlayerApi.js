import { startTransition, useCallback, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { apiFetch, getStoredToken } from './api'
import { useAuth } from './auth'

// Keep expired sessions on the account picker. A late 401 from a previous
// player or a page the visitor left must never log out the current player.
export default function usePlayerApi() {
  const { logout } = useAuth()
  const navigate = useNavigate()
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  return useCallback(async (path, options) => {
    const token = getStoredToken()
    const response = await apiFetch(path, options)
    if (response.status === 401 && mounted.current && !options?.signal?.aborted && token === getStoredToken()) {
      // React Router batches navigation in a transition. Batch the auth change
      // with it so /chat never mounts its automatic sign-in with no player.
      startTransition(() => {
        navigate('/accounts', { replace: true, state: { expired: true } })
        logout()
      })
    }
    return response
  }, [navigate, logout])
}
