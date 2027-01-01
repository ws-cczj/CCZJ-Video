import { computed, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue'
import { GetVideoDetail, GetShortDramaRecommendations, GetShortDramaPage, SHORT_DRAMA_FRESH_MS } from '../../api/video'
import { ApiFailure, normalizeApiError } from '../../api/errors'
import { createRequestScope } from '../../api/requestScope'
import { useGeneration } from '../../composables/useGeneration'
import { resolveEpisodeUrl } from '../../utils'
import { tr } from '../../locales'
import type { Video, VideoDetailResponse } from '../../types'
import { recordDiagnosticEvent } from '../../diagnostics/recording'

export interface ShortDramaEntry {
  sourceKey: string
  vodId: string
  globalId: number
  episodeIndex: number
  resumeNumber?: number
  lineIndex?: number
}

export interface ShortDramaNeighbor {
  key: string
  video: Video
  episodeNumber?: number
}

/** One batch and one hydrated title belong to this view. Hidden tabs release
 * media and in-flight detail work; late replies cannot replace a newer choice. */
export function useShortDramaFeed(source: Ref<string>, active: Ref<boolean>, beforeChange: () => void, entry: Ref<ShortDramaEntry | null> = shallowRef(null), options: { playing?: () => boolean; backgroundError?: (cause: unknown) => void; choose?: (batch:Video[],fallback:string,current?:{source:string;vod:string}) => Video[]; remember?: (source:string,vod:string) => void; preferenceVersion?: () => unknown } = {}) {
  const items = shallowRef<Video[]>([])
  const selected = ref(0), episodeIndex = ref(0)
  const detail = shallowRef<VideoDetailResponse | null>(null)
  const loading = ref(false), refreshing = ref(false), error = ref('')
  const selecting = ref(false)
  const pendingIndex = ref<number>()
  let failedIndex: number | undefined
  let preparing: { item: Video; promise: Promise<Prepared> } | undefined
  const playbackSource = ref(source.value)
  const series = ref(false), completed = ref(false)
  const effectiveSource = computed(() => entry.value?.sourceKey || source.value)
  const emptySource = ref('')
  const knownEmpty = computed(() => !!emptySource.value && emptySource.value === effectiveSource.value && !entry.value)
  const requests = createRequestScope(), generation = useGeneration()
  const nextRequests = createRequestScope(), nextGeneration = useGeneration()
  type Prepared = { sourceKey: string; nextEpisode: number; detail: VideoDetailResponse }
  type Remote = { source: string; category: string; page: number; hasMore: boolean }
  const nextItem = shallowRef<{ batch: Video[]; index: number; prepared: Prepared; remote?: Remote } | null>(null)
  const video = computed(() => detail.value?.video ?? items.value[selected.value] ?? null)
  const episodes = computed(() => detail.value?.episodes ?? [])
  const episode = computed(() => episodes.value[episodeIndex.value])
  const url = computed(() => episode.value ? resolveEpisodeUrl(episode.value) : '')
  const canPrevious = computed(() => !!previousNeighbor.value)
  const canNext = computed(() => !!nextNeighbor.value || (!series.value && !loading.value && !!episodes.value.length))
  let batchSource = ''
  let entryKey = ''
  let retryBatch = false
  let remoteSource='', remoteCategory='', remotePage=0, remoteHasMore=true
  let deadline: ReturnType<typeof setTimeout> | undefined
  let identitySource = ''
  function eligible(item: Video): boolean {
    return !options.choose || options.choose([item], effectiveSource.value).length > 0
  }
  function adjacentIndex(batch: Video[], delta: number): number {
    let index = (pendingIndex.value ?? selected.value) + delta
    while (batch[index] && !eligible(batch[index]!)) index += delta
    return index
  }
  const preparedNext = computed(() => {
    const next = selecting.value ? null : nextItem.value
    const item = next?.batch[next.index]
    return next && item && eligible(item) ? next : null
  })
  function neighbor(delta: number): ShortDramaNeighbor | null {
    if (loading.value && !selecting.value) return null
    if (series.value) {
      const index = episodeIndex.value + delta
      const target = episodes.value[index]
      return target && video.value ? {
        key: JSON.stringify([playbackSource.value, video.value.vod_id, index]),
        video: video.value,
        episodeNumber: target.ep_num || index + 1,
      } : null
    }
    const next = delta > 0 ? preparedNext.value : null
    const item = next ? next.batch[next.index] : items.value[adjacentIndex(items.value, delta)]
    return item ? {
      key: JSON.stringify([item.source_key || effectiveSource.value, item.vod_id]),
      video: next?.prepared.detail.video ?? item,
    } : null
  }
  const previousNeighbor = computed(() => neighbor(-1))
  const nextNeighbor = computed(() => neighbor(1))
  const nextMedia = computed(() => {
    if (series.value) {
      const ep = episodes.value[episodeIndex.value + 1]
      return ep && video.value ? { ...ep, ep_url: resolveEpisodeUrl(ep), source_key: playbackSource.value, vod_id: String(video.value.vod_id ?? '') } : null
    }
    const next = preparedNext.value, ep = next?.prepared.detail.episodes[next.prepared.nextEpisode]
    return next && ep ? { ...ep, ep_url: resolveEpisodeUrl(ep), source_key: next.prepared.sourceKey, vod_id: String(next.prepared.detail.video?.vod_id ?? next.batch[next.index]?.vod_id ?? '') } : null
  })
  const updateRequests=createRequestScope(),updateGeneration=useGeneration()
  let updateBusy=false,updatedSource='',updatedAt=0,updatePage=0,updateCursor=''
  function cancelUpdate():void {updateGeneration.invalidate();updateRequests.cancel();updateBusy=false}
  async function updateCatalog():Promise<void> {
    const key=source.value
    if(!active.value||entry.value||!key||updateBusy||(updatedSource===key&&performance.now()-updatedAt<SHORT_DRAMA_FRESH_MS))return
    if(updatedSource!==key){updatePage=0;updateCursor=''}
    const token=updateGeneration.begin();updateBusy=true
    try {
      const page=await updateRequests.run(()=>GetShortDramaPage(key,updatePage+1,'',key,updateCursor))
      if(!updateGeneration.isCurrent(token)||key!==source.value)return
      updatedSource=key;updatedAt=performance.now()
      updatePage=page.has_more?updatePage+1:0;updateCursor=page.has_more?page.category_id:''
    }catch(cause){
      if(updateGeneration.isCurrent(token)&&normalizeApiError(cause).code!=='CANCELLED') {
        updatePage=0;updateCursor=''
        void recordDiagnosticEvent('short_drama_catalog_failed',{code:normalizeApiError(cause).code})
      }
    }finally{if(updateGeneration.isCurrent(token))updateBusy=false}
  }
  function randomBatch(batch: Video[]): Video[] {
    const result = batch.slice()
    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[result[i], result[j]] = [result[j]!, result[i]!]
    }
    return options.choose?.(result,effectiveSource.value,video.value?.vod_id?{source:playbackSource.value,vod:String(video.value.vod_id)}:undefined) ?? result
  }

  function invalidate(clear = true): void {
    if (selecting.value) {
      nextGeneration.invalidate()
      nextRequests.cancel()
      preparing=undefined
    }
    if (clear) beforeChange()
    generation.invalidate()
    requests.cancel()
    clearTimeout(deadline); deadline = undefined
    if (clear) { detail.value = null; failedIndex=undefined;preparing=undefined }
    loading.value = false
    refreshing.value = false
    pendingIndex.value = undefined
    selecting.value = false
    if (clear) completed.value = false
  }
  function fail(cause: unknown): void {
    const failure = normalizeApiError(cause)
    if (failure.code === 'CANCELLED') return
    error.value = failure.message
    if (url.value) options.backgroundError?.(cause)
  }
  function begin(timeout: number, onTimeout?: () => void): number {
    invalidate(false)
    const token = generation.begin()
    loading.value = true; error.value = ''
    deadline = setTimeout(() => {
      if (!generation.isCurrent(token)) return
      invalidate(false)
      onTimeout?.()
      fail({ code: 'TIMEOUT', message: tr('shortDrama.timeout') })
    }, timeout)
    return token
  }
  function finish(token: number): void {
    if (!generation.isCurrent(token)) return
    clearTimeout(deadline); deadline = undefined; loading.value = false; refreshing.value = false
  }
  async function readDetail(item: Video, requestedEpisode: number, scope = requests): Promise<Prepared> {
    const sourceKey = item.source_key || effectiveSource.value
    const result = await scope.run(() => GetVideoDetail({ source_key: sourceKey, vod_id: item.vod_id!, global_id: item.global_id ?? 0, refresh: false }))
    if (result.error) throw new ApiFailure({ code: 'UNAVAILABLE', message: tr('shortDrama.detailUnavailable') }, result.error)
    const chosenLine = result.lines?.find(line => line?.index === entry.value?.lineIndex)
    const available = chosenLine?.episodes?.length ? chosenLine.episodes
      : result.episodes.length ? result.episodes : result.lines?.find(line => line?.episodes?.length)?.episodes ?? []
    const resumeNumber=entry.value?.resumeNumber
    const resumed = resumeNumber === undefined ? -1 : available.findIndex(ep=>ep.ep_num===resumeNumber)
    // Episode numbers are provider identifiers, not array indices.
    if(resumeNumber!==undefined && resumed<0)throw {code:'NOT_FOUND',message:tr('shortDrama.resumeMissing')}
    const nextEpisode = resumed>=0 ? resumed : Math.min(requestedEpisode, Math.max(0, available.length - 1))
    if (!available[nextEpisode] || !resolveEpisodeUrl(available[nextEpisode])) throw { code: 'UNAVAILABLE', message: tr('shortDrama.noPlayable') }
    return { sourceKey, nextEpisode, detail: { ...result, episodes: available } }
  }
  async function hydrate(item: Video, token: number, requestedEpisode: number) {
    const shared = requestedEpisode === 0 && preparing?.item === item ? preparing : undefined
    const next = await (shared ? shared.promise : readDetail(item, requestedEpisode))
    return generation.isCurrent(token) ? next : undefined
  }
  function commit(batch: Video[], index: number, next: NonNullable<Awaited<ReturnType<typeof hydrate>>>): void {
    beforeChange()
    failedIndex = undefined
    pendingIndex.value = undefined
    items.value = batch; selected.value = index; playbackSource.value = next.sourceKey
    episodeIndex.value = next.nextEpisode; completed.value = false; detail.value = next.detail
    emptySource.value = ''; retryBatch = false
  }
  async function open(index: number, resumeEpisode = false, recoverMissing = true, staged = false): Promise<void> {
    const batch = items.value
    const item = batch[index]
    if (!active.value || !item?.vod_id) return
    const token = begin(15000,()=>{nextRequests.cancel();preparing=undefined})
    const requestedEpisode = resumeEpisode ? episodeIndex.value : 0
    if (staged) {
      // Only navigation advances while loading. Keep the decoder and history
      // on their committed identity until the new detail has a playable URL.
      selecting.value = true
      pendingIndex.value = index
      failedIndex = index
    }
    const started = performance.now()
    retryBatch = false
    try {
      const next = await hydrate(item, token, requestedEpisode)
      if (next) {
        commit(batch, index, next)
        void recordDiagnosticEvent('short_drama_detail_ready', { elapsed_ms: Math.round(performance.now() - started), staged })
      }
    } catch (cause) {
      if (!generation.isCurrent(token)) return
      const failure = normalizeApiError(cause)
      if (failure.code === 'NOT_FOUND' && !entry.value) {
        // A kept-alive batch can outlive source removal or catalog recycling.
        // Re-read once; retry must also query the catalog, not this retired ID.
        retryBatch = true
        if (recoverMissing) { finish(token); await refresh(); return }
      }
      fail(cause)
    } finally {
      if (generation.isCurrent(token)) {
        selecting.value = false
        pendingIndex.value = undefined
        if (preparing?.item===item) preparing=undefined
      }
      finish(token)
    }
  }
  function cancelSelection():void {
    if (!selecting.value) return
    invalidate(false)
    failedIndex=undefined
  }
  function cancelRefresh(): void {
    if (refreshing.value) invalidate(false)
  }
  async function refresh(force = false, manual = false): Promise<void> {
    if (entry.value) return
    if (!active.value || !source.value) return
    if (loading.value && !force) return
    failedIndex=undefined
    const token = begin(30000, () => { retryBatch = true }), sourceKey = source.value
    refreshing.value = manual
    series.value = false
    const previous = batchSource === source.value ? items.value.map(item => item.vod_id!).filter(Boolean) : []
    if (batchSource !== source.value) items.value = []
    try {
      let batch: Video[] = []
      let discovered: Remote | undefined
      const failedTitles=new Set<string>()
      // Recommendations and remote discovery share the selected source. Local
      // catalogs from unrelated sources must not override that selection.
      let cachedFailure: unknown
      try {
        const cached = await requests.run(() => GetShortDramaRecommendations(sourceKey, previous))
        if (!generation.isCurrent(token)) return
        const cachedBatch = randomBatch(cached.map(item => ({ ...item, source_key: sourceKey })))
        if (cachedBatch.length) {
          failedTitles.add(String(cachedBatch[0]!.vod_id))
          const next = await hydrate(cachedBatch[0]!, token, 0)
          if (!generation.isCurrent(token)) return
          if (next) { commit(cachedBatch, 0, next); batchSource = sourceKey; void updateCatalog(); return }
        }
      } catch (cause) {
        if (!generation.isCurrent(token)) return
        if (normalizeApiError(cause).code === 'CANCELLED') throw cause
        cachedFailure = cause
      }
      // A small library can run out of unseen titles; cycle through its actual
      // contents instead of filling the feed with unrelated videos.
      if (!generation.isCurrent(token)) return
      if (!batch.length && previous.length) {
        const cachedSource = items.value[0]?.source_key || sourceKey
        batch = randomBatch((await requests.run(() => GetShortDramaRecommendations(cachedSource, []))).filter(item=>!failedTitles.has(String(item.vod_id))).map(item => ({ ...item, source_key: cachedSource })))
      }
      if (!generation.isCurrent(token)) return
      if(!batch.length){
        if(batchSource!==sourceKey){remoteSource='';remoteCategory='';remotePage=0;remoteHasMore=true}
        const rediscover=(force&&items.value.length>0)||!remoteHasMore
        const page=await requests.run(()=>GetShortDramaPage(sourceKey,rediscover?1:remotePage+1,'',rediscover?'':remoteSource,rediscover?'':remoteCategory))
        if(!generation.isCurrent(token))return
        discovered = { source: page.source_key, category: page.category_id, page: rediscover ? 1 : remotePage + 1, hasMore: page.has_more }
        // The remote page already belongs to the resolved short-drama category.
        // Reuse it directly instead of waiting for another catalog query.
        batch=randomBatch(page.videos.filter(item=>!failedTitles.has(String(item.vod_id))))
      }
      if (!batch.length && cachedFailure) throw cachedFailure
      const next = batch.length ? await hydrate(batch[0]!, token, 0) : undefined
      if (!generation.isCurrent(token)) return
      if (discovered) {
        remoteSource = discovered.source; remoteCategory = discovered.category
        remotePage = discovered.page; remoteHasMore = discovered.hasMore
        updatedSource = sourceKey; updatedAt = performance.now()
      }
      batchSource = sourceKey
      emptySource.value = batch.length || remoteHasMore ? '' : sourceKey
      if (next) { commit(batch, 0, next); void updateCatalog() }
      else if (video.value || remoteHasMore) {
        retryBatch = true
        fail({code:'NOT_FOUND',message:tr('shortDrama.noOtherRecommendations')})
      }
    } catch (cause) {
      if(generation.isCurrent(token)&&normalizeApiError(cause).code==='VALIDATION'){
        remoteSource='';remoteCategory='';remotePage=0;remoteHasMore=true
      }
      if (generation.isCurrent(token)) { retryBatch = true; fail(cause) }
    } finally { finish(token) }
  }
  function selectEpisode(index: number): void {
    if (!active.value || loading.value || !episodes.value[index]) return
    series.value = true
    if (index === episodeIndex.value) return
    changeEpisode(index)
  }
  function follow(): void {
    if(!active.value||!episodes.value.length)return
    series.value=true
  }
  function changeEpisode(index: number): void {
    beforeChange()
    completed.value = false
    episodeIndex.value = index
  }
  function discover(): void {
    const finished = completed.value
    series.value = false; completed.value = false
    if (finished) step('next')
  }
  // Start the target read during the release animation. The request remains
  // owned by the adjacent-item scope and never commits presentation by itself.
  function prepareStep(direction:'previous'|'next') {
    if (!active.value || series.value || loading.value || (direction==='next' && preparedNext.value)) return
    const item = items.value[adjacentIndex(items.value,direction==='next'?1:-1)]
    if (!item || preparing?.item===item) return
    nextGeneration.invalidate()
    nextRequests.cancel()
    const token = nextGeneration.begin()
    const promise = readDetail(item,0,nextRequests)
    preparing = {item,promise}
    // open() consumes the same result at landing, including rejection.
    void promise.catch(cause=>{
      if(nextGeneration.isCurrent(token) && !selecting.value) void recordDiagnosticEvent('short_drama_next_failed',{code:normalizeApiError(cause).code})
    })
  }
  function step(direction: 'previous' | 'next'): void {
    if (!active.value || (loading.value && !selecting.value)) return
    const delta = direction === 'next' ? 1 : -1
    if (series.value) {
      const index = episodeIndex.value + delta
      if (episodes.value[index]) changeEpisode(index)
      return
    }
    const next = direction === 'next' ? preparedNext.value : null
    if (next) {
      invalidate(false)
      if (next.remote) { remoteSource = next.remote.source; remoteCategory = next.remote.category; remotePage = next.remote.page; remoteHasMore = next.remote.hasMore }
      commit(next.batch, next.index, next.prepared)
      void recordDiagnosticEvent('short_drama_step', { prepared: true })
      return
    }
    const index = adjacentIndex(items.value, delta)
    if (index === selected.value && selecting.value) {
      invalidate(false); failedIndex = undefined; error.value = ''
      return
    }
    if (index >= 0 && index < items.value.length) {
      void recordDiagnosticEvent('short_drama_step', { prepared: false })
      void open(index, false, true, true)
    }
    else if (direction === 'next') void refresh()
  }
  function ended(): void {
    if (!active.value || loading.value || !episodes.value.length) return
    if (series.value && episodeIndex.value + 1 >= episodes.value.length) {
      beforeChange()
      completed.value = true
      return
    }
    step('next')
  }

  watch([effectiveSource, active, entry], ([key, enabled, target]) => {
    if (!enabled) {
      cancelUpdate()
      invalidate(false)
      // Keep presentation data for the still-visible leave transition. The
      // page pauses media now and unmounts it when visual activity ends.
      return
    }
    if (identitySource && identitySource !== key) { cancelUpdate();updatedSource='';updatedAt=0; invalidate(); items.value = []; batchSource = ''; entryKey = '' }
    identitySource = key
    if (!key) {
      invalidate(); items.value = []; error.value = ''; playbackSource.value = ''
      batchSource = ''; entryKey = ''; selected.value = 0; episodeIndex.value = 0
      series.value = false; retryBatch = true
      return
    }
    if (target) {
      const nextKey = JSON.stringify(target)
      if (nextKey !== entryKey) {
        invalidate()
        items.value = [{ vod_id:target.vodId, global_id:target.globalId }]
        selected.value = 0; episodeIndex.value = target.episodeIndex
        series.value = true; entryKey = nextKey; batchSource = ''
      }
      if (!detail.value || error.value) void open(0, true)
      return
    }
    if (entryKey) { entryKey = ''; items.value = []; batchSource = '' }
    if (batchSource !== key || !items.value.length) void refresh()
    else if (!detail.value || error.value) {void open(selected.value, true);void updateCatalog()}
    else void updateCatalog()
  }, { immediate: true })
  watch([detail, episodeIndex, series, active, () => options.playing?.() ?? active.value, () => options.preferenceVersion?.()], async () => {
    nextGeneration.invalidate(); nextRequests.cancel(); nextItem.value = null; preparing = undefined
    if (!active.value || !(options.playing?.() ?? active.value) || series.value || !detail.value) return
    const token = nextGeneration.begin()
    // Only the immediate next title owns a prepared detail; no hidden player
    // or unbounded queue is created. The same choice is consumed by step().
    const timer = setTimeout(() => { if (nextGeneration.isCurrent(token) && !selecting.value) { nextGeneration.invalidate(); nextRequests.cancel(); preparing=undefined } }, 15000)
    try {
      let batch = items.value, index = adjacentIndex(batch, 1), remote: Remote | undefined
      if (!batch[index]) {
        const exclude = batch.filter(item => (item.source_key || source.value) === playbackSource.value).map(item => item.vod_id!).filter(Boolean)
        const rows = await nextRequests.run(() => GetShortDramaRecommendations(playbackSource.value, exclude))
        if (!nextGeneration.isCurrent(token)) return
        let extra = randomBatch(rows.map(item => ({ ...item, source_key: playbackSource.value })))
        if (!extra.length) {
          const pageNumber = remoteHasMore ? remotePage + 1 : 1
          const page = await nextRequests.run(() => GetShortDramaPage(source.value, pageNumber, '', remoteSource, remoteCategory))
          if (!nextGeneration.isCurrent(token)) return
          const excluded = new Set(exclude)
          extra = randomBatch(page.videos.filter(item => page.source_key !== playbackSource.value || !excluded.has(String(item.vod_id)))).slice(0, 5)
          remote = { source: page.source_key, category: page.category_id, page: pageNumber, hasMore: page.has_more }
        }
        if (!extra.length) return
        batch = [...batch.slice(-19), ...extra]; index = batch.length - extra.length
      }
      const item = batch[index]!
      const promise = readDetail(item, 0, nextRequests)
      preparing = { item, promise }
      const prepared = await promise
      if (nextGeneration.isCurrent(token)) nextItem.value = { batch, index, prepared, remote }
    } catch (cause) {
      const failure = normalizeApiError(cause)
      if (nextGeneration.isCurrent(token) && failure.code !== 'CANCELLED') void recordDiagnosticEvent('short_drama_next_failed', { code: failure.code })
    }
    finally { clearTimeout(timer); if(nextGeneration.isCurrent(token))preparing=undefined }
  }, { flush: 'post' })
  onScopeDispose(() => { cancelUpdate();invalidate(); nextGeneration.invalidate(); nextRequests.cancel() })
  return { items, selected, episodeIndex, video, episodes, episode, url, detail, loading, selecting, error, playbackSource, effectiveSource, knownEmpty, series, completed, canPrevious, canNext, previousNeighbor, nextNeighbor, nextMedia, refreshing, refresh, cancelRefresh, requestRefresh: () => refresh(true, true), open, selectEpisode, follow, discover, step, ended,
    markWatched:()=>{if(!series.value&&video.value?.vod_id)options.remember?.(playbackSource.value,String(video.value.vod_id))},
    prepareStep,
    cancelSelection,
    retry: () => retryBatch || !items.value.length ? refresh(true) : failedIndex !== undefined ? open(failedIndex,false,true,true) : open(selected.value, true) }
}
