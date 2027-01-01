import { subscribeRead, type SharedRead } from '../utils/sharedRead'
import { CCZJ } from '../constants/cczj'
import { defineStore } from 'pinia'
import { onScopeDispose, ref, toRaw } from 'vue'
import { createRequestScope } from '../api/requestScope'
import { GetVideoDetail } from '../api/video'
import { tr } from '../locales'
import { readStorageRecord, removeStorage, trimStorageRecord } from '../platform/storage'
import { createDebouncedWriter } from '../platform/debouncedWrite'
import { readVisibleDetailCache } from './detailCache'

/**
 * 单个海报缓存项
 * key 格式: "source_key:vod_id"
 */
export interface PosterCacheEntry {
  vod_name?: string
  vod_pic?: string
  cached_at: number      // 首次缓存时间 (ms)
  last_accessed: number  // 最后访问/点击时间 (ms)
  click_count: number    // 点击频次
}

const STORAGE_KEY = CCZJ.Storage.posterCache
// 收藏和历史里的片名/海报由本机数据库给出，不会自己变；改片名或换海报时 Go 侧的统一
// 失效层会推 cache:invalidate 过来（dropSource / clearAll）。所以这里可以按「月」而不
// 是「周」来留——留久的代价只是 localStorage 里几条字符串，留短的代价是每次翻收藏
// 都要重发一遍 GetVideoDetail。30 天是不指望失效兜底时的上限。
const STALE_MS = 30 * 24 * 60 * 60 * 1000
const LIMITS = { count: 500, bytes: 1024 * 1024 }
const CONCURRENT_FETCH_LIMIT = 6

function cacheKey(sourceKey: string, vodId: string): string {
  return `${sourceKey}:${vodId}`
}

function nowMs(): number {
  return Date.now()
}

export const usePosterCacheStore = defineStore('posterCache', () => {
  const cache = ref<Record<string, PosterCacheEntry>>({})
  const initialized = ref(false)
  type PosterRead = SharedRead<void> & { scope: ReturnType<typeof createRequestScope> }
  const loading = new Map<string, PosterRead>()
  function subscribe(key: string, task: PosterRead, signal?: AbortSignal) {
    return subscribeRead(task, signal, undefined, () => {
      if (loading.get(key) !== task) return
      loading.delete(key)
      task.scope.cancel()
    })
  }
  function cancelLoads(matches: (key: string) => boolean = () => true): void {
    for (const [key, task] of loading) {
      if (!matches(key)) continue
      loading.delete(key)
      task.scope.cancel()
    }
  }
  onScopeDispose(cancelLoads)

  // 诊断页的读数：命中=缓存里已有可用内容，未命中=这一眼只能去取详情。
  // 它是普通对象而不是 ref：只有诊断面板轮询时会读一次，不该让每次海报渲染都触发响应式。
  const counters = { hits: 0, misses: 0, fetchOK: 0, fetchFail: 0 }

  // 这张 map 最多 500 条、装着片名和 data URL，整张 stringify 一次并不便宜；而命中一条海报、
  // 点一次封面都要重写全部。落盘因此走防抖（见 createDebouncedWriter），铺满一屏的几十次
  // set/recordClick 合并成一次写，卸载前补写。
  const persist = createDebouncedWriter(STORAGE_KEY, () => toRaw(cache.value))

  // ------- 持久化读写 -------
  function loadFromStorage(): void {
    try {
      cache.value = readStorageRecord(STORAGE_KEY, (value): value is PosterCacheEntry => {
        if (!value || typeof value !== 'object') return false
        const row = value as PosterCacheEntry
        return Number.isFinite(row.cached_at) && Number.isFinite(row.last_accessed)
          && Number.isFinite(row.click_count) && row.click_count >= 0
          && (row.vod_name === undefined || typeof row.vod_name === 'string')
          && (row.vod_pic === undefined || typeof row.vod_pic === 'string')
      })
    } catch {
      cache.value = {}
    }
    cleanupExpired()
    trimToMax()
    initialized.value = true
  }

  function saveToStorage(): void {
    persist.schedule()
  }

  // ------- 清理策略 -------
  /** 清理长期未访问的条目 */
  function cleanupExpired(): void {
    const cutoff = nowMs() - STALE_MS
    let removed = 0
    for (const key of Object.keys(cache.value)) {
      if (cache.value[key].last_accessed < cutoff) {
        delete cache.value[key]
        removed++
      }
    }
    if (removed > 0) saveToStorage()
  }

  /** 如果缓存超过最大数量，则优先清理点击少、访问久的条目 */
  function trimToMax(): void {
    if (trimStorageRecord(cache.value, LIMITS,
      (key, row) => 2 * (key.length + (row.vod_name?.length ?? 0) + (row.vod_pic?.length ?? 0) + 160),
      (a, b) => b.click_count - a.click_count || b.last_accessed - a.last_accessed,
    )) saveToStorage()
  }

  // ------- 主要 API -------
  function ensureInit(): void {
    if (!initialized.value) {
      loadFromStorage()
    }
  }

  /**
   * 查找缓存项。每次访问都会刷新 last_accessed。
   */
  function get(sourceKey: string, vodId: string): PosterCacheEntry | null {
    ensureInit()
    const key = cacheKey(sourceKey, vodId)
    const entry = cache.value[key]
    if (!entry) return null

    const now = nowMs()
    const metadata = toRaw(entry)
    // Retention bookkeeping must not become a dependency of render-time get().
    if (now - metadata.last_accessed > STALE_MS) {
      delete cache.value[key]
      saveToStorage()
      return null
    }
    // Content remains reactive, while reading/touching access time stays out of
    // Vue render tracking. Otherwise get() reads then mutates its own dependency.
    const previous = metadata.last_accessed
    metadata.last_accessed = now
    if (Math.floor(now / 60_000) !== Math.floor(previous / 60_000)) saveToStorage()
    return entry
  }

  /**
   * 写入缓存。如果是新视频，click_count=1；否则保留原有计数和时间。
   */
  function set(
    sourceKey: string,
    vodId: string,
    data: { vod_name?: string; vod_pic?: string }
  ): void {
    ensureInit()
    const key = cacheKey(sourceKey, vodId)
    const existing = cache.value[key]
    const now = nowMs()
    if (existing) {
      // 保留原有点击计数和时间，只更新内容
      if (data.vod_name) existing.vod_name = data.vod_name
      if (data.vod_pic) existing.vod_pic = data.vod_pic
      existing.last_accessed = now
    } else {
      cache.value[key] = {
        vod_name: data.vod_name,
        vod_pic: data.vod_pic,
        cached_at: now,
        last_accessed: now,
        click_count: 1,
      }
    }
    saveToStorage()
    trimToMax()
  }

  /**
   * 记录一次点击（增加频次 + 更新时间）
   */
  function recordClick(sourceKey: string, vodId: string): void {
    ensureInit()
    const key = cacheKey(sourceKey, vodId)
    const entry = cache.value[key]
    const now = nowMs()
    if (entry) {
      entry.click_count += 1
      entry.last_accessed = now
    } else {
      cache.value[key] = {
        cached_at: now,
        last_accessed: now,
        click_count: 1,
      }
      trimToMax()
    }
    saveToStorage()
  }

  /**
   * 异步获取海报信息，若无缓存则调用 GetVideoDetail。
   * 不会重复发起相同请求。
   */
  async function ensureLoaded(
    sourceKey: string,
    vodId: string,
    known: Pick<PosterCacheEntry, 'vod_name' | 'vod_pic'> = {},
    signal?: AbortSignal,
  ): Promise<PosterCacheEntry | null> {
    ensureInit()
    const key = cacheKey(sourceKey, vodId)
    if (signal?.aborted) return null
    const cached = get(sourceKey, vodId)
    if (cached && (known.vod_pic || cached.vod_pic) && (known.vod_name || cached.vod_name)) {
      // 已有缓存，直接返回
      counters.hits++
      return cached
    }

    // 检查是否已有加载中的请求
    const pending = loading.get(key)
    if (pending) {
      // 去重省掉了一次请求，但界面仍然在等那趟网络，所以按未命中算。
      counters.misses++
      await subscribe(key, pending, signal)
      return get(sourceKey, vodId)
    }

    // 控制并发数
    if (loading.size >= CONCURRENT_FETCH_LIMIT) {
      return cached
    }

    counters.misses++
    const scope = createRequestScope()
    const current = () => loading.get(key)?.scope === scope

    const promise = (async () => {
      try {
        const detail = await readVisibleDetailCache(sourceKey, vodId)
        if (!current()) return
        const complete = detail?.video && (known.vod_pic || detail.video.vod_pic) && (known.vod_name || detail.video.vod_name)
        const resp = complete ? detail : await scope.run(() => GetVideoDetail({
          source_key: sourceKey,
          vod_id: vodId,
          global_id: 0,
          refresh: false,
        }))
        const v = resp?.video
        if (!current()) return
        if (v && String(v.vod_id) === vodId && !resp?.error) {
          counters.fetchOK++
          set(sourceKey, vodId, {
            vod_name: v.vod_name,
            vod_pic: v.vod_pic,
          })
        } else counters.fetchFail++
      } catch {
        if (current()) counters.fetchFail++
      } finally {
        if (current()) loading.delete(key)
      }
    })()

    const task = { scope, promise, readers: 0 }
    loading.set(key, task)
    await subscribe(key, task, signal)
    return get(sourceKey, vodId)
  }

  /** 便利函数：仅获取名称（同步，会刷新访问时间） */
  function getName(sourceKey: string, vodId: string, fallback = tr('common.unnamedVideo')): string {
    const entry = get(sourceKey, vodId)
    return entry?.vod_name || fallback
  }

  /** 便利函数：仅获取图片 URL（同步，会刷新访问时间） */
  function getPic(sourceKey: string, vodId: string): string {
    const entry = get(sourceKey, vodId)
    return entry?.vod_pic || ''
  }

  // 暴露给外部的清理入口
  function clearAll(): void {
    cancelLoads()
    initialized.value = true
    cache.value = {}
    // 待写的防抖任务必须撤掉，否则它会把清空前抓到的快照整张写回来。
    persist.cancel()
    removeStorage(STORAGE_KEY)
  }

  /**
   * 让某个源的海报缓存作废：vodIds 给定时只删这些条目，不给时删该源全部。
   * 与 Go 侧统一失效层的 video / source 两个作用域一一对应。
   */
  function dropSource(sourceKey: string, vodIds?: string[]): number {
    if (!sourceKey) return 0
    ensureInit()
    const wanted = vodIds?.length ? new Set(vodIds.map(id => cacheKey(sourceKey, id))) : null
    const matches = (key: string) => wanted ? wanted.has(key) : key.startsWith(`${sourceKey}:`)
    cancelLoads(matches)
    let removed = 0
    for (const key of Object.keys(cache.value)) {
      if (!matches(key)) continue
      delete cache.value[key]
      removed++
    }
    if (removed > 0) saveToStorage()
    return removed
  }

  // 诊断页读数：条目数按当前缓存算，计数按本次会话累计。
  function stats() {
    return {
      entries: Object.keys(cache.value).length,
      hits: counters.hits,
      misses: counters.misses,
      fetchOK: counters.fetchOK,
      fetchFail: counters.fetchFail,
    }
  }

  return {
    cache,
    initialized,
    loadFromStorage,
    cleanupExpired,
    trimToMax,
    get,
    set,
    recordClick,
    ensureLoaded,
    getName,
    getPic,
    dropSource,
    clearAll,
    stats,
  }
})
