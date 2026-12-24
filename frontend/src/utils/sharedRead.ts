export interface SharedRead<T> {
  promise: Promise<T>
  readers: number
}

/** A departing view releases only its own interest in a shared read. */
export function subscribeRead<T>(entry: SharedRead<T>, signal: AbortSignal | undefined, cancelled: T, onEmpty: () => void): Promise<T> {
  entry.readers++
  if (!signal) return entry.promise
  return new Promise((resolve, reject) => {
    function abort() {
      if (--entry.readers === 0) onEmpty()
      resolve(cancelled)
    }
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    void entry.promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}
