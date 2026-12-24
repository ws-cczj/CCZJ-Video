const STORAGE_VERSION = 1

/** Ephemeral mode checkpoints may disappear with WebView storage. Durable
 * reading progress, preferences and bindings remain in SQLite. */
export function readSessionString(key:string):string|null {try{return sessionStorage.getItem(key)}catch{return null}}
export function writeSessionString(key:string,value:string):boolean {try{sessionStorage.setItem(key,value);return true}catch{return false}}
export function removeSession(key:string):void {try{sessionStorage.removeItem(key)}catch{}}

interface VersionedValue<T> {
  version: number
  value: T
}

function readRaw<T>(key: string): T | undefined {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as VersionedValue<T> | T
    if (typeof parsed === 'object' && parsed !== null && 'version' in parsed && 'value' in parsed) {
      return parsed.version === STORAGE_VERSION ? parsed.value : undefined
    }
    // One-time compatibility read for pre-contract values.
    return parsed as T
  } catch {
    return undefined
  }
}

export function readStorage<T>(key: string, fallback: T): T {
  return readRaw<T>(key) ?? fallback
}

/** Decode untrusted cache entries individually, retaining valid neighbours. */
export function readStorageRecord<T>(key: string, valid: (value: unknown) => value is T): Record<string, T> {
  const raw = readRaw<unknown>(key)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, T] => valid(entry[1])))
}

/** Keep the most valuable entries that fit. An oversized entry cannot evict
 * the rest of the snapshot. Callers estimate UTF-16 bytes including the key. */
export function trimStorageRecord<T>(
  rows: Record<string, T>,
  limits: { count: number; bytes: number; entryBytes?: number },
  size: (key: string, value: T) => number,
  priority: (a: T, b: T) => number,
): boolean {
  const keys = Object.keys(rows)
  let total = 64 // storage version and surrounding JSON
  let changed = false
  for (const key of keys) {
    const bytes = size(key, rows[key])
    if (bytes > (limits.entryBytes ?? limits.bytes - 64)) {
      delete rows[key]
      changed = true
    } else total += bytes
  }
  if (total <= limits.bytes && keys.length <= limits.count) return changed
  const ranked = changed ? Object.keys(rows) : keys
  ranked.sort((a, b) => priority(rows[a], rows[b]))
  let remaining = limits.bytes - 64
  let kept = 0
  for (const key of ranked) {
    const bytes = size(key, rows[key])
    if (kept >= limits.count || bytes > remaining) {
      delete rows[key]
      changed = true
    } else {
      remaining -= bytes
      kept++
    }
  }
  return changed
}

export function writeStorage<T>(key: string, value: T): boolean {
  try {
    localStorage.setItem(key, JSON.stringify({ version: STORAGE_VERSION, value }))
    return true
  } catch (e) {
    // 配额写满是真实会发生的：某个缓存键长到几 MB 就会顶满整个源的额度。
    // 以前这里连日志都不留，用户拿到的就是「界面说成功了，重启后什么都没有」。
    console.warn(`[storage] 写入失败 ${key}`, e)
    return false
  }
}

export function removeStorage(key: string): void {
  try {
    localStorage.removeItem(key)
  } catch {
    // Ignore unavailable storage (private mode or quota errors).
  }
}

export function readStorageString(key: string, fallback = ''): string {
  try {
    return localStorage.getItem(key) ?? fallback
  } catch {
    return fallback
  }
}

export function readStorageBoolean(key: string, fallback = false): boolean {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return fallback
    const parsed = JSON.parse(raw) as VersionedValue<boolean> | boolean | string
    if (typeof parsed === 'object' && parsed !== null && 'version' in parsed && 'value' in parsed) {
      return parsed.version === STORAGE_VERSION && typeof parsed.value === 'boolean' ? parsed.value : fallback
    }
    if (typeof parsed === 'boolean') return parsed
    return parsed === 'true' || parsed === '1'
  } catch {
    return fallback
  }
}

export function localStorageBytes(): number {
  try {
    let bytes = 0
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key) bytes += (key.length + (localStorage.getItem(key)?.length ?? 0)) * 2
    }
    return bytes
  } catch {
    return 0
  }
}

