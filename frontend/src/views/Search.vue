<script setup lang="ts">
import { sourceCapabilities } from './sources/videoRules'
import { isAndroidRuntime } from '../api/runtime'
import { CCZJ } from '../constants/cczj'
defineOptions({ name: 'Search' })
import { ref, onMounted, onUnmounted, onDeactivated, computed, watch, nextTick } from 'vue'
import { storeToRefs } from 'pinia'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { GetRecentHistory, GetVideoList, SearchSourceCatalog, SearchSourceRequest, ImportSourceVideos, normalizeApiError } from '../api/app'
import { onBackendEvent } from '../api/events'
import { useSourceStore } from '../stores/source'
import { useVideoStore } from '../stores/video'
import { useLayoutStore } from '../stores/layout'
import { useVideoList } from '../composables/useVideoList'
import { usePosterCacheStore } from '../stores/posterCache'
import VideoCard from '../components/VideoCard.vue'
import VirtualVideoGrid from '../components/VirtualVideoGrid.vue'
import RemoteImage from '../components/RemoteImage.vue'
import Icon from '../components/Icon.vue'
import { Button, Tag, Modal, Select as SelectDropdown, Spinner as LoadingSpinner, Empty as EmptyState } from '../components/ui'
import { getDetailPath } from '../utils'
import { readStorage, readStorageBoolean, removeStorage, writeStorage } from '../platform/storage'
import type { Video, HistoryItem } from '../types'
import { isMobileRuntime } from '../api/runtime'
import { useHoldToEdit } from '../mobile/useHoldToEdit'
import { useModeViewState } from '../modes/useModeViewState'
import { startupTask } from '../diagnostics/startup'
import { createRequestScope } from '../api/requestScope'
import { useViewActivity } from '../composables/useViewActivity'
import { createSceneSettledTask } from '../motion/sceneTasks'
import { useGeneration } from '../composables/useGeneration'

const { t } = useI18n()
const mobile = isMobileRuntime()
const route = useRoute()
const router = useRouter()
const sourceStore = useSourceStore()
const videoStore = useVideoStore()
const posterCache = usePosterCacheStore()
// 本页自己的列表状态：与首页各自独立，互不覆盖结果与翻页游标。
const list = useVideoList({ onDeleted })

const sourceOptions = computed(() =>
  sourceStore.sources
    .filter((s) => s.source_key && s.source_key.length > 0)
    .map((s) => ({ value: String(s.source_key), label: s.name })),
)

const currentSearchSource = ref('')
const keyword = ref('')
const SEARCH_HISTORY_LIMIT = 10
function readSearchHistory(): string[] {
  const stored = readStorage<unknown>(CCZJ.Settings.searchHistory, [])
  if (!Array.isArray(stored)) return []
  const unique = new Set<string>()
  for (const value of stored) {
    if (typeof value !== 'string') continue
    const term = value.trim()
    if (term) unique.add(term)
    if (unique.size === SEARCH_HISTORY_LIMIT) break
  }
  const entries = Array.from(unique)
  if (entries.length !== stored.length || entries.some((term, index) => term !== stored[index])) {
    writeStorage(CCZJ.Settings.searchHistory, entries)
  }
  return entries
}

const searchHistory = ref(readSearchHistory())
const historyTerms = ref<HTMLElement>()
const historyExpanded = ref(false)
const foldedHistoryCount = ref(SEARCH_HISTORY_LIMIT)
const historyMoreNeedsRow = ref(false)
const historyHasMore = computed(() => foldedHistoryCount.value < searchHistory.value.length)
const hideHistoryTerm = (index: number) => !historyExpanded.value && index >= foldedHistoryCount.value
const editingHistoryTerm=ref('')
const { editing: managingHistory, finish: finishHistoryManagement, vHoldToEdit } = useHoldToEdit(mobile,undefined,()=>{editingHistoryTerm.value=''}, {dismissOnOutside:true,onEnter:element=>{editingHistoryTerm.value=element.dataset.historyTerm||''}})
const preferRemote = ref(readStorageBoolean(CCZJ.Settings.sourceSearchMode))
const remoteAvailable = computed(()=>sourceCapabilities(sourceStore.sources.find(s=>s.source_key===currentSearchSource.value)?.strategy_config).search)
const sourceSearchMode = computed(()=>remoteAvailable.value && preferRemote.value)
const hasKeyword = computed(() => keyword.value.trim().length > 0)
let searchPageWasDeactivated = false
// Mount assigns currentSearchSource from the stored/URL source; the watcher below
// is for user-driven switches, so that initial assignment must not fire it too.
let suppressSourceWatch = false

// videoStore.refreshTrigger 快照，用于判断返回本页时是否需要重搜
let lastSearchRefreshTrigger = 0

function clearSearchResults(): void {
  list.reset()
}

// 是否进行过搜索
const hasSearched = ref(false)
useModeViewState('video','search',{keyword,currentSearchSource,hasSearched})

// 推荐相关
const recommendLoading = ref(false)

// 推荐项：区分历史来源和视频来源，以便用不同方式解析名称/封面
interface RecommendItem {
  vod_id: string
  vod_name?: string
  vod_pic?: string
  source_key: string
  isHistory?: boolean
  // 对应的 history 项（如果来自历史记录）
  history?: HistoryItem
  // 对应的 video 对象（如果来自 GetVideoList）
  video?: Video
}

interface RecommendGroup {
  typeName: string
  items: RecommendItem[]
}

const recommendGroups = ref<RecommendGroup[]>([])
const loadingRecommend = ref<Set<string>>(new Set())
const recommendationRequests = createRequestScope()
const recommendationGeneration = useGeneration()
let recommendationSource = ''
let posterReads: AbortController | undefined
let resumeRecommendations = false
function cancelRecommendations():void {
  posterReads?.abort()
  recommendationGeneration.invalidate()
  recommendationRequests.cancel()
  loadingRecommend.value.clear()
  recommendLoading.value=false
}

// 列数与密度走 layout store：这一页在 KeepAlive 下不会重挂，跟着同一份状态
// 才能在设置页改完立刻看见。
const layoutStore = useLayoutStore()
const { gridStyle } = storeToRefs(layoutStore)

onMounted(async () => {
 await startupTask('first_screen',async()=>{
  suppressSourceWatch = true
  await Promise.all([layoutStore.load(),sourceStore.loadSources()])

  if(!sourceStore.sources.some(source=>String(source.source_key)===currentSearchSource.value))currentSearchSource.value = sourceStore.currentSourceKey

  // 从 URL 查询参数读取来源与关键词（用于标签跳转搜索）
  const urlSource = route.query.source
  if (urlSource && typeof urlSource === 'string' && urlSource) {
    const exists = sourceStore.sources.find(s => String(s.source_key) === urlSource)
    if (exists) currentSearchSource.value = urlSource
  }

  const urlKw = route.query.keyword
  if (urlKw && typeof urlKw === 'string' && urlKw.trim()) {
    keyword.value = urlKw.trim()
    await nextTick()
    if (currentSearchSource.value) {
      await doSearch()
    }
  } else if (hasSearched.value&&keyword.value.trim()&&currentSearchSource.value) {
    await doSearch()
  } else if (currentSearchSource.value) {
    await loadRecommendations()
  }
  // Release after the pre-flush watcher jobs from the assignments above have run.
  await nextTick()
  suppressSourceWatch = false
 })
})

watch(
  () => currentSearchSource.value,
  async (key) => {
    if (suppressSourceWatch) return
    clearSourceResults()
    clearSearchResults()
    hasSearched.value = false
    if (key && searchViewActive.value) {
      await loadRecommendations()
    }
  }
)

// The page is kept alive across navigation. Only re-run the search when the
// catalog's visibility rules actually changed (toggled in the type-management
// view) or data was refreshed — otherwise keep the cached result list so
// returning to this tab does not re-hit the remote API and drop scroll state.
const searchViewActive=useViewActivity(()=>router.currentRoute.value.path==='/search','committed')
watch([sourceOptions, () => sourceStore.currentSourceKey], ([options, defaultKey]) => {
  if (!suppressSourceWatch && !options.some(option => option.value === currentSearchSource.value)) {
    currentSearchSource.value = options.some(option => option.value === defaultKey) ? defaultKey : ''
  }
})
const historyVisible = useViewActivity()
watch([historyTerms, searchHistory, historyVisible], ([host, , visible], _previous, cleanup) => {
  if (!host || !visible) return
  const chips = Array.from(host.querySelectorAll<HTMLElement>('[data-history-entry]'))
  const more = host.querySelector<HTMLElement>('[data-history-more-size]')
  if (!more) return
  const container = host
  const button = more

  function measure(): void {
    const width = container.getBoundingClientRect().width
    if (width <= 0) return
    const gap = Number.parseFloat(getComputedStyle(container).columnGap) || 0
    const moreWidth = button.getBoundingClientRect().width
    let row = 1
    let rowWidth = 0
    let fitWithMore = 0
    let moreWouldStayOnFirstRow = false

    for (const [index, chip] of chips.entries()) {
      const chipWidth = chip.getBoundingClientRect().width
      if (rowWidth && rowWidth + gap + chipWidth > width + 0.01) {
        row++
        rowWidth = 0
      }
      if (row > 2) {
        foldedHistoryCount.value = fitWithMore
        historyMoreNeedsRow.value = moreWouldStayOnFirstRow
        return
      }
      rowWidth += (rowWidth ? gap : 0) + chipWidth
      const moreFits = rowWidth + gap + moreWidth <= width + 0.01
      if (row === 1 || moreFits) {
        fitWithMore = index + 1
        moreWouldStayOnFirstRow = row === 1 && moreFits
      }
    }
    foldedHistoryCount.value = chips.length
    historyExpanded.value = false
  }

  measure()
  const observer = new ResizeObserver(measure)
  observer.observe(host)
  chips.forEach(chip => observer.observe(chip))
  observer.observe(more)
  cleanup(() => observer.disconnect())
}, { flush: 'post' })

const returnRefresh=createSceneSettledTask(()=>searchViewActive.value)
watch(searchViewActive, active => {
  if (!active) {
    resumeRecommendations = recommendLoading.value || loadingRecommend.value.size > 0
    cancelRecommendations()
  } else if (searchPageWasDeactivated || resumeRecommendations) {
    void returnRefresh.schedule(refreshOnReturn)
  }
})
async function refreshOnReturn():Promise<void> {
  if (!searchPageWasDeactivated && !resumeRecommendations) return
  resumeRecommendations = false
  searchPageWasDeactivated = false
  if (sourceSearchInterrupted) {
    sourceSearchInterrupted = false
    await retrySourceSearch()
    return
  }
  if (!currentSearchSource.value) return
  if (keyword.value.trim() && hasSearched.value) {
    if (list.interrupted || videoStore.refreshTrigger !== lastSearchRefreshTrigger) doSearch()
  } else {
    await loadRecommendations()
  }
}

onDeactivated(() => {
  searchPageWasDeactivated = true
  returnRefresh.cancel()
  cancelRecommendations()
  sourceSearchInterrupted = sourceSearching.value
  cancelSourceSearch()
  finishHistoryManagement()
})

watch(() => keyword.value.trim(), (value) => {
  clearSourceResults()
  if (value) return
  clearSearchResults()
  hasSearched.value = false
}, { flush: 'sync' })

// 删除通知：列表本身（videos / localVideos / total）由 useVideoList 按自己的
// sourceKey 移除，这里只清理本页派生出来的结构。通知跨源也会到，先按当前源过滤。
function onDeleted(vodId: string, sourceKey: string): void {
  if (sourceKey !== currentSearchSource.value) return
  // 源站搜索结果
  const si = sourceSearchBatch.value.findIndex(v => String(v.vod_id) === vodId)
  if (si >= 0) {
    sourceSearchBatch.value = sourceSearchBatch.value.filter((_, index) => index !== si)
    const selected = new Set(selectedSourceVodIds.value)
    selected.delete(vodId)
    selectedSourceVodIds.value = selected
  }
  if (sourceSearchLimited.value && searchViewActive.value) void loadSourceCatalogPage(true)
  // 推荐分组
  for (const g of recommendGroups.value) {
    const gi = g.items.findIndex(i => String(i.vod_id) === vodId)
    if (gi >= 0) g.items.splice(gi, 1)
  }
}

async function loadRecommendations(): Promise<void> {
  const sourceKey=currentSearchSource.value
  if (!sourceKey) return
  if (!searchViewActive.value) { resumeRecommendations = true; return }
  resumeRecommendations = false
  cancelRecommendations()
  const generation=recommendationGeneration.begin()
  // Revalidate in place, like Home. Replacing the list with a spinner destroys
  // its nodes and replays every card's entrance on each cached-route return.
  if(recommendationSource!==sourceKey)recommendGroups.value=[]
  recommendationSource=sourceKey
  recommendLoading.value = true

  try {
    const history = (await recommendationRequests.run(()=>GetRecentHistory(30))) as HistoryItem[] | null | undefined
    if(!recommendationGeneration.isCurrent(generation))return
    const sameSourceHistory = Array.isArray(history)
      ? history.filter(h => h.source_key === sourceKey)
      : []

    // 尝试获取最新视频（用于"猜你喜欢"）
    let freshVideos: Video[] = []
    try {
      const resp = (await recommendationRequests.run(()=>GetVideoList({
        short_drama: false,
        source_key: sourceKey,
        type_id: '0',
        year: '',
        area: '',
        keyword: '',
        page: 1,
        page_size: 12,
        sort: '',
        recent_days: 0,
        cursor: '',
      }))) as { videos: Video[]; total: number }
      freshVideos = Array.isArray(resp?.videos) ? resp.videos : []
    } catch {
      // 忽略
    }
    if(!recommendationGeneration.isCurrent(generation))return

    // 构建分组
    const groups: RecommendGroup[] = []

    if (sameSourceHistory.length > 0) {
      // 按整部去重，只保留最近观看的那一集
      const seenVod = new Set<string>()
      const dedupedHistory: HistoryItem[] = []
      for (const h of sameSourceHistory) {
        const id = String(h.vod_id ?? '')
        if (!id || seenVod.has(id)) continue
        seenVod.add(id)
        dedupedHistory.push(h)
        if (dedupedHistory.length >= 6) break
      }
      // 把历史记录转换为推荐项（优先用缓存补齐名称/封面）
      const historyItems: RecommendItem[] = dedupedHistory
        .map(h => {
          const cached = posterCache.get(h.source_key, h.vod_id)
          return {
            vod_id: h.vod_id,
            vod_name: h.vod_name || cached?.vod_name,
            vod_pic: h.vod_pic || cached?.vod_pic,
            source_key: h.source_key,
            isHistory: true,
            history: h,
          }
        })
      groups.push({ typeName: t('home.continueWatching'), items: historyItems })

      // 过滤掉已看过的视频作为"猜你喜欢"
      const seenIds = new Set(sameSourceHistory.map(h => h.vod_id))
      const unknownVideos = freshVideos.filter(v => !seenIds.has(String(v.vod_id)))
      if (unknownVideos.length > 0) {
        groups.push({
          typeName: t('home.recommended'),
          items: unknownVideos.slice(0, 6).map(v => ({
            vod_id: String(v.vod_id || ''),
            vod_name: v.vod_name,
            vod_pic: v.vod_pic,
            source_key: sourceKey,
            video: v,
          })),
        })
      }
    } else {
      // 没有历史记录：只显示最新上线
      groups.push({
        typeName: t('home.latest'),
        items: freshVideos.slice(0, 12).map(v => ({
          vod_id: String(v.vod_id || ''),
          vod_name: v.vod_name,
          vod_pic: v.vod_pic,
          source_key: sourceKey,
          video: v,
        })),
      })
    }

    recommendGroups.value = groups

    // 异步补充历史项的名称/封面（如果缺失）
    void hydrateHistoryRecommendations(generation)
  } catch {
    // 忽略
  } finally {
    if(recommendationGeneration.isCurrent(generation))recommendLoading.value = false
  }
}

/**
 * 异步补充历史推荐项缺失的名称/封面（通过 GetVideoDetail + 缓存）
 */
async function hydrateHistoryRecommendations(generation: number): Promise<void> {
  const toLoad: RecommendItem[] = []
  for (const g of recommendGroups.value) {
    for (const item of g.items) {
      if (!item.isHistory) continue
      if (item.vod_name && item.vod_pic) continue
      const key = `${item.source_key}:${item.vod_id}`
      if (loadingRecommend.value.has(key)) continue
      toLoad.push(item)
    }
  }
  if (toLoad.length === 0) return

  const owner = posterReads = new AbortController()
  await Promise.all(toLoad.map(async (item) => {
    const key = `${item.source_key}:${item.vod_id}`
    loadingRecommend.value.add(key)
    try {
      const entry = await posterCache.ensureLoaded(item.source_key, item.vod_id, item, owner.signal)
      if (entry && recommendationGeneration.isCurrent(generation)) {
        if (!item.vod_name && entry.vod_name) item.vod_name = entry.vod_name
        if (!item.vod_pic && entry.vod_pic) item.vod_pic = entry.vod_pic
      }
    } catch {
      // 忽略
    } finally {
      if (recommendationGeneration.isCurrent(generation)) loadingRecommend.value.delete(key)
    }
  }))
}

function resolveName(item: RecommendItem): string {
  if (item.vod_name) return item.vod_name
  if (item.video?.vod_name) return item.video.vod_name
  if (item.isHistory && item.history?.vod_name) return item.history.vod_name
  const cached = posterCache.get(item.source_key, item.vod_id)
  return cached?.vod_name || t('search.video')
}

function resolvePic(item: RecommendItem): string {
  if (item.vod_pic) return item.vod_pic
  if (item.video?.vod_pic) return item.video.vod_pic
  const cached = posterCache.get(item.source_key, item.vod_id)
  return cached?.vod_pic || ''
}

function isPicLoading(item: RecommendItem): boolean {
  const key = `${item.source_key}:${item.vod_id}`
  return loadingRecommend.value.has(key)
}

const searchCurrentPage = ref(1)
const searchTotalPages = computed(() => list.searchPageCount)
const searchPageRange = computed(() => {
  const total = searchTotalPages.value
  const cur = searchCurrentPage.value
  const pages: number[] = []
  const delta = 2
  const start = Math.max(1, cur - delta)
  const end = Math.min(total, cur + delta)
  // -1/-2 keep the two ellipses distinguishable: both pushed into one list would
  // collide as v-for keys whenever the range has a leading and a trailing gap.
  if (start > 1) { pages.push(1); if (start > 2) pages.push(-1) }
  for (let i = start; i <= end; i++) pages.push(i)
  if (end < total) { if (end < total - 1) pages.push(-2); pages.push(total) }
  return pages
})

function goSearchPage(p: number): void {
  if (p < 1 || p > searchTotalPages.value || p === searchCurrentPage.value) return
  searchCurrentPage.value = p
  list.search(currentSearchSource.value!, keyword.value.trim(), p)
}

watch(remoteAvailable,available=>{
  if(available||!hasSourceSearched.value)return
  clearSourceResults()
  if(searchViewActive.value&&keyword.value.trim())void doSearch()
})
function toggleSourceSearchMode(): void {
  if(!remoteAvailable.value)return
  preferRemote.value = !preferRemote.value
  writeStorage(CCZJ.Settings.sourceSearchMode, sourceSearchMode.value)
  const repeat = hasSearched.value || hasSourceSearched.value
  hasSearched.value = false
  clearSearchResults()
  clearSourceResults()
  if (repeat && hasKeyword.value) void doSearch()
}

async function doSearch(): Promise<void> {
  const kw = keyword.value.trim()
  if (!kw || !currentSearchSource.value) {
    hasSearched.value = false
    return
  }
  finishHistoryManagement()
  historyExpanded.value = false
  if (searchHistory.value[0] !== kw) {
    searchHistory.value = [kw, ...searchHistory.value.filter(term => term !== kw)].slice(0, SEARCH_HISTORY_LIMIT)
    writeStorage(CCZJ.Settings.searchHistory, searchHistory.value)
  }
  hasSearched.value = true
  lastSearchRefreshTrigger = videoStore.refreshTrigger
  searchCurrentPage.value = 1
  clearSourceResults()
  if (sourceSearchMode.value) {
    clearSearchResults()
    await doSourceSearch(1)
  } else {
    list.reset()
    await list.search(currentSearchSource.value, kw)
  }
}

function goDetail(item: RecommendItem): void {
  posterCache.recordClick(item.source_key, item.vod_id)
  router.push(getDetailPath(item.source_key, { vod_id: item.vod_id }))
}

/** 历史标签点击/回车/空格共用：模板里重复三段内联赋值不利于键盘与鼠标行为一致 */
function applyHistoryKeyword(h: string): void {
  keyword.value = h
  doSearch()
}

function goDetailVideo(v: Video): void {
  router.push(getDetailPath(currentSearchSource.value, v))
}

function loadMore(): void {
  if (
    currentSearchSource.value &&
    list.videos.length < list.total
  ) {
    list.search(
      currentSearchSource.value,
      keyword.value.trim(),
      list.page + 1
    )
  }
}

function clearHistory(): void {
  searchHistory.value = []
  historyExpanded.value = false
  removeStorage(CCZJ.Settings.searchHistory)
}

function removeHistoryItem(kw: string): void {
  searchHistory.value = searchHistory.value.filter(term => term !== kw)
  if (searchHistory.value.length > 0) {
    writeStorage(CCZJ.Settings.searchHistory, searchHistory.value)
  } else {
    removeStorage(CCZJ.Settings.searchHistory)
  }
}

// ========= 源站搜索（当站内无结果时，直接调用源站 API） =========
// 结果不入库，仅展示；用户可勾选视频后一键入库
const sourceSearching = ref(false)
const sourceSearchBatch = ref<Video[]>([])
const sourceCatalogPage = ref<Video[]>([])
const sourceCatalogTotal = ref(0)
const sourceSearchLimited = ref(false)
const sourceSearchFiltered = ref(0)
const sourceSearchError = ref(false)
const sourceSearchPage = ref(1)
const sourceRemotePageCount = ref(1)
const SOURCE_PAGE_SIZE = 20
const sourceRemotePageSize = ref(SOURCE_PAGE_SIZE)
const sourceResultsHeader = ref<HTMLDivElement>()
const sourceSearchTotal = computed(() => sourceSearchBatch.value.length + sourceCatalogTotal.value)
const sourceSearchPageCount = computed(() => sourceSearchLimited.value
  ? Math.max(1, Math.ceil(sourceSearchTotal.value / SOURCE_PAGE_SIZE))
  : sourceRemotePageCount.value)
const sourceSearchResults = computed(() => {
  if (!sourceSearchLimited.value) return sourceSearchBatch.value
  const offset = (sourceSearchPage.value - 1) * SOURCE_PAGE_SIZE
  return [...sourceSearchBatch.value.slice(offset, offset + SOURCE_PAGE_SIZE), ...sourceCatalogPage.value]
})
const hasSourceSearched = ref(false)

// 用户挑选的源站视频（vod_id 集合）
const selectedSourceVodIds = ref<Set<string>>(new Set())
// 已入库的 vod_id 集合（用于在卡片上标记"已入库"状态）
const importedSourceVodIds = ref<Set<string>>(new Set())

// 入库中状态 & 消息
const importing = ref(false)
const importMessage = ref<{ type: 'success' | 'error' | ''; text: string }>({ type: '', text: '' })
let importMessageTimer: ReturnType<typeof setTimeout> | null = null

// 搜索进度状态
const progressLabels = {
  preparing: 'search.preparingSourceSearch',
  fetching_list: 'search.fetchingList',
  matching_titles: 'search.matchingTitles',
  fetching_details: 'search.fetchingDetails',
  filtering_results: 'search.filteringResults',
  checking_catalog: 'search.checkingCatalog',
  searching_catalog: 'search.searchingCatalog',
} as const
type SearchStage = keyof typeof progressLabels
const searchProgress = ref<{ stage: SearchStage; current: number; total: number }>({ stage: 'preparing', current: 0, total: 0 })
let searchProgressListener: (() => void) | null = null
let sourceSearchGeneration = 0
let sourceSearchRequest: ReturnType<typeof SearchSourceRequest> | null = null
let sourceCatalogRequest: ReturnType<typeof SearchSourceCatalog> | null = null
let sourceSearchRequestId = '', sourceSearchInterrupted = false

function cancelSourceSearch(): void {
  sourceSearchGeneration++; sourceSearchRequestId = ''
  void sourceSearchRequest?.cancel(); sourceSearchRequest = null
  void sourceCatalogRequest?.cancel(); sourceCatalogRequest = null
  sourceSearching.value = false
}

onMounted(() => {
  searchProgressListener = onBackendEvent('search:progress', (data) => {
    if (!sourceSearchRequestId || data?.requestId !== sourceSearchRequestId || !data.stage || !Object.hasOwn(progressLabels, data.stage)) return
    searchProgress.value = {
      stage: data.stage as SearchStage,
      current: data.current ?? 0,
      total: data.total ?? 0,
    }
  })
})

onUnmounted(() => {
  cancelRecommendations()
  cancelSourceSearch()
  if (searchProgressListener) {
    searchProgressListener()
    searchProgressListener = null
  }
  if (importMessageTimer) {
    clearTimeout(importMessageTimer)
    importMessageTimer = null
  }
})

// 计算分页页码范围（用于分页控件展示）
const sourceSearchPageRange = computed(() => {
  const total = sourceSearchPageCount.value
  const cur = sourceSearchPage.value
  const pages: number[] = []
  if (total <= 1) return pages
  const delta = 2
  const start = Math.max(1, cur - delta)
  const end = Math.min(total, cur + delta)
  if (start > 1) { pages.push(1); if (start > 2) pages.push(-1) }
  for (let i = start; i <= end; i++) pages.push(i)
  if (end < total) { if (end < total - 1) pages.push(-2); pages.push(total) }
  return pages
})

// 当前页是否全选
const selectableSourceResults = computed(() => sourceSearchResults.value.filter(v => !v.in_catalog && !isVideoImported(v.vod_id)))
const isAllCurrentPageSelected = computed(() => {
  return selectableSourceResults.value.length > 0 && selectableSourceResults.value.every(v => selectedSourceVodIds.value.has(String(v.vod_id ?? '')))
})

async function doSourceSearch(page: number = 1): Promise<void> {
  const kw = keyword.value.trim()
  if (!kw || !currentSearchSource.value || !remoteAvailable.value) return
  const sourceKey = currentSearchSource.value
  cancelSourceSearch()
  const generation = ++sourceSearchGeneration
  const requestId = `${Date.now().toString(36)}-${generation}`
  sourceSearchRequestId = requestId
  clearSearchResults()
  sourceSearching.value = true
  sourceSearchError.value = false
  sourceSearchLimited.value = false
  sourceSearchFiltered.value = 0
  sourceRemotePageCount.value = 1
  hasSourceSearched.value = true
  // 切换到新搜索或新页时清空当前结果
  sourceSearchBatch.value = []
  sourceCatalogPage.value = []
  sourceCatalogTotal.value = 0
  selectedSourceVodIds.value = new Set()
  importedSourceVodIds.value = new Set()
  sourceSearchPage.value = page
  importMessage.value = { type: '', text: '' }
  searchProgress.value = { stage: 'preparing', current: 0, total: 0 }
  try {
    const pageSize = page === 1 ? SOURCE_PAGE_SIZE : sourceRemotePageSize.value
    const request = SearchSourceRequest(sourceKey, kw, page, pageSize, requestId)
    sourceSearchRequest = request
    const resp = (await request) as any
    if (generation !== sourceSearchGeneration || keyword.value.trim() !== kw || currentSearchSource.value !== sourceKey) return
    sourceSearchLimited.value = resp?.limited === true
    sourceSearchFiltered.value = resp?.filtered_count ?? 0
    sourceRemotePageCount.value = Math.max(1, resp?.page_count ?? 0)
    if (resp?.page_size > 0) sourceRemotePageSize.value = resp.page_size
    if (Array.isArray(resp?.videos)) {
      const remoteVideos = resp.videos as Video[]
      sourceSearchBatch.value = remoteVideos
      // 后端已按本地目录标注 in_catalog，回填后跨会话也能显示"已入库"
      markImported(remoteVideos.filter(v => v.in_catalog).map(v => String(v.vod_id ?? '')).filter(Boolean))
    }
  } catch (e) {
    if (generation === sourceSearchGeneration && normalizeApiError(e).code !== 'CANCELLED') {
      sourceSearchError.value = true
    }
  } finally {
    if (generation === sourceSearchGeneration) {
      sourceSearchRequest = null; sourceSearchRequestId = ''
      if (!sourceSearchLimited.value) sourceSearching.value = false
    }
  }
  if (generation === sourceSearchGeneration && sourceSearchLimited.value) await loadSourceCatalogPage(true)
}

async function loadSourceCatalogPage(refreshCount = false): Promise<void> {
  const sourceKey = currentSearchSource.value
  const kw = keyword.value.trim()
  const generation = sourceSearchGeneration
  if (!sourceKey || !kw || !sourceSearchLimited.value) return
  void sourceCatalogRequest?.cancel()
  sourceCatalogRequest = null
  sourceCatalogPage.value = []
  sourceSearchError.value = false
  const start = (sourceSearchPage.value - 1) * SOURCE_PAGE_SIZE
  const candidateCount = sourceSearchBatch.value.length
  const offset = Math.max(0, start - candidateCount)
  const localSize = SOURCE_PAGE_SIZE - Math.min(SOURCE_PAGE_SIZE, Math.max(0, candidateCount - start))
  if (!refreshCount && (localSize === 0 || offset >= sourceCatalogTotal.value)) {
    sourceSearching.value = false
    return
  }
  const excluded = sourceSearchBatch.value.map(video => String(video.vod_id ?? '')).filter(Boolean)
  sourceSearching.value = true
  searchProgress.value = { stage: 'searching_catalog', current: 0, total: 0 }
  const request = SearchSourceCatalog(sourceKey, kw, excluded, offset, localSize)
  sourceCatalogRequest = request
  try {
    const response = await request
    if (sourceCatalogRequest !== request || generation !== sourceSearchGeneration) return
    sourceCatalogTotal.value = response?.total ?? 0
    if (sourceSearchPage.value > sourceSearchPageCount.value) {
      sourceSearchPage.value = sourceSearchPageCount.value
      selectedSourceVodIds.value = new Set()
      await loadSourceCatalogPage()
      return
    }
    sourceCatalogPage.value = Array.isArray(response?.videos) ? response.videos as Video[] : []
  } catch (error) {
    if (sourceCatalogRequest === request && normalizeApiError(error).code !== 'CANCELLED') sourceSearchError.value = true
  } finally {
    if (sourceCatalogRequest === request) {
      sourceCatalogRequest = null
      sourceSearching.value = false
    }
  }
}

function retrySourceSearch(): Promise<void> {
  return sourceSearchLimited.value ? loadSourceCatalogPage(true) : doSourceSearch(sourceSearchPage.value)
}

async function goSourceSearchPage(p: number): Promise<void> {
  if (importing.value || p < 1 || p > sourceSearchPageCount.value || p === sourceSearchPage.value) return
  if (sourceSearchLimited.value) {
    sourceSearchPage.value = p
    selectedSourceVodIds.value = new Set()
    importMessage.value = { type: '', text: '' }
    await loadSourceCatalogPage()
  } else {
    await doSourceSearch(p)
  }
  await nextTick()
  if (searchViewActive.value) sourceResultsHeader.value?.scrollIntoView({ block: 'nearest' })
}

function toggleSelectVideo(vodId: string | number | undefined): void {
  const id = String(vodId ?? '')
  if (!id) return
  const newSet = new Set(selectedSourceVodIds.value)
  if (newSet.has(id)) newSet.delete(id)
  else newSet.add(id)
  selectedSourceVodIds.value = newSet
}

function isVideoSelected(vodId: string | number | undefined): boolean {
  return selectedSourceVodIds.value.has(String(vodId ?? ''))
}

function isVideoImported(vodId: string | number | undefined): boolean {
  const id = String(vodId ?? '')
  return importedSourceVodIds.value.has(id) || sourceCatalogPage.value.some(video => String(video.vod_id) === id)
}

// 标记一批 vod_id 为已入库：既服务于后端 in_catalog 回填，也服务于本地导入成功
function markImported(ids: string[]): void {
  if (ids.length === 0) return
  const next = new Set(importedSourceVodIds.value)
  for (const id of ids) next.add(id)
  importedSourceVodIds.value = next
}

function toggleSelectAllCurrentPage(): void {
  if (isAllCurrentPageSelected.value) {
    // 取消全选当前页（不影响已入库的）
    const newSet = new Set(selectedSourceVodIds.value)
    for (const v of sourceSearchResults.value) {
      newSet.delete(String(v.vod_id ?? ''))
    }
    selectedSourceVodIds.value = newSet
  } else {
    // 全选当前页（跳过已入库的）
    const newSet = new Set(selectedSourceVodIds.value)
    for (const v of sourceSearchResults.value) {
      const id = String(v.vod_id ?? '')
      if (id && !isVideoImported(id)) {
        newSet.add(id)
      }
    }
    selectedSourceVodIds.value = newSet
  }
}

function clearSourceResults(): void {
  cancelSourceSearch()
  sourceSearchInterrupted = false
  sourceSearchBatch.value = []
  sourceCatalogPage.value = []
  sourceCatalogTotal.value = 0
  sourceSearchError.value = false
  sourceSearchLimited.value = false
  sourceSearchFiltered.value = 0
  sourceSearchPage.value = 1
  sourceRemotePageCount.value = 1
  sourceRemotePageSize.value = SOURCE_PAGE_SIZE
  hasSourceSearched.value = false
  selectedSourceVodIds.value = new Set()
  importedSourceVodIds.value = new Set()
  importMessage.value = { type: '', text: '' }
}

// 一键入库当前页所有视频
async function importCurrentPage(): Promise<void> {
  if (importing.value) return
  // 仅入库未入库的视频
  const toImport = sourceSearchResults.value.filter(v =>
    !isVideoImported(v.vod_id)
  )
  if (toImport.length === 0) {
    showImportMessage('info', t('search.alreadyImportedAll'))
    return
  }
  await doImport(toImport)
}

// 入库用户挑选的视频
async function importSelected(): Promise<void> {
  if (importing.value || selectedSourceVodIds.value.size === 0) return
  const selected = sourceSearchResults.value.filter(v => {
    const id = String(v.vod_id ?? '')
    return id && selectedSourceVodIds.value.has(id) && !isVideoImported(id)
  })
  if (selected.length === 0) {
    showImportMessage('info', t('search.alreadyImportedAll'))
    return
  }
  await doImport(selected)
}

async function doImport(videos: Video[]): Promise<void> {
  const sourceKey = currentSearchSource.value
  const batch = sourceSearchBatch.value
  if (!sourceKey || videos.length === 0) return
  importing.value = true
  importMessage.value = { type: '', text: '' }
  try {
    // 使用 any 绕过前端 Video 类型与绑定生成 Video 类型之间的字段差异
    const count = (await ImportSourceVideos(sourceKey, videos as any)) as number
    if (currentSearchSource.value !== sourceKey || sourceSearchBatch.value !== batch) return
    // 标记已入库
    markImported(videos.map(v => String(v.vod_id ?? '')).filter(Boolean))
    // 清空选中（已入库的不需要再选）
    selectedSourceVodIds.value = new Set()
    showImportMessage('success', t('search.importSuccess', { count }))
  } catch (e: any) {
    if (currentSearchSource.value !== sourceKey || sourceSearchBatch.value !== batch) return
    const reason = normalizeApiError(e).message
    showImportMessage('error', reason ? `${t('search.importFailed')}: ${reason}` : t('search.importFailed'))
  } finally {
    importing.value = false
  }
}

function showImportMessage(type: 'success' | 'error' | 'info', text: string): void {
  // info 类型映射到 success 颜色（仅为提示）
  const msgType = type === 'info' ? 'success' : type
  importMessage.value = { type: msgType as 'success' | 'error', text }
  if (importMessageTimer) clearTimeout(importMessageTimer)
  importMessageTimer = setTimeout(() => {
    importMessage.value = { type: '', text: '' }
    importMessageTimer = null
  }, 3500)
}

// 源站搜索结果卡片点击：
// - 已入库 → 跳转详情
// - 未入库 → 切换选中状态
function onSourceVideoClick(v: Video): void {
  const id = String(v.vod_id ?? '')
  if (!id) return
  if (isVideoImported(id)) {
    router.push(getDetailPath(currentSearchSource.value, v))
  } else {
    toggleSelectVideo(id)
  }
}
</script>

<template>
  <div class="search-page" :class="{ 'cczj-mobile-search-selecting': mobile && selectedSourceVodIds.size > 0 }">
    <!-- 搜索栏 -->
    <form v-if="mobile" class="cczj-mobile-search-form" @submit.prevent="doSearch">
      <div class="cczj-mobile-search-field">
        <Icon name="search" :size="20" />
        <input v-model="keyword" type="search" enterkeyhint="search" :aria-label="t('search.search')" :placeholder="t('search.inputPlaceholder')" />
        <button v-if="keyword" type="button" :aria-label="t('search.clear')" @click="keyword = ''"><Icon name="close" :size="18" /></button>
        <button type="submit" class="cczj-mobile-search-submit">{{ t('search.search') }}</button>
      </div>
      <div class="cczj-mobile-search-scope">
        <SelectDropdown v-model="currentSearchSource" :options="sourceOptions" :disabled="sourceStore.sources.length === 0" :placeholder="t('search.selectSource')" />
        <button type="button" class="source-search-toggle" :class="{ 'cczj-bg-primary': sourceSearchMode }" :disabled="!remoteAvailable" :aria-pressed="sourceSearchMode" @click="toggleSourceSearchMode"><span class="checkbox-icon">{{ sourceSearchMode ? '✓' : '○' }}</span><span>{{ t(remoteAvailable?'search.sourceSearch':'rules.localOnly') }}</span></button>
      </div>
    </form>
    <div v-else class="search-bar cczj-flex cczj-gap-2 cczj-mb-4 cczj-p-2">
      <div class="source-picker cczj-relative cczj-flex cczj-items-center">
        <SelectDropdown
          v-model="currentSearchSource"
          :options="sourceOptions"
          :disabled="sourceStore.sources.length === 0"
          :placeholder="t('search.selectSource')"
        />
        <Icon name="source-switch" :size="14" class="pick-icon" />
      </div>

      <!-- 激活态描边由 scoped `.source-search-toggle.cczj-bg-primary`（var(--accent)）提供。 -->
      <button
        class="source-search-toggle cczj-flex cczj-items-center cczj-gap-1 cczj-px-2 cczj-py-1 cczj-border cczj-border-gray-300 cczj-rounded cczj-text-sm cczj-cursor-pointer cczj-transition-colors"
        :class="{ 'cczj-bg-primary cczj-text-white': sourceSearchMode }"
        :disabled="!remoteAvailable" :aria-pressed="sourceSearchMode"
        @click="toggleSourceSearchMode"
      >
        <span class="checkbox-icon">{{ sourceSearchMode ? '✓' : '○' }}</span>
        <span>{{ t(remoteAvailable?'search.sourceSearch':'rules.localOnly') }}</span>
      </button>

      <div class="input-wrap cczj-flex-1 cczj-relative cczj-flex cczj-items-center">
        <Icon name="search" :size="16" class="input-icon" />
        <input
          v-model="keyword"
          @keyup.enter="doSearch"
          :placeholder="t('search.inputPlaceholder')"
          class="search-input cczj-flex-1"
        />
        <Button
          v-if="keyword"
          variant="text"
          size="sm"
          icon
          class="clear-x"
          @click="keyword = ''"
          :aria-label="t('search.clear')"
        >
          <Icon name="close" :size="12" />
        </Button>
      </div>

      <Button variant="primary" @click="doSearch" class="cczj-flex cczj-items-center cczj-gap-1">
        <Icon name="search" :size="14" />
        <span>{{ t('search.search') }}</span>
      </Button>


    </div>

    <!-- 历史搜索 -->
    <section v-if="searchHistory.length > 0 && !hasSearched" :class="mobile ? 'cczj-mobile-search-history' : 'history-tags'" :data-cczj-history-editing="managingHistory || undefined">
      <div v-if="mobile" class="cczj-mobile-search-history-heading">
        <h2><Icon name="clock" :size="15" />{{ t('search.historySearch') }}</h2>
      </div>
      <span v-else class="history-label cczj-flex-shrink-0 cczj-whitespace-nowrap">
        <Icon name="clock" :size="12" />
        {{ t('search.historySearch') }}
      </span>
      <div ref="historyTerms" class="history-terms cczj-relative cczj-flex cczj-flex-wrap cczj-items-center cczj-min-w-0"
        :class="mobile ? 'cczj-mobile-search-history-terms' : 'cczj-flex-1 cczj-gap-2'">
        <template v-for="(term, index) in searchHistory" :key="term">
          <div v-if="mobile" v-hold-to-edit="!hideHistoryTerm(index)" :data-history-term="term" data-history-entry
            class="cczj-mobile-search-history-chip cczj-flex-shrink-0 cczj-max-w-full" :class="{ 'history-measure-only': hideHistoryTerm(index) }" :inert="hideHistoryTerm(index)">
            <button type="button" class="cczj-mobile-search-history-term" :title="term" @click="managingHistory ? finishHistoryManagement() : applyHistoryKeyword(term)">
              <span class="cczj-truncate">{{ term }}</span>
            </button>
            <button v-if="managingHistory && editingHistoryTerm === term" type="button" class="cczj-mobile-item-remove cczj-mobile-history-remove" data-cczj-remove :aria-label="`${t('search.deleteHistory')}: ${term}`" @click.stop="removeHistoryItem(term);finishHistoryManagement()"><Icon name="close" :size="10" /></button>
          </div>
          <div v-else class="tag-wrap cczj-flex-shrink-0 cczj-max-w-full cczj-gap-1" data-history-entry
            :class="{ 'history-measure-only': hideHistoryTerm(index) }" :inert="hideHistoryTerm(index)">
            <Tag class="tag-btn cczj-min-w-0" role="button" tabindex="0" :title="term"
              @click="applyHistoryKeyword(term)" @keydown.enter.prevent="applyHistoryKeyword(term)" @keydown.space.prevent="applyHistoryKeyword(term)">
              {{ term }}
            </Tag>
            <Button variant="text" size="sm" icon class="tag-remove cczj-flex-shrink-0" :aria-label="`${t('search.deleteHistory')}: ${term}`" @click.stop="removeHistoryItem(term)">
              <Icon name="close" :size="10" />
            </Button>
          </div>
        </template>
        <div v-if="historyHasMore" class="cczj-flex-shrink-0" :class="{ 'cczj-w-full': !historyExpanded && historyMoreNeedsRow }">
          <Button variant="text" :size="mobile ? 'md' : 'sm'" :aria-expanded="historyExpanded" @click="historyExpanded = !historyExpanded">
            {{ t(historyExpanded ? 'common.collapse' : 'common.more') }}
          </Button>
        </div>
        <Button data-history-more-size class="history-measure-only" variant="text" :size="mobile ? 'md' : 'sm'" inert aria-hidden="true">{{ t('common.more') }}</Button>
      </div>
      <Button v-if="!mobile" variant="text" size="sm" class="cczj-flex-shrink-0" @click="clearHistory">{{ t('search.clearAll') }}</Button>
    </section>

    <!-- ============ 推荐区域（未搜索时显示） ============ -->
    <section v-if="!hasSearched && (recommendGroups.length > 0 || recommendLoading)" class="recommend-section cczj-mb-4">
      <div class="recommend-header cczj-flex cczj-items-center cczj-gap-2 cczj-mb-3">
        <h3 class="cczj-flex cczj-items-center cczj-gap-2">
          <Icon name="play" :size="14" />
          <span>{{ t('search.recommendForYou') }}</span>
        </h3>
      </div>

      <div v-if="recommendLoading && recommendGroups.length === 0" class="recommend-loading cczj-text-center cczj-py-4">
        <LoadingSpinner size="sm" :label="t('search.loadingRecommendations')" />
      </div>

      <div v-else class="recommend-groups cczj-flex cczj-flex-col cczj-gap-4">
        <div v-for="(group, groupIdx) in recommendGroups" :key="group.typeName" class="recommend-group cczj-motion-reveal" :class="{ 'cczj-mobile-history-recommend': mobile && group.items.length > 0 && group.items.every(item => item.isHistory) }" :style="{ '--cczj-motion-delay': `${groupIdx * 100}ms` }">
          <div class="group-label-row cczj-flex cczj-items-center cczj-gap-2 cczj-mb-2">
            <span class="dot"></span>
            <span>{{ group.typeName }}</span>
          </div>
          <div class="recommend-row cczj-grid cczj-gap-3">
            <div
              v-for="(item, idx) in group.items"
              :key="`rec-${group.typeName}-${item.vod_id}-${idx}`"
              class="rec-card cczj-cursor-pointer cczj-rounded cczj-motion-reveal-scale"
              role="button"
              tabindex="0"
              @click="goDetail(item)"
              @keydown.enter.prevent="goDetail(item)"
              @keydown.space.prevent="goDetail(item)"
              :style="{ '--cczj-motion-delay': `${idx * 50}ms` }"
            >
              <div class="rec-poster cczj-relative cczj-rounded cczj-overflow-hidden">
                <RemoteImage :poster-thumbnail="isAndroidRuntime()"
                  v-if="resolvePic(item)"
                  :src="resolvePic(item)"
                  :alt="resolveName(item)"
                  loading="lazy"
                  class="cczj-w-full"
                />
                <div v-else-if="isPicLoading(item)" class="rec-poster-loading cczj-flex cczj-items-center cczj-justify-center">
                  <LoadingSpinner size="sm" />
                </div>
                <div v-else class="rec-poster-placeholder cczj-flex cczj-items-center cczj-justify-center">
                  <Icon name="film" :size="22" />
                </div>
                <div class="rec-overlay cczj-absolute cczj-inset-0 cczj-flex cczj-items-center cczj-justify-center">
                  <Icon name="play" :size="16" />
                </div>
              </div>
              <div class="rec-title cczj-truncate cczj-mt-1">{{ resolveName(item) }}</div>
              <span v-if="mobile && item.isHistory" class="cczj-mobile-continue-meta">{{ t('history.epProgress', { num: item.history?.ep_num || 1 }) }}</span>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- 搜索结果 -->
    <div v-if="hasKeyword && hasSearched && !sourceSearchMode && !hasSourceSearched && list.loading && list.videos.length === 0" class="cczj-text-center cczj-py-8">
      <LoadingSpinner :label="t('search.searching')" />
    </div>

    <div
      v-else-if="hasKeyword && hasSearched && !sourceSearchMode && !hasSourceSearched && list.videos.length > 0"
      class="search-results cczj-mb-4"
    >
      <div class="results-header cczj-flex cczj-items-center cczj-justify-between cczj-gap-2 cczj-mb-3">
        <span class="results-label cczj-flex cczj-items-center cczj-gap-1">
          <Icon name="search" :size="12" />
          {{ t('search.searchResults') }}
        </span>
        <span class="results-count cczj-text-sm cczj-text-muted">{{ t('search.totalItems', { count: list.total }) }}</span>
      </div>
      <VirtualVideoGrid class="video-grid cczj-grid" :style="gridStyle" :items="list.videos" :catalog-label="t('search.imported')" @select="goDetailVideo" />
    </div>

    <div
      v-if="hasKeyword && hasSearched && !sourceSearchMode && !hasSourceSearched && !list.loading && !list.error && searchTotalPages > 1"
      class="search-pagination cczj-flex cczj-items-center cczj-justify-center cczj-gap-2 cczj-my-4"
    >
      <button
        class="page-btn cczj-cursor-pointer cczj-rounded"
        :disabled="searchCurrentPage <= 1"
        @click="goSearchPage(searchCurrentPage - 1)"
      >
        <Icon name="back" :size="12" />
      </button>
      <template v-for="p in searchPageRange" :key="p">
        <span v-if="p < 0" class="page-ellipsis">…</span>
        <button
          v-else
          class="page-btn cczj-cursor-pointer cczj-rounded"
          :class="{ active: p === searchCurrentPage }"
          @click="goSearchPage(p)"
        >{{ p }}</button>
      </template>
      <button
        class="page-btn cczj-cursor-pointer cczj-rounded"
        :disabled="searchCurrentPage >= searchTotalPages"
        @click="goSearchPage(searchCurrentPage + 1)"
      >
        <Icon name="chevron-right" :size="12" />
      </button>
      <span class="page-info cczj-text-sm cczj-text-muted">{{ searchCurrentPage }} / {{ searchTotalPages }} {{ t('search.page') }} · {{ t('search.totalItems', { count: list.total }) }}</span>
    </div>

    <!-- 本地库补搜：源站关键词匹配不到、但本地目录标题包含关键词 -->
    <div
      v-if="hasKeyword && hasSearched && !sourceSearchMode && !hasSourceSearched && !list.loading && list.localVideos.length > 0"
      class="local-matches cczj-mb-4"
    >
      <div class="results-header cczj-flex cczj-items-center cczj-justify-between cczj-gap-2 cczj-mb-3">
        <span class="results-label cczj-flex cczj-items-center cczj-gap-1">
          <Icon name="database" :size="12" />
          {{ t('search.localMatches') }}
        </span>
        <span class="results-count cczj-text-sm cczj-text-muted">{{ t('search.totalItems', { count: list.localVideos.length }) }}</span>
      </div>
      <VirtualVideoGrid class="video-grid cczj-grid" :style="gridStyle" :items="list.localVideos" in-catalog :catalog-label="t('search.imported')" @select="goDetailVideo" />
    </div>

    <div v-if="hasKeyword && sourceSearching" class="search-progress-card cczj-flex cczj-items-center cczj-gap-5 cczj-mb-6" role="status">
      <LoadingSpinner inline size="sm" />
      <span>{{ t(progressLabels[searchProgress.stage]) }}</span>
      <span v-if="searchProgress.total > 0" class="cczj-text-muted">{{ searchProgress.current }} / {{ searchProgress.total }}</span>
    </div>

    <EmptyState v-if="hasKeyword && hasSourceSearched && !sourceSearching && sourceSearchError" :title="t('search.sourceSearchFailed')">
      <Button variant="primary" @click="retrySourceSearch">{{ t('common.retry') }}</Button>
    </EmptyState>

    <EmptyState v-if="hasKeyword && hasSearched && !sourceSearchMode && !hasSourceSearched && !list.loading && list.error" :title="t('errors.searchFailed')" :description="list.error">
      <Button variant="primary" @click="doSearch">{{ t('common.retry') }}</Button>
    </EmptyState>

    <div
      v-if="
        hasSearched &&
        !sourceSearchMode &&
        hasKeyword &&
        !list.loading &&
        !list.error &&
        list.videos.length === 0 &&
        list.localVideos.length === 0 &&
        sourceStore.currentSourceKey &&
        !sourceSearching &&
        !hasSourceSearched
      "
    >
      <EmptyState
        icon="🔍"
        :title="t('search.noResultsTitle')"
        :description="t('search.noResultsHint')"
      >
        <div class="source-search-wrap cczj-flex cczj-flex-col cczj-gap-3 cczj-items-center cczj-mt-4">
          <Button
            variant="primary"
            @click="doSourceSearch(1)"
            class="cczj-flex cczj-items-center cczj-gap-2"
          >
            <Icon name="search" :size="12" />
            <span>{{ t('search.searchFromSource', { keyword: keyword }) }}</span>
          </Button>
        </div>
      </EmptyState>
    </div>

    <div
      v-if="hasKeyword && hasSourceSearched && sourceSearchResults.length > 0"
      class="source-search-results cczj-mb-4"
    >
      <div ref="sourceResultsHeader" class="results-header source-search-header cczj-flex cczj-items-center cczj-justify-between cczj-gap-2 cczj-mb-3">
        <span class="results-label cczj-flex cczj-items-center cczj-gap-1">
          <Icon name="globe" :size="12" />
          {{ t('search.sourceSearchResults') }}
        </span>
        <span class="results-count cczj-text-sm cczj-text-muted">
          {{ sourceSearchLimited || sourceSearchPageCount <= 1
            ? t('search.totalItems', { count: sourceSearchTotal })
            : t('search.pageItems', { count: sourceSearchResults.length }) }}
        </span>
      </div>

      <!-- 操作工具栏：全选 / 入库按钮 / 已选计数 -->
      <div v-if="!mobile || selectedSourceVodIds.size > 0" class="source-toolbar cczj-flex cczj-items-center cczj-justify-between cczj-gap-2 cczj-mb-3 cczj-flex-wrap" :class="{ 'cczj-mobile-selection-bar': mobile }" :role="mobile ? 'toolbar' : undefined" :aria-label="t('search.sourceSearchResults')">
        <div class="cczj-flex cczj-items-center cczj-gap-2">
          <label class="select-all-check cczj-flex cczj-items-center cczj-gap-1 cczj-cursor-pointer cczj-text-sm">
            <input
              type="checkbox"
              :checked="isAllCurrentPageSelected"
              :disabled="selectableSourceResults.length === 0 || importing"
              @change="toggleSelectAllCurrentPage"
            />
            <span>{{ mobile ? t('mobile.selectPage') : t('search.selectAllCurrentPage') }}</span>
          </label>
          <span v-if="!mobile && selectedSourceVodIds.size > 0" class="cczj-text-sm cczj-text-muted">
            {{ t('search.selectedCount', { count: selectedSourceVodIds.size }) }}
          </span>
        </div>
        <div class="cczj-flex cczj-items-center cczj-gap-2">
          <Button
            variant="secondary"
            size="sm"
            :disabled="importing || selectedSourceVodIds.size === 0"
            @click="importSelected"
            class="cczj-flex cczj-items-center cczj-gap-1"
          >
            <Icon name="download" :size="12" />
            <span>{{ mobile ? t('mobile.saveSelected', { count: selectedSourceVodIds.size }) : t('search.importSelected') }}</span>
          </Button>
          <Button
            variant="primary"
            size="sm"
            :disabled="importing || sourceSearchResults.length === 0"
            @click="importCurrentPage"
            class="cczj-flex cczj-items-center cczj-gap-1"
          >
            <Icon name="download" :size="12" />
            <span>{{ importing ? t('search.importing') : mobile ? t('mobile.savePage') : t('search.importCurrentPage') }}</span>
          </Button>
        </div>
      </div>

      <!-- 入库结果消息 -->
      <div v-if="importMessage.text" class="import-message cczj-mb-3" :class="importMessage.type">
        <Icon :name="importMessage.type === 'success' ? 'check' : 'close'" :size="12" />
        <span>{{ importMessage.text }}</span>
      </div>

      <div class="video-grid cczj-grid" :style="gridStyle">
        <div
          v-for="v in sourceSearchResults"
          :key="`src-${v.vod_g_id ?? v.vod_id ?? v.id}`"
          class="source-video-card-wrap cczj-relative"
          :class="{ selected: isVideoSelected(v.vod_id), imported: isVideoImported(v.vod_id) }"
        >
          <!-- 选中复选框（已入库的不显示） -->
          <div
            v-if="!isVideoImported(v.vod_id)"
            class="select-checkbox cczj-absolute"
            :class="{ checked: isVideoSelected(v.vod_id) }"
            role="button"
            tabindex="0"
            :aria-pressed="isVideoSelected(v.vod_id) ? 'true' : 'false'"
            :aria-label="v.vod_name ? t('search.selectVideoNamed', { name: v.vod_name }) : t('search.selectVideo')"
            @click.stop="toggleSelectVideo(v.vod_id)"
            @keydown.enter.stop.prevent="toggleSelectVideo(v.vod_id)"
            @keydown.space.stop.prevent="toggleSelectVideo(v.vod_id)"
          >
            <svg v-if="isVideoSelected(v.vod_id)" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3">
              <path d="M5 13l4 4L19 7"/>
            </svg>
          </div>
          <!-- 已入库徽章由 VideoCard 在海报角上渲染，避免与更新状态角标重叠 -->
          <VideoCard
            :video="v"
            :in-catalog="isVideoImported(v.vod_id)"
            :catalog-label="t('search.imported')"
            @click="onSourceVideoClick(v)"
          />
        </div>
      </div>

    </div>

      <!-- 空页也保留源站分页，分类过滤不能阻止用户继续翻页。 -->
      <div
        v-if="hasKeyword && hasSourceSearched && !sourceSearching && !sourceSearchError && sourceSearchPageCount > 1"
        class="source-search-pagination cczj-flex cczj-items-center cczj-justify-center cczj-gap-2 cczj-my-4"
      >
        <button
          class="page-btn cczj-cursor-pointer cczj-rounded"
          :disabled="importing || sourceSearchPage <= 1"
          :aria-label="t('search.prevPage')"
          @click="goSourceSearchPage(sourceSearchPage - 1)"
        >
          <Icon name="back" :size="12" />
        </button>
        <template v-for="p in sourceSearchPageRange" :key="p">
          <span v-if="p < 0" class="page-ellipsis">…</span>
          <button
            v-else
            class="page-btn cczj-cursor-pointer cczj-rounded"
            :class="{ active: p === sourceSearchPage }"
            :aria-current="p === sourceSearchPage ? 'page' : undefined"
            :disabled="importing"
            @click="goSourceSearchPage(p)"
          >{{ p }}</button>
        </template>
        <button
          class="page-btn cczj-cursor-pointer cczj-rounded"
          :disabled="importing || sourceSearchPage >= sourceSearchPageCount"
          :aria-label="t('search.nextPage')"
          @click="goSourceSearchPage(sourceSearchPage + 1)"
        >
          <Icon name="chevron-right" :size="12" />
        </button>
        <span class="page-info cczj-text-sm cczj-text-muted">{{ t('search.pageInfo', { page: sourceSearchPage, total: sourceSearchPageCount }) }}</span>
      </div>

    <div
      v-if="hasKeyword && hasSourceSearched && !sourceSearching && !sourceSearchError && sourceSearchResults.length === 0"
      class="cczj-mb-4"
    >
      <EmptyState
        icon="📡"
        :title="t(sourceSearchFiltered > 0 ? 'search.filteredSourcePage' : 'search.noSourceResults')"
      />
    </div>

    <div v-if="!currentSearchSource && !list.loading" class="cczj-mb-4">
      <EmptyState
        icon="📡"
        :title="t('search.selectSourceFirst')"
        :description="t('search.selectSourceHint')"
      >
        <Button variant="primary" @click="router.push('/sources')">
          {{ t('search.manageSources') }}
        </Button>
      </EmptyState>
    </div>
  </div>
</template>

<style scoped src="../styles/views/search.css"></style>
