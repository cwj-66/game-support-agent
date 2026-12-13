import { useEffect } from 'react'
import { enhanceGlass } from './liquidGlass'

/** Makes the element in `ref` refract like liquid glass. It must contain a `.lg__warp` child. */
export function useGlass(ref, options) {
  const key = JSON.stringify(options || {})
  useEffect(() => {
    if (!ref.current) return undefined
    return enhanceGlass(ref.current, JSON.parse(key))
  }, [ref, key])
}
