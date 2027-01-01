import { GetVideoDetail } from '../api/video'
import { defineStore } from 'pinia'
import { computed, onScopeDispose, ref } from 'vue'
import { createRequestScope } from '../api/requestScope'
import { GetTypes, GetYearsAndAreas, normalizeApiError } from '../api/app'
import type { Video, Episode, PlayLine, VType, VideoDetailResponse } from '../types'
import { normalizePlayLines } from '../utils/playLines'
import { useErrorStore } from './error'
import { tr } from '../locales'
import { useGeneration } from '../composables/useGeneration'
import { readVisibleDetailCache, writeDetailCache } from './detailCache'

// 首页和最近更新共享当前源的筛选项。换源、失效和销毁都要阻止迟到的成功与失败。
function filterResource<T>(
  fetch: (scope: ReturnType<typeof createRequestScope>, source: string) => Promise<T>,
  apply: (result: T) => void,
  reset: () => void,
  fail: (error: unknown) => void,
) {
  const scope = createRequestScope()
  const gen = useGeneration()
  let source = ''
  let pending: Promise<void> | undefined

  function drop(key = '') {
    if (key && key !== source) return
    gen.invalidate()
    scope.cancel()
    source = ''
    pending = undefined
  }

  async function load(key: string): Promise<void> {
    if (!key || source === key) return pending
    drop()
    const token = gen.begin()
    source = key
    reset()
    pending = (async () => {
      try {
        const result = await fetch(scope, key)
        if (gen.isCurrent(token)) apply(result)
      } catch (error) {
        if (!gen.isCurrent(token)) return
        source = ''
        fail(error)
      } finally {
        if (gen.isCurrent(token)) pending = undefined
      }
    })()
    return pending
  }
  onScopeDispose(drop)
  return { load, drop }
}

/**
 * 删除通知。带序号而不是「一个 vodId + 清空」：列表页不止一个（首页与搜索页都被
 * KeepAlive 常驻），先把 vodId 置空的那个 watcher 会让后面的页面永远收不到这次删除。
 */
export interface DeletionNotice {
  seq: number
  sourceKey: string
  vodId: string
}

/**
 * 跨视图共享的视频状态：详情页/播放页共用的当前影片，以及按源缓存的筛选项。
 *
 * 列表状态（videos/total/cursor/loading）不在这里 —— 它属于发起它的那个视图，
 * 见 composables/useVideoList.ts。
 */
export const useVideoStore = defineStore('video', () => {
  const currentVideo = ref<Video | null>(null)
  const lines = ref<PlayLine[]>([])
  const activeLineIndex = ref(0)
  const detailLoading = ref(false)
  const types = ref<VType[]>([])
  const years = ref<string[]>([])
  const areas = ref<string[]>([])

  /**
   * 界面看到的「选集列表」始终是当前那条线路的集表。
   *
   * maccms 用 $$$ 并列多条线路，旧实现只取了第一条就丢掉其余，慢的 CDN 只能硬卡。
   * 后端已经把 vod_play_url 拆成 lines，这里按 activeLineIndex 派生，切线路不需要重新请求详情。
   */
  const episodes = computed<Episode[]>(() => lines.value[activeLineIndex.value]?.episodes ?? [])

  const refreshTrigger = ref(0)
  const lastDeletion = ref<DeletionNotice | null>(null)

  const detailRequests = createRequestScope()
  let pendingDetail: { sourceKey: string; vodId: string; stale: boolean } | undefined
  let detailStale = false
  function cancelDetail(): void {
    pendingDetail = undefined
    detailRequests.cancel()
    detailLoading.value = false
  }
  onScopeDispose(cancelDetail)
  let deletionSeq = 0
  let detailKey = ''

  const errorStore = useErrorStore()

  function notifyDeletion(sourceKey: string, vodId: string): void {
    deletionSeq += 1
    lastDeletion.value = { seq: deletionSeq, sourceKey, vodId }
  }

  /** 数据被清空或重新采集后广播刷新，同时作废按源缓存的筛选项。 */
  function notifyRefresh(): void {
    dropFilterMeta()
    refreshTrigger.value++
  }

  /** 由统一缓存失效层调用：源改过或清过之后，类型与年地区必须重新取。 */
  function dropFilterMeta(sourceKey = ''): void {
    typeFilter.drop(sourceKey)
    areaFilter.drop(sourceKey)
  }

  /** 详情身份：与详情缓存键同构，用于判断「还是不是同一部影片」。 */
  function detailIdentity(sourceKey: string, vodId: string, globalId: number): string {
    return `${sourceKey}:${vodId || `global:${globalId}`}`
  }
  function hasCurrentDetail(sourceKey:string,vodId:string,globalId=0):boolean {
    return !!currentVideo.value && detailKey===detailIdentity(sourceKey,vodId,globalId)
  }

  function canReuseDetail(sourceKey: string, vodId: string, globalId = 0): boolean {
    return !detailStale && hasCurrentDetail(sourceKey, vodId, globalId)
  }

  // Keep a playing title intact, but require fresh data at the next entry.
  function invalidateDetail(sourceKey: string, vodIds?: string[]): void {
    const matches = (id: string) => !vodIds?.length || !id || vodIds.includes(id)
    if (detailKey.startsWith(`${sourceKey}:`) && matches(String(currentVideo.value?.vod_id ?? ''))) detailStale = true
    if (pendingDetail?.sourceKey === sourceKey && matches(pendingDetail.vodId)) pendingDetail.stale = true
  }

  /**
   * 载入详情并决定线路指针。
   *
   * 从详情页跳播放页会再取一次同一部影片的详情，重新归零就把用户刚选的线路丢了；
   * 换影片才回到首条 —— 上一部选的第 3 条在这部里可能不存在，也可能正好是最慢的。
   */
  function applyDetail(resp: VideoDetailResponse | null | undefined, key = ''): void {
    const next = normalizePlayLines(resp || {})
    lines.value = next
    const keep = key !== '' && key === detailKey ? activeLineIndex.value : 0
    activeLineIndex.value = Math.min(Math.max(keep, 0), Math.max(next.length - 1, 0))
    detailKey = key
    detailStale = false
  }

  function acceptDetail(sourceKey:string,vodId:string,detail:VideoDetailResponse):void {
    cancelDetail()
    currentVideo.value=detail.video??null
    applyDetail(detail,detailIdentity(sourceKey,vodId,detail.video?.global_id??0))
  }
  function setActiveLine(index: number): void {
    if (index < 0 || index >= lines.value.length || index === activeLineIndex.value) return
    activeLineIndex.value = index
  }

  // Returns true only when a healthy browser-cache entry was used. A remote
  // result, including the backend's catalog fallback on an error, never
  // masquerades as a cache hit.
  async function loadDetail(sourceKey: string, vodId: string, refresh = false, globalId = 0, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return false
    cancelDetail()
    const request = { sourceKey, vodId, stale: false }
    pendingDetail = request
    const abort = () => { if (pendingDetail === request) cancelDetail() }
    signal?.addEventListener('abort', abort, { once: true })
    const current = () => request === pendingDetail && !request.stale
    const key = detailIdentity(sourceKey, vodId, globalId)
    detailLoading.value = true
    try {
      if (!refresh) {
        const cached = await readVisibleDetailCache(sourceKey, vodId, globalId)
        if (request !== pendingDetail) return false
        if (!request.stale && cached?.video) {
          currentVideo.value = cached.video
          applyDetail(cached, key)
          return true
        }
      }
      request.stale = false
      const resp = await detailRequests.run(() => GetVideoDetail({ source_key: sourceKey, vod_id: vodId, global_id: globalId, refresh }))
      if (request !== pendingDetail) return false
      if (request.stale) {
        if (!refresh) return loadDetail(sourceKey, vodId, true, globalId, signal)
        currentVideo.value = null
        applyDetail(null, key)
        return false
      }
      currentVideo.value = resp?.video ?? null
      applyDetail(resp, key)
      if (resp?.video && !resp.error) {
        await writeDetailCache(sourceKey, vodId, resp, globalId, current)
      }
      if (resp?.error) errorStore.fromError(tr('errors.detailTempUnavailable'), new Error(resp.error.message), 'videoStore.loadDetail')
      return false
    } catch (e: any) {
      if (request !== pendingDetail) return false
      const { code } = normalizeApiError(e)
      currentVideo.value = null
      applyDetail(null, key)
      // 「这一条本来就不存在」是正常分支（切到源站命中源、目录缺行），不该弹错。
      if (!request.stale && code !== 'NOT_FOUND' && code !== 'CANCELLED') {
        errorStore.fromError(tr('errors.loadDetailFailed'), e, 'videoStore.loadDetail')
      }
      return false
    } finally {
      signal?.removeEventListener('abort', abort)
      if (request === pendingDetail) {
        pendingDetail = undefined
        detailLoading.value = false
      }
    }
  }

  /** 后台刷新详情（不设置 loading，用于已有本地数据后异步更新） */
  async function refreshDetail(sourceKey: string, vodId: string, globalId = 0): Promise<boolean> {
    if (detailLoading.value || !canReuseDetail(sourceKey, vodId, globalId)) return false
    cancelDetail()
    const request = { sourceKey, vodId, stale: false }
    pendingDetail = request
    const current = () => request === pendingDetail && !request.stale
    try {
      const resp = await detailRequests.run(() => GetVideoDetail({ source_key: sourceKey, vod_id: vodId, global_id: globalId, refresh: true }))
      if (!current()) return false
      if (resp?.video && !resp.error) {
        currentVideo.value = resp.video
        // 后台刷新只在真拿到了集表时才覆盖用户当前看到的线路，否则空响应会把界面清空。
        if (normalizePlayLines(resp).length > 0) applyDetail(resp, detailIdentity(sourceKey, vodId, globalId))
        await writeDetailCache(sourceKey, vodId, resp, globalId, current)
        return current()
      }
      return false
    } catch {
      return false
    } finally {
      if (pendingDetail === request) pendingDetail = undefined
    }
  }

  const typeFilter = filterResource(
    (scope, source_key) => scope.run(() => GetTypes({ source_key })),
    raw => {
      let arr: any[] = []
      if (Array.isArray(raw)) arr = raw
      else if (raw && typeof raw === 'object') {
        if (Array.isArray((raw as any).list)) arr = (raw as any).list
        else if ((raw as any).type_id && (raw as any).name) arr = [raw]
      }
      types.value = arr.map((t: any) => ({ type_id: t?.type_id ?? '', name: t?.name ?? '' }))
    },
    () => { types.value = [] },
    error => errorStore.fromError(tr('errors.loadTypesFailed'), error, 'videoStore.loadTypes'),
  )
  const areaFilter = filterResource(
    (scope, key) => scope.run(() => GetYearsAndAreas(key)),
    resp => {
      years.value = Array.isArray(resp?.years) ? resp.years : []
      areas.value = Array.isArray(resp?.areas) ? resp.areas : []
    },
    () => { years.value = []; areas.value = [] },
    error => errorStore.fromError(tr('errors.loadYearsAreasFailed'), error, 'videoStore.loadYearsAndAreas'),
  )

  return {
    currentVideo,
    lines,
    activeLineIndex,
    episodes,
    detailLoading,
    types,
    years,
    areas,
    lastDeletion,
    refreshTrigger,
    setActiveLine,
    acceptDetail,
    hasCurrentDetail,
    canReuseDetail,
    invalidateDetail,
    loadDetail,
    refreshDetail,
    loadTypes: typeFilter.load,
    loadYearsAndAreas: areaFilter.load,
    dropFilterMeta,
    notifyDeletion,
    notifyRefresh,
  }
})
