/** Serialises durable setting writes and retains the newest unsaved value.
 * A successful older write cannot erase an edit queued while it was in flight. */
export function createSettingsQueue(
  write: (key: string, value: string) => Promise<unknown>,
  changed: (pending: number, error: unknown | null) => void = () => {},
) {
  const pending = new Map<string, { value: string }>()
  let running: Promise<boolean> | undefined
  let lastError: unknown = null

  async function drain(): Promise<boolean> {
    try {
      while (pending.size) {
        const [key, entry] = pending.entries().next().value!
        try {
          await write(key, entry.value)
        } catch (error) {
          lastError = error
          changed(pending.size, error)
          return false
        }
        if (pending.get(key) === entry) pending.delete(key)
        lastError = null
        changed(pending.size, null)
      }
      return true
    } finally {
      // Release in the same turn as the last check. A separate promise
      // callback could let a new edit join an already completed drain.
      running = undefined
    }
  }

  function flush(): Promise<boolean> {
    if (running) return running
    if (!pending.size) return Promise.resolve(true)
    // Publish before invoking write, which may throw or enqueue synchronously.
    let start!: (result: Promise<boolean>) => void
    const batch = new Promise<boolean>(resolve => { start = resolve })
    running = batch
    start(drain())
    return batch
  }

  function set(key: string, value: string): Promise<boolean> {
    pending.set(key, { value })
    changed(pending.size, lastError)
    return flush()
  }
  return { set, retry: flush, pending: () => pending.size }
}
