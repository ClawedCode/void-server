import { useCallback, useEffect, useRef } from 'react'
import { createBridge, isWalkthroughFrame } from './bridge.js'

// Opt a page into the walkthrough protocol. No-op unless framed with ?walkthrough=1.
export const useWalkthroughBridge = ({ actions, getState }) => {
  const actionsRef = useRef(actions)
  const stateRef = useRef(getState)
  const bridgeRef = useRef(null)

  useEffect(() => {
    actionsRef.current = actions
    stateRef.current = getState
  })

  useEffect(() => {
    if (!isWalkthroughFrame(window)) return undefined
    const bridge = createBridge({ win: window, actions: actionsRef, getState: stateRef })
    bridgeRef.current = bridge
    bridge.start()
    return () => {
      bridge.stop()
      bridgeRef.current = null
    }
  }, [])

  const emit = useCallback((name, data) => bridgeRef.current?.emit(name, data), [])
  return { emit }
}
