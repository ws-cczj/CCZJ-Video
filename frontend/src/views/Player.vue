<script setup lang="ts">
defineOptions({ name: 'Player' })
import VirtualGrid from '../components/VirtualGrid.vue'
import { ref, computed, reactive, onMounted, onBeforeUnmount, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { useRoute, useRouter } from 'vue-router'
import { GetRecentHistory, normalizeApiError } from '../api/app'
import * as AppMod from '../api/app'
import { useSourceStore } from '../stores/source'
import { useVideoStore } from '../stores/video'
import { useErrorStore } from '../stores/error'
import VideoPlayer from '../components/VideoPlayer.vue'
import { GetVideoDetail } from '../api/video'
import { normalizePlayLines } from '../utils/playLines'
import { createRequestScope } from '../api/requestScope'
import type { PlaybackCheckpoint } from '../player/playbackSession'
import Icon from '../components/Icon.vue'
import PlayerInformationPanel from '../player/views/PlayerInformationPanel.vue'
import EpisodeLabel from '../player/views/EpisodeLabel.vue'
import { hasDetailedEpisodeLabels } from '../player/videoInfoFormat'
import PlaybackRouteList from '../player/views/PlaybackRouteList.vue'
import PlayerPanelToggle from '../player/views/PlayerPanelToggle.vue'
import type { PlayerPanelModel } from '../player/page/panelModel'
import DoubanComments from '../components/DoubanComments.vue'
import { Button, Modal } from '../components/ui'
import FavFolderModal from '../components/FavFolderModal.vue'
import { resolveEpisodeUrl, stripHtmlTags } from '../utils'
import { TsCache } from '../utils/tsCache'
import { loadEpProgress, mergeEpHistory, flushEpProgress } from '../utils/episodeProgress'
import { presentationProfile } from '../platform/presentation'
const mobile = presentationProfile().ui === 'mobile'
import { usePlaybackFavorites } from '../player/page/usePlaybackFavorites'
import { useSourceCatalog, type SourceOption } from '../player/page/useSourceCatalog'
import { findBestMatch, probeNameOf } from '../player/page/sourceMatching'
import { useEpisodeHistory } from '../player/page/useEpisodeHistory'
import { useDesktopPlaybackKeys } from '../player/page/useDesktopPlaybackKeys'
import { useViewActivity } from '../composables/useViewActivity'
import type { HistoryItem } from '../types'
import { recordDiagnosticEvent } from '../diagnostics/recording'

const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const sourceStore = useSourceStore()
const videoStore = useVideoStore()
const errorStore = useErrorStore()
const playerView=ref<InstanceType<typeof VideoPlayer>|null>(null)
const sourceRequests=createRequestScope()
const handoff=ref<PlaybackCheckpoint & {key:string}>()
const mediaKey=(source:string,vod:string,episode:number)=>JSON.stringify(['video',source,vod,episode])

// ==================== 路由参数解析 ====================
const vodId = computed(() => {
  const p = route.query.vod || route.params.vodId
  if (Array.isArray(p)) return p[0] || ''
  return String(p || route.query.id || '')
})
const globalId = computed(() => Number(route.params.globalId || route.query.global_id || 0))

const sourceKey = computed(() => {
  const p = route.params.sourceKey
  if (Array.isArray(p)) return p[0] || ''
  return String(p || route.query.source || sourceStore.currentSourceKey || '')
})

const epIndexParam = computed(() => {
  const p = route.params.epIndex
  if (Array.isArray(p)) return parseInt(p[0] || '0', 10)
  return parseInt(String(p || route.query.ep || '0'), 10)
})

// ==================== 页面状态 ====================
const loading = ref(true)
const pageLoadStarted=performance.now()
function logPageStartup(stage:string):void {
  void AppMod.WriteLog({level:'INFO',source:'player',message:`[player.startup] page_${stage}`,detail:JSON.stringify({elapsed_ms:Math.round(performance.now()-pageLoadStarted)})}).catch(()=>{})
}
const video = computed(() => videoStore.currentVideo)
const episodes = computed(() => videoStore.episodes)

/** 当前正在播放的集数（0-based） */
const currentEpIndex = ref(-1) // 初始化为 -1，避免加载前错误触发第 0 集

/** 从右侧选集面板触发的集数切换信号（VideoPlayer 监听用） */
const _playToken = ref(0)

/** 当前集的播放地址 */
const currentUrl = computed(() => {
  const ep = episodes.value[currentEpIndex.value]
  return ep ? resolveEpisodeUrl(ep) : ''
})

/** 给视频组件一个"播放历史 key"，让进度记忆按集分开 */
const currentVideoKey = computed(() => {
  return mediaKey(activeSourceKey.value||sourceKey.value,String(video.value?.vod_id??vodId.value),episodes.value[currentEpIndex.value]?.ep_num??currentEpIndex.value+1)
})

// Source identity and real episode number isolate bindings from same-named items.
const danmakuKey=computed(()=>JSON.stringify(['video',sourceKey.value,String(vodId.value),episodes.value[currentEpIndex.value]?.ep_num??episodes.value[currentEpIndex.value]?.ep_name??currentEpIndex.value]))
const currentEpName = computed(() => {
  const ep = episodes.value[currentEpIndex.value]
  if (!ep) return ''
  if (ep.ep_name) return ep.ep_name
  const num = ep.ep_num ?? (currentEpIndex.value + 1)
  return t('detail.episode', { num })
})

const hasPrev = computed(() => currentEpIndex.value > 0)
const hasNext = computed(() => currentEpIndex.value < episodes.value.length - 1)

/* ==================== 侧面板收起/展开 ==================== */
const sidePanelCollapsed = ref(false)
const panelToggle = ref<InstanceType<typeof PlayerPanelToggle>|null>(null)

/* ==================== 源切换 ==================== */
/**
 * 一个源对"这部片在哪儿"的回答。
 * - local：本库里就有这一条（当前源，或和本条同 global_id 的源）
 * - remote：本库没有，去源站搜到了
 * - missing / failed：源站回答"没有" / 源站根本没答上来（失败的那只允许再点一次重试）
 */
const sourceSearchLoading = ref(false)
const probeIdentity = computed(() => {
  const item = video.value
  if (!item || !videoStore.hasCurrentDetail(sourceKey.value, vodId.value, globalId.value)) return
  return { sourceKey:sourceKey.value, vodId:String(item.vod_id || vodId.value), name:item.vod_name || '', globalId:item.global_id || globalId.value }
})
const probeActive = useViewActivity(() => !loading.value && !sourceSearchLoading.value && !!probeIdentity.value, 'committed')
const { sourceOptions, activeSourceKey, readySourceCount,
  buildSourceOptions, sourceSelectable, searchCatalogSource, refreshing:qualityRefreshing, snapshot:sourceCatalogSnapshot } = useSourceCatalog({
  sources: () => sourceStore.sources,
  identity: () => probeIdentity.value,
  episode:()=>Number(episodes.value[currentEpIndex.value]?.ep_num||0),
  active:()=>probeActive.value,
})
function probeSources():void { void buildSourceOptions() }
/* ==================== 选集正序/倒序 ==================== */
const episodeSortAsc = ref(true)

function toggleEpisodeSort(): void {
  episodeSortAsc.value = !episodeSortAsc.value
}

const sortedEpisodes = computed(() => {
  const eps = [...episodes.value]
  if (!episodeSortAsc.value) eps.reverse()
  return eps
})

/** 排序索引 → 原始数组索引（倒序时映射回去） */
function origIdx(sortedI: number): number {
  return episodeSortAsc.value ? sortedI : episodes.value.length - 1 - sortedI
}

// Episode percentages share the durable work identity; media checkpoints retain source identity.
const { epKeyOf, refreshEpProgressUI, getEpWatchPct, isWatchedEp, syncHistoryToDb,
  resolveDbResumePosition, updateCurrentEpProgress, snapshot:historySnapshot } = useEpisodeHistory({
  identity: () => ({sourceKey:activeSourceKey.value||sourceKey.value,vodId:String(video.value?.vod_id??vodId.value),name:video.value?.vod_name || '',globalId:video.value?.global_id}),
  episodes: () => episodes.value, currentIndex: () => currentEpIndex.value,
  onPersistenceError: error => errorStore.fromError(t('shortDrama.historyFailed'), error, 'Player'),
})


/* ==================== 自定义快捷键 ==================== */
const mouseInside = ref(false)
useDesktopPlaybackKeys({
  enabled: !mobile, video: () => playerView.value?.video() || null,
  active: () => mouseInside.value || !!playerView.value?.isFullscreen, hasPrev: () => hasPrev.value, hasNext: () => hasNext.value,
  previous: prevEpisode, next: nextEpisode, play:()=>playerView.value?.togglePlay(),
  fullscreen:()=>{void playerView.value?.toggleFullscreen()},pip:()=>{void playerView.value?.togglePiP()},
})

let pageDisposed = false
let pendingSourceHistory = ''
let sourceHistoryWriting = false
let sourceHistoryRetryAt = 0
function onPlaybackProgress(position:number, duration?:number):void {
  const key=currentVideoKey.value
  const commit=pendingSourceHistory===key && !sourceHistoryWriting && Date.now()>=sourceHistoryRetryAt
  const saved=updateCurrentEpProgress(position,duration,commit,commit)
  if(!commit||!saved)return
  sourceHistoryWriting=true
  void saved.then(ok=>{
    if(pendingSourceHistory!==key)return
    if(ok)pendingSourceHistory=''
    else sourceHistoryRetryAt=Date.now()+10000
  }).finally(()=>{sourceHistoryWriting=false})
}

const {isFav,favBusy,showFavFolderModal,refreshFav,toggleFavorite,confirmAddToFolder}=usePlaybackFavorites(()=>({
  source_key:sourceKey.value,vod_id:String(vodId.value),global_id:video.value?.global_id||0,vod_name:video.value?.vod_name||'',
}))
const showCommentsModal=ref(false)
const playerOverlayTarget=ref<string|HTMLElement>('body')
watch([showCommentsModal,showFavFolderModal],([comments,favorite])=>{
  if(mobile&&(comments||favorite))playerOverlayTarget.value=playerView.value?.overlayHost()||'body'
})

// ==================== 简介文本（去除 HTML 标签） ====================
const overviewText = computed(() => stripHtmlTags(video.value?.vod_content || ''))

// ==================== 集数切换 & 路由更新 ====================
function goToEpisode(idx: number): void {
  handoff.value=undefined
  if (idx < 0 || idx >= episodes.value.length) return
  if (idx === currentEpIndex.value) return
  try {
    const v = playerView.value?.video()
    if (v && playerView.value?.canPersistProgress() && !isNaN(v.currentTime)) {
      syncHistoryToDb(v.currentTime, true, v.duration)
    }
  } catch { /* ignore */ }
  currentEpIndex.value = idx
  _playToken.value++
  try { TsCache.setCurrentEpisode(idx) } catch { }
  const canonicalID = video.value?.global_id || globalId.value || vodId.value
  router.replace(`/player/${sourceKey.value}/${canonicalID}/${idx}?vod=${encodeURIComponent(String(vodId.value))}`).catch(() => { })
}
function prevEpisode(): void { if (hasPrev.value) goToEpisode(currentEpIndex.value - 1) }
function nextEpisode(): void { if (hasNext.value) goToEpisode(currentEpIndex.value + 1) }

/**
 * 切到另一条播放线路：同一部影片的另一份集表，不用重新请求详情。
 *
 * 校验唯一的 ep_num 对应后再提交，缺失／歧义不替换当前播放。
 * 相同媒体身份由 VideoPlayer 接力现场状态，不依赖周期保存的历史。
 */
function onLineChange(index: number): void {
  const prevEpNum = episodes.value[currentEpIndex.value]?.ep_num
  const list=videoStore.lines[index]?.episodes??[]
  const matches=list.map((ep,i)=>Number(ep.ep_num)===Number(prevEpNum)?i:-1).filter(i=>i>=0)
  if(prevEpNum==null||matches.length!==1){errorStore.warn(t('playLine.switch'),t('player.episodeRouteMismatch'));return}
  const targetIdx=matches[0]!
  handoff.value=undefined
  videoStore.setActiveLine(index)
  if (videoStore.activeLineIndex !== index) return
  currentEpIndex.value = targetIdx
  _playToken.value++
  try {
    TsCache.setEpisodes(
      list.map((ep) => ({
        source_key: sourceKey.value,
        vod_id: String(vodId.value),
        ep_url: resolveEpisodeUrl(ep),
        ep_name: ep.ep_name || '',
        ep_num: ep.ep_num ?? 0,
      })),
    )
    TsCache.setCurrentEpisode(targetIdx)
  } catch { /* 缓存映射失败不该挡住切线路 */ }
  const canonicalID = video.value?.global_id || globalId.value || vodId.value
  router.replace(`/player/${sourceKey.value}/${canonicalID}/${targetIdx}?vod=${encodeURIComponent(String(vodId.value))}`).catch(() => { })
}

function goBack(): void {
  router.back()
}

// ==================== 加载流程 ====================
const loadFailure = ref('')
let pageRequest: AbortController | undefined
async function loadData(refresh = false): Promise<void> {
  if (pageDisposed || pageRequest) return
  if (!vodId.value && !globalId.value) { loading.value = false; return }
  const request = new AbortController()
  pageRequest = request
  const { signal } = request
  loading.value = true
  loadFailure.value = ''
  let timer: ReturnType<typeof setTimeout>
  function arm() {
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (pageRequest !== request) return
      loadFailure.value = t(navigator.onLine === false ? 'player.offline' : 'player.errNetworkTimeout')
      request.abort()
      pageRequest = undefined
      loading.value = false
    }, navigator.onLine === false ? 1800 : 20000)
  }
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
  window.addEventListener('offline', arm, { signal })
  window.addEventListener('online', arm, { signal })
  arm()
  try {
    await sourceStore.loadSources()
    if (signal.aborted) return
    if (!sourceKey.value) return
    logPageStartup('sources_ready')
    if (refresh || !videoStore.canReuseDetail(sourceKey.value, vodId.value, globalId.value)) {
      await videoStore.loadDetail(sourceKey.value, vodId.value, refresh, globalId.value, signal)
    }
    if (signal.aborted) return
    if (!video.value || !episodes.value.length) {
      if (navigator.onLine === false) loadFailure.value = t('player.offline')
      return
    }

    let targetIdx = 0
    if (!isNaN(epIndexParam.value) && epIndexParam.value >= 0 && epIndexParam.value < episodes.value.length) {
      targetIdx = epIndexParam.value
    } else {
      try {
        const history = (await GetRecentHistory(1)) as HistoryItem[] | null | undefined
        if (signal.aborted) return
        if (Array.isArray(history) && history.length > 0) {
          const last = history[0]
          // 优先按 global_id 跨源匹配，fallback 到 vod_id
          const globalMatch = video.value?.global_id ? (last.global_id === video.value.global_id) : null
          if (globalMatch === true || (globalMatch === null && String(last.vod_id) === String(vodId.value))) {
            const idx = episodes.value.findIndex((e) => Number(e.ep_num) === Number(last.ep_num))
            if (idx >= 0) targetIdx = idx
          }
        }
      } catch { }
    }
    if (signal.aborted) return
    currentEpIndex.value = targetIdx
    _playToken.value++

    try {
      TsCache.setEpisodes(
        episodes.value.map((ep) => ({
          source_key: sourceKey.value,
          vod_id: String(vodId.value),
          ep_url: resolveEpisodeUrl(ep),
          ep_name: ep.ep_name || '',
          ep_num: ep.ep_num ?? 0,
        })),
      )
      TsCache.setCurrentEpisode(targetIdx)
    } catch { }

    // 剧集加载完成后刷新播放进度（首次调用时 episodes 可能为空，此处补充）
    refreshEpProgressUI()
  } catch (error) {
    if (!signal.aborted) loadFailure.value = normalizeApiError(error).message
  } finally {
    if (pageRequest === request) {
      request.abort()
      pageRequest = undefined
      loading.value = false
    }
  }
}

// ==================== 源探测：先问本库，再问源站 ====================
/**
 * 进播放页时对"这部片还能在哪儿看"做一次探测，分两步：
 *  1) 本库：用 global_id 查哪些源已经有同一部片（纯本地查询，不花钱）。
 *  2) 源站：本库没有副本的那些源，各发一次源站搜索。
 * 第 2 步以前只在 global_id 查不到时才跑，于是绝大多数情况下探测直接早退，选源列表里
 * 永远只剩当前那一个源——本库里的片子彼此不同 global_id，跨源同片本来就少。
 * 现在两步都跑，结果逐条回写到对应的源上。
 */
/**
 * 源站探测命中的那条只存在于源站，本库目录里没有它；而 GetVideoDetail 必须先解析目录身份，
 * 于是直接切过去只会落到「暂无播放资源」。所以切换前把这一条按「入库」写进目录——
 * 与源搜索的入库按钮走同一个接口，只写目录字段、不带任何播放地址。
 */
async function ensureCatalogEntry(opt: SourceOption): Promise<void> {
  if (opt.probe !== 'remote' || !opt.hit) return
  try {
    await (AppMod as any).ImportSourceVideos(opt.source_key, [opt.hit])
    if (pageDisposed) return
    opt.probe = 'local'
  } catch (e) {
    console.log('[Player] 源站命中条目入库失败:', e)
  }
}

async function switchToSource(sk: string,lineIndex?:number): Promise<void> {
  if (pageDisposed || sourceSearchLoading.value || !sk) return
  if(sk===activeSourceKey.value){if(lineIndex!==undefined){const index=videoStore.lines.findIndex(line=>line.index===lineIndex);if(index>=0)onLineChange(index)};return}
  const identity = currentVideoKey.value
  const current = () => !pageDisposed && currentVideoKey.value === identity
  sourceSearchLoading.value = true
  try {
    // 探测已经拿到 vod_id 的源，直接切（来自本库命中或源站搜索）
    const existing = sourceOptions.value.find((s) => s.source_key === sk)
    if (existing?.vod_id) {
      await ensureCatalogEntry(existing)
      if (!current()) return
      await loadFromSource(sk, existing.vod_id,lineIndex)
      return
    }
    // 回退：远端搜索该源中的同名视频
    const vodName = probeNameOf(video.value?.vod_name || '')
    if (!vodName) return
    const list = await searchCatalogSource(sk, vodName, current)
    if (!current()) return
    const match = findBestMatch(list, vodName)
    if (!match?.vod_id) {
      console.log(`[Player] ❗ 源 "${sk}" 中未找到 "${vodName}"`)
      // 点了源却停在原源，用户看不出发生了什么，必须给出可见结论。
      errorStore.warn(t('player.sourceNotFound'), t('player.sourceNotFoundDetail', { source: sk }), '', 'Player')
      const idx = sourceOptions.value.findIndex((s) => s.source_key === sk)
      if (idx >= 0) sourceOptions.value[idx].probe = 'missing'
      return
    }
    const idx = sourceOptions.value.findIndex((s) => s.source_key === sk)
    if (idx >= 0) {
      sourceOptions.value[idx].vod_id = String(match.vod_id)
      sourceOptions.value[idx].probe = 'remote'
      sourceOptions.value[idx].hit = match
      await ensureCatalogEntry(sourceOptions.value[idx])
    }
    if (!current()) return
    await loadFromSource(sk, String(match.vod_id),lineIndex)
  } catch (e) {
    if (!current()) return
    console.error('[Player] 切换源失败:', e)
    errorStore.error(t('player.switchSourceFailed'), normalizeApiError(e).message, '', 'Player')
    const idx = sourceOptions.value.findIndex((s) => s.source_key === sk)
    if (idx >= 0 && sourceOptions.value[idx].source_key !== activeSourceKey.value) {
      sourceOptions.value[idx].probe = 'failed'
    }
  } finally {
    sourceSearchLoading.value = false
  }
}

async function loadFromSource(sk: string, vid: string,lineIndex?:number): Promise<void> {
  if (pageDisposed) return
  const previousEpisode=episodes.value[currentEpIndex.value]
  const currentIdentity=currentVideoKey.value
  const prevEpNum = previousEpisode?.ep_num
  // Validate a candidate before publishing it; failure retains the old decoder.
  try {
    const candidate=await sourceRequests.run(()=>GetVideoDetail({source_key:sk,vod_id:vid,global_id:0,refresh:false}))
    if(pageDisposed||currentVideoKey.value!==currentIdentity)return
    const lines=normalizePlayLines(candidate)
    const chosen=lines.find(line=>line.index===lineIndex)??lines[0]
    const matches=(chosen?.episodes??[]).map((ep,i)=>Number(ep.ep_num)===Number(prevEpNum)?i:-1).filter(i=>i>=0)
    const normalize=(name:string)=>name.normalize('NFKC').replace(/\s+/g,'').toLowerCase()
    const namesMatch=!!video.value?.vod_name&&normalize(candidate.video?.vod_name??'')===normalize(video.value.vod_name)
    const targetEpisode=chosen?.episodes[matches[0]??-1]
    const episodeNamesMatch=!!previousEpisode?.ep_name&&normalize(previousEpisode.ep_name)===normalize(targetEpisode?.ep_name??'')
    const singleFeature=episodes.value.length===1&&chosen?.episodes.length===1
    if(candidate.error||!namesMatch||prevEpNum==null||matches.length!==1||(!episodeNamesMatch&&!singleFeature)){errorStore.warn(t('playLine.switch'),t('player.episodeRouteMismatch'));return}
    const previousState=playerView.value?.checkpoint()
    const media=playerView.value?.video()
    if(previousState && playerView.value?.canPersistProgress())await syncHistoryToDb(previousState.position,true,media?.duration)
    if(pageDisposed||currentVideoKey.value!==currentIdentity)return
    const state=playerView.value?.checkpoint()
    const targetKey=mediaKey(sk,vid,prevEpNum)
    if(state)handoff.value={...state,key:targetKey}
    pendingSourceHistory=targetKey
    sourceHistoryRetryAt=0
    videoStore.acceptDetail(sk,vid,candidate)
    // The line was checked above; commit the same choice atomically with data.
    if(chosen)videoStore.setActiveLine(lines.indexOf(chosen))
    if (!video.value || !episodes.value.length) {
      loading.value = false
      errorStore.warn(t('player.sourceNoEpisodes'), t('player.sourceNoEpisodesDetail', { source: sk }), '', 'Player')
      return
    }
    activeSourceKey.value = sk

    const targetIdx = matches[0]!
    currentEpIndex.value = targetIdx
    _playToken.value++

    // 更新路由
    // The route's third segment is exclusively global_id. Source switching
    // starts from a source vod_id, so use the freshly resolved global_id and
    // retain vod_id in the compatibility query parameter.
    const canonicalID = video.value?.global_id || 0
    router.replace(`/player/${sk}/${canonicalID}/${targetIdx}?vod=${encodeURIComponent(String(vid))}`).catch(() => { })

    // 重新初始化 TsCache 集数映射（不清除，LRU 自动淘汰旧源的数据）
    try {
      TsCache.setEpisodes(
        episodes.value.map((ep) => ({
          source_key: sk,
          vod_id: String(vid),
          ep_url: resolveEpisodeUrl(ep),
          ep_name: ep.ep_name || '',
          ep_num: ep.ep_num ?? 0,
        })),
      )
      TsCache.setCurrentEpisode(targetIdx)
    } catch { }

    if(state && state.position>5)errorStore.push({level:'info',title:t('playLine.switch'),message:t('player.sourceTimeAlignment'),source:'Player',autoDismiss:8000,logged:true})
    // 刷新进度和收藏状态
    refreshEpProgressUI()
    refreshFav().catch(() => { })
  } catch (e) {
    if (pageDisposed) return
    if(normalizeApiError(e).code==='CANCELLED')return
    console.error('[Player] loadFromSource 失败:', e)
    errorStore.error(t('player.sourceLoadFailed'), normalizeApiError(e).message, '', 'Player')
  } finally {
    loading.value = false
  }
}

watch(currentEpIndex, (idx) => {
  // 播放中 → 把该集加入进度（即使没有具体位置，也标记为"开始看过"）
  try { TsCache.setCurrentEpisode(idx) } catch { }
})
watch(currentVideoKey,()=>sourceRequests.cancel())

// 同一视频内直接修改播放地址（例如浏览器前进/后退）时，页面实例会被保留，
// 因此需要将路由集数同步回播放器状态。通过播放器控制条切集时，当前集已先更新，
// 此处会自然跳过，避免重复加载。
watch(epIndexParam, (idx) => {
  if (!Number.isInteger(idx) || idx < 0 || idx >= episodes.value.length || idx === currentEpIndex.value) return
  currentEpIndex.value = idx
  _playToken.value++
  try { TsCache.setCurrentEpisode(idx) } catch { }
})

// 源切换完成后刷新选集进度；媒体进度由 VideoPlayer 统一上报。
watch(loading, (val) => {
  if (!val) {
    refreshEpProgressUI()
  }
})

// 页面可见性变化时刷新进度（从其他页面返回时同步）
function onVisibilityChange(): void {
  if (document.visibilityState === 'visible') {
    refreshEpProgressUI()
  }
}

onMounted(async () => {
  logPageStartup('mounted')
  await loadData()
  if (pageDisposed) return
  logPageStartup('detail_ready')
  // 从后端加载已观看集数（含 position）作为补充
  try {
    const history = await GetRecentHistory(50) as any[]
    if (pageDisposed) return
    if (Array.isArray(history) && history.length > 0) {
      const epNumToIdx = new Map<number, number>()
      for (let i = 0; i < episodes.value.length; i++) {
        const num = Number(episodes.value[i].ep_num)
        if (!isNaN(num)) epNumToIdx.set(num, i)
      }
      for (const h of history) {
        // 优先按 global_id 跨源匹配，fallback 到 vod_id
        const globalMatch = video.value?.global_id ? (h.global_id === video.value.global_id) : null
        const isMatch = (globalMatch === true) || (globalMatch === null && String(h.vod_id) === String(vodId.value))
        if (isMatch && h.ep_num != null) {
          const idx = epNumToIdx.get(Number(h.ep_num))
          if (idx !== undefined) {
            const k = epKeyOf(idx)
            // 仅在本地无数据时用后端历史作为占位（避免覆盖用户实际播放进度）
            mergeEpHistory(k,h)
          }
        }
      }
      refreshEpProgressUI()
    }
  } catch { /* ignore */ }
  if (pageDisposed) return
  // 刷新收藏状态
  refreshFav().catch(() => { })

  // 页面级键盘监听

  // 页面可见性变化时刷新进度（从其他页面返回时同步）
  document.addEventListener('visibilitychange', onVisibilityChange)
})

onBeforeUnmount(() => {
  pageDisposed = true
  pageRequest?.abort()
  pageRequest = undefined
  sourceRequests.cancel()
  // 让在飞的源站探测结果作废：离开页面之后再回写没有意义，也会拖住退出。
  flushEpProgress()
  try {
    const v = playerView.value?.video()
    if (v && playerView.value?.canPersistProgress() && !isNaN(v.currentTime)) {
      syncHistoryToDb(v.currentTime, true, v.duration)
    }
  } catch { /* ignore */ }
  try { window.dispatchEvent(new CustomEvent('cczj-ep-progress-flushed')) } catch { /* ignore */ }
  document.removeEventListener('visibilitychange', onVisibilityChange)
  void recordDiagnosticEvent('playback_page_closed', {history:historySnapshot(),source_catalog:sourceCatalogSnapshot()})
})

/* ==================== 小工具：生成集数显示 ==================== */
const detailedEpisodeLabels = computed(() => hasDetailedEpisodeLabels(episodes.value))
function epLabel(i: number, ep: { ep_num?: number; ep_name?: string }): string {
  if (ep.ep_name) return ep.ep_name
  const num = ep.ep_num ?? (i + 1)
  return t('detail.episode', { num })
}

const panelModel:PlayerPanelModel = reactive({
  details: {
    get video(){return video.value},get overview(){return overviewText.value},
    get sourceKey(){return sourceKey.value},get vodId(){return String(vodId.value)},get globalId(){return globalId.value},
    get lines(){return videoStore.lines},get activeLineIndex(){return videoStore.activeLineIndex},
  },
  catalog: {
    get items(){return sourceOptions.value},get activeKey(){return activeSourceKey.value},
    get readyCount(){return readySourceCount.value},
    get loading(){return sourceSearchLoading.value},get refreshing(){return qualityRefreshing.value},selectable:sourceSelectable,retry:probeSources,
  },
  episodes: {
    get items(){return sortedEpisodes.value},get current(){return currentEpIndex.value},get ascending(){return episodeSortAsc.value},
    get currentNumber(){return Number(episodes.value[currentEpIndex.value]?.ep_num || 0)},
    originalIndex:origIdx,percent:getEpWatchPct,watched:isWatchedEp,label:epLabel,
  },
})
</script>

<template>
  <div class="player-page" :class="{ 'cczj-mobile-player': mobile }" @mouseenter="mouseInside = true" @mouseleave="mouseInside = false">
    <div v-if="loading" class="player-loading cczj-flex cczj-items-center cczj-justify-center cczj-gap-3">
      <div class="spinner"></div>
      <span>{{ t('common.loading') }}</span>
    </div>

    <template v-else-if="!loadFailure && currentUrl">
      <div class="player-layout cczj-flex">
        <!-- ============= 左侧视频区 ============= -->
        <div class="player-col-main cczj-flex-1 cczj-relative" @mouseenter="mouseInside = true" @pointermove="panelToggle?.approach($event)" @dblclick.stop>
          <VideoPlayer ref="playerView" :url="currentUrl" :autoplay="true" :has-prev="hasPrev" :has-next="hasNext"
            :video-key="currentVideoKey" :continuation="handoff" :danmaku-key="danmakuKey" :media-title="video?.vod_name||''" :media-year="video?.vod_year||''" :media-kind="video?.type_name||''" :episode-label="currentEpName" :show-title-bar="true" :title="mobile ? `${video?.vod_name || ''} · ${currentEpName}` : currentEpName" :is-fav="isFav"
            :fav-busy="favBusy" :douban-id="video?.vod_douban_id || ''"
            :resolve-resume="resolveDbResumePosition" :resume-immediately="route.query.resume === '1'"
            @progress="onPlaybackProgress"
            @toggle-favorite="toggleFavorite" @back="goBack" @prev="prevEpisode" @next="nextEpisode"
            @show-comments="showCommentsModal = true"
            :force-play-token="_playToken">
            <template v-if="mobile" #lines="{close}">
              <PlaybackRouteList mobile :sources="sourceOptions" :active-key="activeSourceKey" :active-line="videoStore.lines[videoStore.activeLineIndex]?.index??-1" :lines="videoStore.lines" :busy="sourceSearchLoading" :selectable="sourceSelectable"
                @choose="(key,line)=>{void switchToSource(key,line);close()}" />
              <Button class="player-route-retry cczj-mt-4" variant="ghost" :loading="qualityRefreshing" :disabled="sourceSearchLoading" @click="probeSources">{{t('playLine.retryQuality')}}</Button>
              <p class="cczj-mobile-drawer-hint cczj-mt-4">{{t('playLine.cooldownHint')}}</p>
            </template>
            <template v-if="mobile && episodes.length" #episodes="{close}">
              <div class="cczj-mobile-drawer-episode-head"><span>{{t('detail.totalEpisodes',{count:episodes.length})}}</span><button @click="toggleEpisodeSort"><Icon :name="episodeSortAsc?'chevron-down':'chevron-up'" :size="12" />{{t(episodeSortAsc?'detail.ascOrder':'detail.descOrder')}}</button></div>
              <VirtualGrid :items="sortedEpisodes" :item-key="(_,i)=>origIdx(i)" :locate-index="episodeSortAsc ? currentEpIndex : episodes.length - 1 - currentEpIndex" class="cczj-mobile-drawer-episode-grid" :class="{ 'cczj-episode-grid-detailed': detailedEpisodeLabels }"><template #default="{item:ep,index:i}"><button :data-virtual-index="i" :data-watched="getEpWatchPct(origIdx(i))>0" :aria-current="origIdx(i)===currentEpIndex?'step':undefined" :title="epLabel(origIdx(i),ep)" @click="goToEpisode(origIdx(i));close()"><EpisodeLabel :label="epLabel(origIdx(i),ep)" /><template v-if="getEpWatchPct(origIdx(i))>0"><small>{{Math.round(getEpWatchPct(origIdx(i)))}}%</small><span class="ep-watched-progress cczj-absolute cczj-left-0 cczj-bottom-0 cczj-pointer-events-none" :style="{width:getEpWatchPct(origIdx(i))+'%'}" aria-hidden="true" /></template></button></template></VirtualGrid>
            </template>
          </VideoPlayer>


          <!-- 侧面板折叠/展开按钮（视频区右侧中间） -->
          <PlayerPanelToggle v-if="!mobile && !playerView?.isFullscreen" ref="panelToggle" :collapsed="sidePanelCollapsed" @toggle="sidePanelCollapsed=!sidePanelCollapsed" />
        </div>

        <!-- ============= 右侧选集面板 ============= -->
        <PlayerInformationPanel :model="panelModel" :collapsed="sidePanelCollapsed" :playing="!!playerView?.isPlaying" @source="switchToSource" @episode="goToEpisode" @sort="toggleEpisodeSort" @close="goBack" />
      </div>
    </template>

    <div v-else class="player-error-page cczj-flex cczj-flex-col cczj-items-center cczj-justify-center cczj-gap-4">
      <div role="alert" class="error-msg cczj-text-lg cczj-text-muted">{{ loadFailure || t('player.noPlayableMedia') }}</div>
      <Button variant="primary" size="md" @click="loadData(true)">{{ t('player.retryPlayback') }}</Button>
      <Button variant="text" size="md" @click="goBack"><span>{{ t('common.back') }}</span></Button>
    </div>

    <!-- 豆瓣评论弹窗 -->
    <Modal :teleport-to="playerOverlayTarget" :model-value="showCommentsModal" title="" width="680px" :show-footer="false"
      @update:model-value="(v: boolean) => !v && (showCommentsModal = false)">
      <DoubanComments v-if="video?.vod_douban_id && showCommentsModal" :douban-id="String(video.vod_douban_id)" />
    </Modal>

    <!-- 收藏夹选择弹窗 -->
    <FavFolderModal
      appearance="player"
      v-model="showFavFolderModal" :busy="favBusy"
      :teleport-to="playerOverlayTarget"
      @confirm="confirmAddToFolder"
    />
  </div>
</template>

<style scoped src="../styles/views/player.css"></style>
