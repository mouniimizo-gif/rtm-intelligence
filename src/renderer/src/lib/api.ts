import { useCallback, useEffect, useState } from 'react'
import type { IpcResult } from '@shared/ipc-contract'

export type LoadState<T> =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; data: T }

/** Calls a `window.rtm` function and tracks loading / error / data state. */
export function useIpc<T>(call: () => Promise<IpcResult<T>>): LoadState<T> & { reload: () => void } {
  const [state, setState] = useState<LoadState<T>>({ status: 'loading' })
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((t) => t + 1), [])

  useEffect(() => {
    let cancelled = false
    setState({ status: 'loading' })
    call()
      .then((res) => {
        if (cancelled) return
        setState(res.ok ? { status: 'ready', data: res.data } : { status: 'error', message: res.error.message })
      })
      .catch((err: unknown) => {
        if (!cancelled) setState({ status: 'error', message: err instanceof Error ? err.message : String(err) })
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick])

  return { ...state, reload }
}
