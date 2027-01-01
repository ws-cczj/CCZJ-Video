<script setup lang="ts">
defineOptions({ name: 'ShortDrama' })
import { computed, defineAsyncComponent, onBeforeUnmount, ref, shallowRef, watch, type ComputedRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import Icon from '../components/Icon.vue'
import RemoteImage from '../components/RemoteImage.vue'
import { Button, Empty, Segment, Spinner } from '../components/ui'
import CczjMobilePlayerDrawer from '../mobile/CczjMobilePlayerDrawer.vue'
import { presentationProfile } from '../platform/presentation'
import { useSourceStore } from '../stores/source'
import { useErrorStore } from '../stores/error'
import { useMotionStore } from '../stores/motion'
import { recordDiagnosticEvent } from '../diagnostics/recording'
import { useViewActivity } from '../composables/useViewActivity'
import { useShortDramaSession } from '../player/shortDrama/session'
import { useShortDramaPaging } from '../player/shortDrama/useShortDramaPaging'
import { useAutoNext } from '../player/usePlaybackPreferences'
import ToggleSwitch from '../components/ui/ToggleSwitch.vue'
import { useDesktopPlaybackKeys } from '../player/page/useDesktopPlaybackKeys'
import { useEpisodeHistory } from '../player/page/useEpisodeHistory'
import { stripHtmlTags, resolveEpisodeUrl, getShortDramaPath, getDetailPath } from '../utils'
import type { Video } from '../types'
import { flushEpProgress } from '../utils/episodeProgress'
import { TsCache } from '../utils/tsCache'
import ShortDramaCatalog from '../player/shortDrama/ShortDramaCatalog.vue'
import ShortDramaTheatre from '../player/shortDrama/ShortDramaTheatre.vue'
import { shortDramaScene } from '../player/shortDrama/scene'
import { usePlaybackFavorites } from '../player/page/usePlaybackFavorites'
import FavFolderModal from '../components/FavFolderModal.vue'
import { useMobilePlayerGestures } from '../mobile/useMobilePlayerGestures'
import { nativeDramaAvailable, supportsDramaOutput } from '../player/shortDrama/nativeSurface'
import NativeDramaPlayer from '../player/shortDrama/NativeDramaPlayer.vue'
import { createPlayerPlatform } from '../player/platform'

const { t } = useI18n(), router = useRouter(), route = useRoute()
const loadVideoPlayer = () => import('../components/VideoPlayer.vue')
const VideoPlayer = defineAsyncComponent(loadVideoPlayer)
const mobile = presentationProfile().ui === 'mobile'
const sources = useSourceStore()
const { currentSourceKey } = storeToRefs(sources)
const errors = useErrorStore()
const motion = useMotionStore()
// Mobile scenes inject their preview route before navigation is committed.
// Only the router's actual route may start or retain media playback.
const sceneActive = useViewActivity(() => router.currentRoute.value.path === '/short-drama', 'committed')
const sceneVisible = useViewActivity()
watch(sceneActive, active => {
  if (active) void sources.loadSources(true).catch(error => errors.fromError(t('errors.loadSourcesFailed'), error, 'short-drama.sources'))
}, { immediate: true })
const player = shallowRef<InstanceType<typeof VideoPlayer> | InstanceType<typeof NativeDramaPlayer> | null>(null)
const drawer = ref<'episodes' | 'intro' | ''>('')
const introExpanded=ref(false)
const cleanScreen = ref(false)
const readyKey = ref('')
const presentedKey=ref('')
let handoffStart=0, targetStart=0
let resumeOnFailure = false
const drawerContent=ref<'episodes'|'intro'>('episodes')
watch(drawer,value=>{if(value)drawerContent.value=value},{flush:'sync'})
const stage = ref<HTMLElement>()
const controlsHost = ref<HTMLElement>()
const overlayHost = ref<HTMLElement>()
const playbackSurface = ref<HTMLElement>()
const pagingPreview = ref<HTMLElement>()
let paging: ReturnType<typeof useShortDramaPaging>
const feed = useShortDramaSession()
const {autoNextEnabled,toggleAutoNext}=useAutoNext()
const webOnly = ref(feed.usingWeb())
const native = computed(()=>mobile && !webOnly.value && nativeDramaAvailable(url.value))
function fallback(){
  feed.fallbackToWeb()
  webOnly.value=true
  readyKey.value=''
  presentedKey.value=''
  paging.reset()
}
const browsing = computed(() => shortDramaScene(route, mobile) === 'theatre')
const active = computed(() => sceneActive.value && !browsing.value)
watch(active, visible => {
  // Resolve the module while the detail request runs. Only a playback route
  // prepares the code, and the decoder mounts after a playable URL arrives.
  if (visible && (webOnly.value || !supportsDramaOutput())) void loadVideoPlayer().catch(() => { /* The async component owns the load error. */ })
}, { immediate: true })
function showTheatre():void {
  const target=mobile ? '/short-drama?view=theatre' : '/short-drama'
  if(window.history.state?.back===target) router.back()
  else void router.replace(target)
}
function openSeries(item:Video):void { void router.push(getShortDramaPath(item.source_key||currentSourceKey.value,item)) }
function resumeSeries(item:Video,number:number):void {
  const path=getShortDramaPath(item.source_key||currentSourceKey.value,item)
  void router.push(path+'&resume=1&ep_num='+encodeURIComponent(number))
}
function randomPlay():void { feed.discover(); void router.push(mobile ? '/short-drama' : '/short-drama?view=feed') }
const historyRevision = ref(0)
let wheelDistance = 0, wheelAt = 0, navigatedAt = -Infinity
function wheel(event: WheelEvent): void {
  if (mobile || !active.value || drawer.value || showFavFolderModal.value || (loading.value && !selecting.value) || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
  if ((event.target as Element).closest('button,input,[role="dialog"],[data-short-drama-info]')) return
  const now = performance.now()
  if (now - navigatedAt < 290) return
  if (now - wheelAt > 180 || wheelDistance * event.deltaY < 0) wheelDistance = 0
  wheelAt = now
  wheelDistance += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1)
  if (Math.abs(wheelDistance) < 70) return
  event.preventDefault()
  const direction = wheelDistance > 0 ? 'next' : 'previous'
  wheelDistance = 0; navigatedAt = now
  paging.step(direction)
}
useDesktopPlaybackKeys({
  enabled:!mobile,video:()=>player.value?.video()??null,active:()=>active.value&&!drawer.value&&!showFavFolderModal.value,
  hasPrev:()=>canPrevious.value,hasNext:()=>canNext.value,previous:()=>paging.step('previous'),next:()=>paging.step('next'),
  play:()=>player.value?.togglePlay(),fullscreen:()=>{void player.value?.toggleFullscreen()},pip:()=>{void player.value?.togglePiP()},verticalNavigation:true,
})
function flush(): void {
  if(player.value && 'flush' in player.value)player.value.flush()
  const media = player.value?.video()
  if (media && readyKey.value === videoKey.value && player.value?.canPersistProgress() && Number.isFinite(media.currentTime)) progress(media.currentTime, media.duration, true)
  if(media&&!sceneActive.value)media.pause()
  flushEpProgress()
  drawer.value = '';introExpanded.value=false
}
const stopObservingChange = feed.observeChange(flush)
onBeforeUnmount(() => { flush(); stopObservingChange() })
// Home can prepare the shared session while this scene is still leaving.
// Retain this scene's presentation until its last visible pixels leave; never
// pass a newly warmed URL into the outgoing decoder or its history identity.
const presentationKeys = ['items', 'episodeIndex', 'video', 'episodes', 'episode', 'url', 'detail', 'loading', 'refreshing', 'selecting', 'error', 'series', 'completed', 'canPrevious', 'canNext', 'effectiveSource', 'playbackSource', 'entry'] as const
type Presentation = Pick<typeof feed, typeof presentationKeys[number]>
const snapshot = () => Object.fromEntries(presentationKeys.map(key => [key, feed[key]])) as Presentation
const presented = shallowRef(snapshot())
watch(() => [active.value, sceneVisible.value, ...presentationKeys.map(key => feed[key])], () => {
  if (active.value || !player.value || !sceneVisible.value) presented.value = snapshot()
}, { flush: 'pre' })
const presentation = Object.fromEntries(presentationKeys.map(key => [key, computed(() => presented.value[key])])) as { [K in keyof Presentation]: ComputedRef<Presentation[K]> }
const { items, episodeIndex, video, episodes, episode, url, detail, loading, refreshing, selecting, error, series, completed, canPrevious, canNext, effectiveSource, playbackSource, entry } = presentation
const preparing = computed(() => !error.value && (loading.value || (!url.value &&
  (!!entry.value || (effectiveSource.value ? !feed.knownEmpty : sources.loading)))))
paging = useShortDramaPaging({
  surface: playbackSurface, layer: pagingPreview,
  neighbor: direction => direction === 'next' ? feed.nextNeighbor : feed.previousNeighbor,
  active: () => active.value, visible: () => sceneVisible.value,
  canMove: direction => direction === 'next' ? feed.canNext : feed.canPrevious,
  prepare: direction => {
    handoffStart=performance.now()
    feed.prepareStep(direction)
  },
  step: direction => feed.step(direction),
  canRefresh: () => mobile && !!feed.effectiveSource && !feed.series && !feed.entry && !feed.refreshing,
  refresh: () => requestRefresh(false),
  timeout: () => { feed.cancelSelection(); errors.warn(t('shortDrama.loadFailed'), t('shortDrama.timeout'), '', 'short-drama.media') },
})
watch(error, value => { if (value) {paging.reset();handoffStart=0} })
watch(selecting, pending => {
  if(player.value && 'hold' in player.value){
    player.value.hold(pending)
    if(!pending && readyKey.value===videoKey.value)paging.reset()
    return
  }
  const media=player.value?.video()
  if (pending) {
    resumeOnFailure=!!media && !media.paused && !media.ended
    media?.pause()
  } else {
    if(readyKey.value===videoKey.value && !error.value) {paging.reset();handoffStart=0}
    if (active.value && resumeOnFailure && readyKey.value === videoKey.value && media?.paused && !media.ended) player.value?.togglePlay()
    resumeOnFailure=false
  }
}, {flush:'post'})
watch(currentSourceKey, () => paging.reset())
const pullLabel = computed(() => t(refreshing.value ? 'shortDrama.refreshing' : paging.pullProgress.value === 1 ? 'shortDrama.releaseToRefresh' : 'shortDrama.pullToRefresh'))
const neighborDisplay = computed(() => paging.preview.value ?? (active.value && motion.allows('pages') ? feed.nextNeighbor : null))
function requestRefresh(resetPaging = true): void {
  handoffStart=0
  if (resetPaging) paging.reset()
  void feed.requestRefresh()
}
function ended(): void {
  if (!active.value || selecting.value || paging.preview.value || refreshing.value) return
  if (series.value && episodeIndex.value + 1 >= episodes.value.length) feed.ended()
  else if(autoNextEnabled.value && !drawer.value && !showFavFolderModal.value && !introExpanded.value) paging.step('next')
}
// Pause immediately on route exit, then retain the existing frame until the
// scene finishes leaving. A preview must never create a new player.
const hasPlayback = computed(() => (active.value||!!player.value&&sceneVisible.value) && !!url.value)
// The initial/empty page has no VideoPlayer, but owns the same pull-to-refresh
// gesture. The two owners attach to this surface exclusively.
useMobilePlayerGestures({
  enabled: mobile, interaction: 'portrait', device: createPlayerPlatform().device,
  surface: () => active.value && !hasPlayback.value ? stage.value : undefined,
  video: () => null, visible: () => {}, onVolume: () => {},
  onContact: paging.contact, onSwipe: paging.step, onSwipeProgress: paging.drag, onSwipeCancel: paging.cancelDrag,
})
function discover(): void {
  if (entry.value) void router.push(mobile ? '/short-drama' : '/short-drama?view=feed')
  else feed.discover()
}
async function dismissRecommendation():Promise<void>{
  const item=video.value,source=playbackSource.value
  if(!active.value||series.value||!item?.vod_id||feed.preferences.busy)return
  if(await feed.preferences.dismiss(source,String(item.vod_id))){
    if(active.value&&!series.value){paging.reset();await feed.refresh(true)}
  }
}
const history = useEpisodeHistory({
  identity: () => ({ sourceKey: playbackSource.value, vodId: String(video.value?.vod_id ?? ''), name: video.value?.vod_name ?? '', globalId: video.value?.global_id }),
  episodes: () => episodes.value, currentIndex: () => episodeIndex.value,
  onPersistenceError: error => errors.fromError(t('shortDrama.historyFailed'), error, 'short-drama.history'),
})
const overview = computed(() => {
  const value=stripHtmlTags(video.value?.vod_content??'').trim()
  const normalized=(text:string)=>text.normalize('NFKC').replace(/[\s\p{P}]/gu,'').toLowerCase()
  return normalized(value)===normalized(video.value?.vod_name??'')?'':value
})
const navigationLabel=computed(()=>t(series.value?'shortDrama.switchEpisode':'shortDrama.switchDrama'))
const previousLabel=computed(()=>t(series.value?'shortDrama.previousEpisodeShort':'shortDrama.previousShort'))
const nextLabel=computed(()=>t(series.value?'shortDrama.nextEpisodeShort':'shortDrama.nextShort'))
function openDetails(): void { if (video.value) void router.push(getDetailPath(playbackSource.value, video.value)) }
const videoKey = computed(() => JSON.stringify(['short-drama', playbackSource.value, video.value?.vod_id, episode.value?.ep_num]))
const {isFav,favBusy,showFavFolderModal,refreshFav,toggleFavorite,confirmAddToFolder}=usePlaybackFavorites(()=>({
  source_key:playbackSource.value,vod_id:String(video.value?.vod_id??''),global_id:video.value?.global_id??0,vod_name:video.value?.vod_name??'',
}))
watch([active,video],([visible,item])=>{
  if(visible && item)void refreshFav()
  if(!visible)showFavFolderModal.value=false
},{flush:'post',immediate:true})
watch(videoKey, () => {
  readyKey.value=''
  presentedKey.value=''
  targetStart=performance.now()
  introExpanded.value = false
  paging.committed()
},{flush:'post'})
function progress(position: number, duration?: number, force = false): void {
  if ((!active.value && !force) || !readyKey.value || readyKey.value!==videoKey.value) return
  if(position>0)feed.markWatched()
  const saved = history.updateCurrentEpProgress(position, duration, force)
  // A return to the theatre can race its initial read against the final save.
  if (saved) void saved.then(ok => {
    if (ok && browsing.value) historyRevision.value++
  })
}
function onMediaReady(key:string):void {
  if(key!==videoKey.value)return
  readyKey.value=key
}
function onPresented(key:string,actual:boolean){
  if(key!==videoKey.value || presentedKey.value===key)return
  presentedKey.value=key
  paging.ready()
  if(handoffStart && targetStart>=handoffStart){
    void recordDiagnosticEvent('short_drama_step',{elapsed_ms:Math.round(performance.now()-handoffStart),detail_ms:Math.round(targetStart-handoffStart),presented:actual})
    handoffStart=0
  }
}
function mediaFailed(){
  paging.reset()
  handoffStart=0
  presentedKey.value=videoKey.value
}

watch([detail, series,native], ([value]) => {
  history.refreshEpProgressUI()
  if (!value || native.value) return
  TsCache.setEpisodes((series.value ? episodes.value : episode.value ? [episode.value] : []).map(ep => ({
    ...ep, ep_url: resolveEpisodeUrl(ep), source_key: playbackSource.value, vod_id: String(video.value?.vod_id ?? ''),
  })))
  TsCache.setCurrentEpisode(series.value ? episodeIndex.value : 0)
}, { immediate: true })
watch(episodeIndex, index => { if (detail.value && !native.value) TsCache.setCurrentEpisode(series.value ? index : 0) })
const episodePosition = computed(() => t('shortDrama.watchPosition', {
  episode: t('shortDrama.currentEpisode', { num: episode.value?.ep_num ?? episodeIndex.value + 1 }),
  count: episodes.value.length,
}))
function nextInSeries(): void {
  if (!active.value || loading.value || paging.preview.value || !episodes.value[episodeIndex.value + 1]) return
  // Switch queues before paging reads the target.
  feed.follow()
  paging.step('next')
}
function selectEpisode(index: number): void { paging.reset();handoffStart=0;feed.selectEpisode(index); drawer.value = '' }
watch(active, visible => { if (!visible) {flush();handoffStart=0} }, { flush: 'sync' })
watch(hasPlayback, attached=>{if(!attached){readyKey.value='';presentedKey.value=''}})
function backOverlay(event: Event): void {
  if(!active.value || showFavFolderModal.value)return
  if(!drawer.value&&!introExpanded.value && !selecting.value && !cleanScreen.value)return
  if(selecting.value){feed.cancelSelection();paging.reset()}
  else if(!drawer.value&&!introExpanded.value)cleanScreen.value=false
  event.preventDefault(); event.stopImmediatePropagation(); drawer.value = '';introExpanded.value=false
}
window.addEventListener('cczj:android-overlay-back', backOverlay)
onBeforeUnmount(() => window.removeEventListener('cczj:android-overlay-back', backOverlay))
</script>

<template>
  <section ref="stage" class="short-drama cczj-relative cczj-flex cczj-flex-col cczj-min-h-0 cczj-overflow-hidden" :class="{ 'cczj-short-drama-surface': !browsing && (!mobile || hasPlayback || selecting), 'short-drama-mobile': mobile, 'drama-drawer-open': !mobile && !!drawer, 'drama-watching':!mobile&&hasPlayback&&!!player?.isPlaying&&!drawer }" :data-cczj-chrome="!browsing && (url || selecting) ? 'cinema' : undefined" :data-cczj-media-active="hasPlayback ? 'true' : undefined" :data-cczj-no-tab-swipe="hasPlayback ? '' : undefined" @wheel="wheel">
    <ShortDramaTheatre v-show="browsing" :history-revision="historyRevision" :active="sceneActive && browsing" :mobile="mobile" @play="openSeries" @resume="resumeSeries" @random="randomPlay"/>
    <template v-if="!browsing">
    <header class="drama-header cczj-flex cczj-items-center cczj-justify-between cczj-gap-4" @pointerdown.stop>
      <div class="drama-heading cczj-flex cczj-items-center cczj-gap-5">
        <Button v-if="!mobile || entry" class="drama-return" variant="text" icon :aria-label="t('shortDrama.returnTheatre')" @click="showTheatre"><Icon name="chevron-left" :size="22"/></Button>
        <h1 v-if="!mobile">{{ t(series ? 'shortDrama.series' : 'shortDrama.forYou') }}</h1>
        <Button v-if="mobile && !entry" class="drama-mobile-tab drama-mobile-tab-active" variant="text" :aria-pressed="true" @click="discover">{{t('shortDrama.recommendTab')}}</Button>
        <Button v-if="mobile" class="drama-mobile-tab" variant="text" :aria-pressed="false" @click="showTheatre">{{t('shortDrama.theatre')}}</Button>
        <span v-if="mobile && series">{{ t(series ? 'shortDrama.series' : 'shortDrama.forYou') }}</span>
      </div>
      <div class="cczj-flex cczj-items-center cczj-gap-4">
        <div v-if="!mobile && hasPlayback" class="cczj-flex cczj-items-center cczj-gap-3">
          <span>{{t('player.autoNext')}}</span>
          <ToggleSwitch :model-value="autoNextEnabled" :ariaLabel="t('player.autoNext')" @update:model-value="toggleAutoNext"/>
        </div>
        <Button v-if="hasPlayback" variant="text" :aria-pressed="cleanScreen" @click="cleanScreen=!cleanScreen">{{t(cleanScreen?'shortDrama.showInfo':'shortDrama.clean')}}</Button>
        <Button v-if="hasPlayback" variant="text" icon :aria-label="t('settings.playback')" :title="t('settings.playback')" @click="player?.openPlaybackSettings()"><Icon name="settings" :size="20" /></Button>
        <Button class="drama-refresh" variant="text" :aria-label="t(series ? 'shortDrama.backToFeed' : 'shortDrama.refresh')" :title="t(series ? 'shortDrama.backToFeed' : 'shortDrama.refresh')" :disabled="!effectiveSource || loading || !!paging.preview.value" @click="series ? discover() : requestRefresh()"><Icon :name="series ? 'back' : 'refresh'" :size="20" /><span v-if="!mobile">{{ t(series ? 'shortDrama.backToFeed' : 'shortDrama.refresh') }}</span></Button>
      </div>
    </header>
    <div class="drama-stage cczj-flex cczj-flex-1 cczj-items-center cczj-justify-center cczj-min-h-0">
      <div class="drama-frame cczj-relative">
      <div class="drama-screen cczj-h-full cczj-relative cczj-overflow-hidden">
        <div ref="playbackSurface" class="drama-playback-surface cczj-h-full cczj-w-full">
        <RemoteImage v-if="hasPlayback && !presentedKey && video?.vod_pic && !paging.preview.value" :key="videoKey" :src="video.vod_pic" poster-thumbnail loading="eager" alt="" class="drama-start-cover cczj-absolute cczj-inset-0 cczj-w-full cczj-h-full cczj-pointer-events-none"/>
        <component :is="native ? NativeDramaPlayer : VideoPlayer" v-if="hasPlayback" ref="player" v-bind="native ? {nextUrl:feed.nextMedia?.ep_url,active} : {}" @fallback="fallback" presentation="portrait" :portrait-controls-host="mobile ? undefined : controlsHost" :portrait-presentation-host="stage" :portrait-controls-pinned="!!drawer || introExpanded" :url="url" :video-key="videoKey" :autoplay="true" :show-title-bar="false" :resolve-resume="history.resolveDbResumePosition" :resume-immediately="route.query.resume === '1' && (entry?.resumeNumber !== undefined ? entry.resumeNumber === episode?.ep_num : entry?.episodeIndex === episodeIndex)" @gesture-start="paging.contact" @swipe="paging.step" @swipe-progress="paging.drag" @swipe-cancel="paging.cancelDrag" @media-ready="onMediaReady" @media-presented="onPresented" @media-error="mediaFailed" @progress="progress" @ended="ended">
          <template #portrait-summary>
            <div class="drama-status-queue cczj-flex cczj-items-center cczj-gap-4 cczj-min-w-0"><span class="cczj-truncate">{{t(series ? 'shortDrama.series' : 'shortDrama.forYou')}} · {{t('shortDrama.currentEpisode',{num:episode?.ep_num??episodeIndex+1})}}</span></div>
          </template>
          <template #portrait-actions>
            <Button class="drama-status-episodes" variant="text" :aria-label="t('shortDrama.episodes')" @click="drawer='episodes'"><Icon name="list" :size="18"/><span>{{t('shortDrama.episodes')}}</span></Button>
          </template>
          <template #portrait-info>
            <div v-if="!cleanScreen" data-short-drama-info class="drama-info cczj-flex cczj-flex-col cczj-gap-2" @click.stop @dblclick.stop @pointerdown.stop>
              <div class="drama-caption cczj-flex cczj-items-center cczj-min-w-0 cczj-gap-3">
                <Button class="drama-caption-title cczj-min-w-0" variant="text" @click="drawer='intro'">
                  <span class="cczj-line-clamp-2">{{video?.vod_name}}</span><Icon name="chevron-right" :size="16"/>
                </Button>
                <Button v-if="mobile && !series" class="cczj-flex-shrink-0" variant="overlay" :disabled="loading || !!paging.preview.value" @click="feed.follow()">{{t('shortDrama.followSeries')}}</Button>
                <Button v-if="mobile" class="drama-action cczj-flex-shrink-0" variant="text" icon :disabled="favBusy" :aria-pressed="isFav" :aria-label="t(isFav?'detail.removeFav':'detail.addFav')" @click="toggleFavorite"><Icon name="star" :size="23"/></Button>
              </div>
              <div class="drama-series-strip cczj-flex cczj-items-center cczj-gap-3 cczj-rounded-lg">
                <Button class="drama-episodes cczj-flex-1 cczj-min-w-0" variant="text" :aria-label="t('shortDrama.selectEpisode',{episode:episodePosition})" @click="drawer='episodes'">
                  <Icon name="list" :size="18"/><span class="cczj-truncate">{{episodePosition}}</span>
                </Button>
                <Button v-if="episodeIndex + 1 < episodes.length" class="drama-play-next cczj-flex-shrink-0" variant="overlay" :disabled="loading || !!paging.preview.value" @click="nextInSeries">
                  {{t('shortDrama.nextEpisodeShort')}}<Icon name="play" :size="13"/>
                </Button>
              </div>
              <div v-if="!mobile && !series" class="cczj-flex cczj-flex-wrap cczj-items-center cczj-gap-4">
                <Button variant="text" :size="mobile?'md':'sm'" :disabled="loading" @click="feed.follow()">{{t('shortDrama.followSeries')}}</Button>
                <Button v-if="feed.preferences.undoItem" variant="text" :size="mobile?'md':'sm'" :loading="feed.preferences.busy" @click="feed.preferences.undo">{{t('shortDrama.undoDismiss')}}</Button>
                <Button variant="text" :size="mobile?'md':'sm'" :loading="feed.preferences.busy" :disabled="loading" @click="dismissRecommendation">{{t('shortDrama.notInterested')}}</Button>
                <Button v-if="feed.preferences.blocked.length" variant="text" :size="mobile?'md':'sm'" :disabled="feed.preferences.busy" @click="feed.preferences.restoreAll">{{t('shortDrama.restoreRecommendations',{count:feed.preferences.blocked.length})}}</Button>
              </div>
              <div v-if="completed" class="cczj-flex cczj-items-center cczj-gap-4">
                <span class="drama-position" role="status">{{ t('shortDrama.completed') }}</span>
                <Button variant="secondary" size="sm" @click="discover">{{ t('shortDrama.backToFeed') }}</Button>
              </div>
              <div v-if="!mobile" class="drama-info-row cczj-flex cczj-items-center cczj-gap-4">
                <div v-if="overview" class="drama-description cczj-min-w-0 cczj-flex-1">
                  <p class="drama-overview" :tabindex="introExpanded?0:undefined" :aria-label="t('shortDrama.intro')" @keydown.stop @keydown.escape.prevent="introExpanded=false" :class="{'cczj-line-clamp-2':!introExpanded,'drama-overview-expanded':introExpanded}">{{overview}}</p>
                  <Button class="drama-intro-toggle" variant="text" size="sm" :aria-expanded="introExpanded" @click="introExpanded=!introExpanded">{{t(introExpanded?'common.collapse':'common.expand')}}</Button>
                </div>

              </div>
            </div>
          </template>
        </component>
        <div v-else class="drama-placeholder cczj-h-full cczj-flex cczj-flex-col cczj-items-center cczj-justify-center cczj-gap-6" :aria-busy="preparing">
          <template v-if="preparing">
            <div role="status" class="cczj-flex cczj-flex-col cczj-items-center cczj-gap-4">
              <Spinner aria-hidden="true" />
              <span>{{ t('shortDrama.preparingHint') }}</span>
            </div>
            <Button variant="text" @click="showTheatre">{{ t('shortDrama.theatre') }}</Button>
          </template>
          <Empty v-else :title="error ? t('shortDrama.loadFailed') : t('shortDrama.empty')" :description="error || t(effectiveSource ? 'shortDrama.emptyHint' : 'shortDrama.noSource')">
            <Button v-if="feed.preferences.blocked.length" variant="text" :loading="feed.preferences.busy" @click="feed.preferences.restoreAll">{{t('shortDrama.restoreRecommendations',{count:feed.preferences.blocked.length})}}</Button>
            <Button v-if="effectiveSource" @click="feed.retry">{{ t('common.retry') }}</Button>
            <router-link v-if="!error" class="cczj-text-accent" to="/sources">{{ t('sidebar.sources') }}</router-link>
          </Empty>
        </div>
        </div>
        <div v-show="paging.preview.value" ref="pagingPreview" class="drama-neighbor cczj-absolute cczj-inset-0 cczj-pointer-events-none cczj-flex cczj-items-end" inert aria-hidden="true">
          <template v-if="neighborDisplay">
            <RemoteImage v-if="neighborDisplay.video.vod_pic" poster-thumbnail loading="eager" :key="neighborDisplay.video.vod_pic" :src="neighborDisplay.video.vod_pic" alt="" class="drama-neighbor-image cczj-absolute cczj-inset-0 cczj-w-full cczj-h-full" />
            <div class="drama-neighbor-info cczj-relative cczj-w-full">
              <h2 class="drama-title cczj-line-clamp-2">{{ neighborDisplay.video.vod_name }}</h2>
              <span v-if="neighborDisplay.episodeNumber">{{ t('shortDrama.currentEpisode', { num: neighborDisplay.episodeNumber }) }}</span>
            </div>
          </template>
        </div>
        </div>
      </div>
      <div v-if="selecting" class="drama-pull-status cczj-absolute cczj-flex cczj-items-center cczj-gap-4" @pointerdown.stop>
        <Spinner inline size="sm"/><Button variant="text" @click="feed.cancelSelection();paging.reset()">{{t('common.cancel')}}</Button>
      </div>
      <div v-else-if="error && hasPlayback" class="drama-pull-status cczj-absolute cczj-flex cczj-items-center cczj-gap-4" @pointerdown.stop>
        <span role="alert">{{t('shortDrama.loadFailed')}}</span><Button variant="text" @click="feed.retry">{{t('common.retry')}}</Button>
      </div>
      <div v-if="refreshing || paging.pullProgress.value > 0" class="drama-pull-status cczj-absolute cczj-flex cczj-items-center cczj-gap-4" @pointerdown.stop>
        <Spinner v-if="refreshing && motion.allows('feedback')" inline size="sm" aria-hidden="true" />
        <Icon v-else name="refresh" :size="18" :style="!refreshing && motion.allows('feedback') ? { transform: `rotate(${paging.pullProgress.value * 360}deg)` } : undefined" aria-hidden="true" />
        <span role="status">{{ pullLabel }}</span>
        <Button v-if="refreshing" class="drama-cancel-refresh" variant="text" :aria-label="t('shortDrama.cancelRefresh')" @click="feed.cancelRefresh()">{{ t('common.cancel') }}</Button>
      </div>
      <div v-if="!mobile" ref="controlsHost" class="drama-controls-host cczj-absolute cczj-inset-0 cczj-pointer-events-none" />
      <nav v-if="!mobile && video && !cleanScreen" class="drama-rail cczj-absolute cczj-flex cczj-flex-col cczj-items-center cczj-gap-6" :aria-label="navigationLabel" @pointerdown.stop @wheel.stop>
        <div v-if="items.length" class="drama-step-actions cczj-flex cczj-flex-col cczj-gap-3" :aria-label="navigationLabel">
          <Button class="drama-action" variant="text" :disabled="!canPrevious" :aria-label="previousLabel" @click="paging.step('previous')"><Icon name="chevron-up" :size="24"/><span>{{previousLabel}}</span></Button>
          <Button class="drama-action" variant="text" :disabled="!canNext" :aria-label="nextLabel" @click="paging.step('next')"><Icon name="chevron-down" :size="24"/><span>{{nextLabel}}</span></Button>
        </div>
        <Button class="drama-action" variant="text" :aria-expanded="drawer==='episodes'" @click="drawer='episodes'"><Icon name="list" :size="24"/><span>{{t('shortDrama.episodes')}}</span></Button>
        <Button class="drama-action" variant="text" :disabled="favBusy" :aria-pressed="isFav" :aria-label="t(isFav?'detail.removeFav':'detail.addFav')" @click="toggleFavorite"><Icon name="star" :size="25"/><span>{{t('sidebar.favorites')}}</span></Button>
        <Button class="drama-action" variant="text" :aria-label="t('shortDrama.intro')" :aria-expanded="drawer==='intro'" @click="drawer='intro'"><Icon name="info" :size="25"/><span>{{t('shortDrama.intro')}}</span></Button>
      </nav>
    </div>
    <CczjMobilePlayerDrawer v-if="active" class="cczj-short-drama-surface" :open="!!drawer" :title="t('shortDrama.title')" :fullscreen="false" :contained="!mobile" :host="stage" :placement="mobile ? 'bottom' : 'right'" :initial-height="72" solid lazy @close="drawer = ''">
      <div class="drama-drawer-content cczj-flex cczj-flex-col cczj-gap-4 cczj-h-full cczj-min-h-0">
        <div class="drama-drawer-heading cczj-flex cczj-items-center cczj-gap-6 cczj-flex-shrink-0">
          <RemoteImage v-if="video?.vod_pic" class="drama-cover cczj-flex-shrink-0" poster-thumbnail :src="video.vod_pic" alt="" />
          <div class="cczj-flex-1 cczj-min-w-0">
            <h2 class="drama-drawer-title cczj-line-clamp-2">{{ video?.vod_name }}</h2>
            <span class="drama-position">{{episodePosition}}</span>
          </div>
          <Button variant="text" icon class="drama-action cczj-flex-shrink-0" :disabled="favBusy" :aria-pressed="isFav" :aria-label="t(isFav?'detail.removeFav':'detail.addFav')" @click="drawer='';toggleFavorite()"><Icon name="star" :size="22"/></Button>
        </div>
        <Segment class="cczj-flex-shrink-0" :model-value="drawerContent" :options="[{value:'episodes',label:t('shortDrama.episodes')},{value:'intro',label:t('shortDrama.intro')}]" @update:model-value="drawer=$event==='intro'?'intro':'episodes'"/>
        <template v-if="drawerContent==='intro'">
        <div v-if="mobile && !series" class="cczj-flex cczj-flex-wrap cczj-gap-3">
          <Button variant="secondary" :loading="feed.preferences.busy" @click="drawer='';dismissRecommendation()">{{t('shortDrama.notInterested')}}</Button>
          <Button v-if="feed.preferences.undoItem" variant="text" @click="feed.preferences.undo">{{t('shortDrama.undoDismiss')}}</Button>
          <Button v-if="feed.preferences.blocked.length" variant="text" @click="feed.preferences.restoreAll">{{t('shortDrama.restoreRecommendations',{count:feed.preferences.blocked.length})}}</Button>
        </div><p class="drama-full-overview">{{overview||t('shortDrama.noIntro')}}</p><Button class="cczj-flex-shrink-0" @click="openDetails">{{t('shortDrama.fullDetails')}}</Button></template>
        <ShortDramaCatalog v-else :episodes="episodes" :current="episodeIndex" :open="drawer === 'episodes'" :progress="history.getEpWatchPct" @select="selectEpisode" />
      </div>
    </CczjMobilePlayerDrawer>
    <FavFolderModal v-if="active" appearance="player" v-model="showFavFolderModal" :busy="favBusy" :teleport-to="overlayHost" @confirm="confirmAddToFolder" />
    </template>
    <div ref="overlayHost" />
  </section>
</template>

<style scoped>
.short-drama { height: 100%; color: var(--text-primary); --cczj-player-contained-width: min(360px,45%); }
.short-drama.cczj-short-drama-surface { background: var(--cczj-drama-chrome); }
.drama-header { @apply cczj-absolute cczj-flex-shrink-0; inset: 0 0 auto; z-index: 40; padding: 12px 24px 36px; pointer-events: none; }
.cczj-short-drama-surface .drama-header { background: linear-gradient(#0007,transparent); }
.drama-header,.drama-rail { transition:opacity var(--cczj-motion-normal); }
.drama-watching .drama-header { opacity:.55; }
.drama-watching .drama-rail { opacity:.55; }
.drama-watching .drama-header:hover,.drama-watching .drama-header:focus-within,.drama-watching .drama-rail:hover,.drama-watching .drama-rail:focus-within { opacity:1; }
.short-drama:not(.short-drama-mobile) .drama-header > div:last-child { @apply cczj-min-w-0 cczj-flex-wrap cczj-justify-end; }
.drama-header > * { @apply cczj-pointer-events-auto; }
.drama-heading h1 { margin: 0; font-size: calc(18rem / 14); font-weight: 600; letter-spacing: .02em; }
.drama-heading > span { color: var(--text-muted); font-size: calc(12rem / 14); }
.drama-return { min-width: 48px; min-height: 48px; border-radius: 50%; background: var(--bg-hover); color: var(--text-secondary); }
.drama-mobile-tab { @apply cczj-relative; min-height: 44px; padding: 4px 0; font-size: calc(17rem / 14); font-weight: 400; color: var(--text-secondary); }
.drama-mobile-tab-active { color: var(--text-primary); font-weight: 600; }
.drama-mobile-tab-active::after { content: ''; @apply cczj-absolute cczj-bottom-0; left: calc(50% - 9px); width: 18px; height: 2px; background: currentColor; }
.drama-refresh { min-width: 44px; min-height: 44px; color: var(--text-secondary); font-weight: 400; }
.drama-stage { @apply cczj-relative; container-type: size; padding: 0 76px 44px; }
.drama-frame { @apply cczj-flex-shrink-0; width: min(calc(100cqh * 9 / 16),100cqw); aspect-ratio: 9 / 16; }
.drama-screen { width: 100%; }
.cczj-short-drama-surface .drama-playback-surface { background: var(--cczj-drama-chrome,#18191c); }
.drama-neighbor { z-index: 30; background: var(--cczj-drama-chrome,#18191c); transform: translateY(100%); }
.drama-neighbor-image { object-fit: cover; }
.drama-neighbor-info { padding: 32px 16px; background: linear-gradient(transparent, #000c); }
.drama-pull-status { z-index: 31; top: 70px; left: 50%; transform: translateX(-50%); min-height: 40px; padding: 0 12px; border-radius: 24px; background: var(--cczj-drama-chrome,#18191c); color: var(--text-primary); @apply cczj-whitespace-nowrap; }
.drama-cancel-refresh { min-height: 44px; }
.cczj-short-drama-surface .drama-screen { background: var(--cczj-drama-chrome); }
.drama-screen :deep(.portrait-player) { background: var(--cczj-drama-chrome); }
.drama-screen :deep(.native-video) { background: var(--cczj-drama-chrome); }
.drama-drawer-open .drama-stage,.drama-drawer-open .drama-header { margin-right: var(--cczj-player-contained-width); }
.drama-placeholder { padding: 16px; text-align: center; }
.drama-info { @apply cczj-min-w-0 cczj-w-full; text-shadow: 0 1px 5px #0009; transition: opacity .15s; }
.short-drama:not(.short-drama-mobile) .drama-info { max-width:min(400px,calc(100% - 96px)); }
.short-drama:not(.short-drama-mobile) .drama-title { font-size: calc(16rem / 14); }
.short-drama:not(.short-drama-mobile) .drama-info-row { @apply cczj-items-end; gap: 8px; }
.short-drama:not(.short-drama-mobile) .drama-intro :deep(.ui-btn__content) { @apply cczj-items-end; }
.drama-overview { margin:0;color:#e4e4e7;font-size:calc(14rem / 14);line-height:1.65;overflow-wrap:anywhere; }
.drama-overview:focus-visible { outline:2px solid currentColor;outline-offset:3px; }
.drama-overview-expanded { max-height:min(24vh,180px);@apply cczj-overflow-y-auto;overscroll-behavior:contain; }
.drama-intro-toggle { color:#fff; }
.drama-full-overview { @apply cczj-flex-1 cczj-min-h-0 cczj-overflow-y-auto;margin:0;line-height:1.85;white-space:pre-wrap;overflow-wrap:anywhere; }
.drama-series-strip { background:#ffffff1a; padding:0 4px 0 10px; }
.drama-play-next { min-height:44px; padding-inline:12px; border-radius:22px; }
.drama-episodes { @apply cczj-justify-start; min-height: 44px; padding: 4px 0; font-size: calc(13rem / 14); font-weight: 500; color: #ffffffe6; }
.drama-episodes :deep(.ui-btn__content) { @apply cczj-min-w-0 cczj-max-w-full; }
.drama-rail { @apply cczj-overflow-y-auto; max-height:calc(100% - 144px); top:50%;right:20px;transform:translateY(-50%);z-index:32; }
.drama-step-actions { padding-bottom:12px;border-bottom:1px solid #ffffff26; }
.drama-action { min-width: 52px; min-height: 60px; padding: 6px; color: #ffffffe6; }
.drama-action :deep(.ui-btn__content) { @apply cczj-flex-col cczj-gap-3; font-size: calc(12rem / 14); font-weight: 400; }
.drama-action:focus-visible { outline:2px solid currentColor;outline-offset:2px; }
.drama-action[aria-pressed=true] { color: #facc15; }
.drama-position { font-size: calc(12rem / 14); color: #ffffffb3; }
.drama-drawer-title { margin: 0; font-size: calc(17rem / 14); font-weight: 600; line-height: 1.5; overflow-wrap: anywhere; }
@media(max-height:520px){
  .drama-drawer-content { @apply cczj-overflow-y-auto; }
  .drama-drawer-content :deep(.drama-catalog) { min-height:230px; }
  .drama-full-overview { min-height:96px; }
}
.drama-cover { width: 44px; height: 60px; border-radius: 6px; object-fit: cover; }
.short-drama:not(.short-drama-mobile) .drama-header,.drama-rail,.drama-overview,.drama-full-overview,.drama-status-queue,.drama-status-episodes { font-family:system-ui,sans-serif; }
@media(max-width:760px){.short-drama:not(.short-drama-mobile) .drama-header { padding-inline:8px; @apply cczj-gap-2; }.short-drama:not(.short-drama-mobile) .drama-info { max-width:calc(100% - 96px); }.drama-rail { right:8px; }}
@media(max-height:620px){.drama-rail { gap:8px; }.drama-action { min-height:44px;padding:2px; }.drama-step-actions { gap:0;padding-bottom:4px; }}
.short-drama-mobile .drama-stage { padding: 0; }
.short-drama-mobile .drama-frame { width: 100%; height: 100%; aspect-ratio: auto; }
.short-drama-mobile .drama-screen { border-radius: 0; }
.short-drama-mobile .drama-header { padding: max(4px,env(safe-area-inset-top,0px)) max(10px,env(safe-area-inset-right,0px)) 24px max(10px,env(safe-area-inset-left,0px)); }
.short-drama-mobile .drama-header > div { @apply cczj-gap-2 cczj-min-w-0 cczj-flex-wrap; }
.short-drama-mobile .drama-header .ui-btn { min-height:44px; padding-inline:6px; }
.drama-caption .ui-btn { min-height:44px; padding-inline:4px; }
.drama-caption-title { color:inherit; padding:0; @apply cczj-text-left cczj-justify-start cczj-font-semibold; font-size:calc(16rem / 14); }
.drama-caption-title :deep(.ui-btn__content) { @apply cczj-min-w-0 cczj-max-w-full; white-space:normal; }
.drama-start-cover { z-index:1; object-fit:contain; }
.drama-caption .drama-action,.drama-drawer-heading .drama-action { min-width:44px; min-height:44px; }
.short-drama-mobile .drama-caption-title { @apply cczj-flex-1; }
@media(max-width:380px){.drama-caption { @apply cczj-flex-wrap; }.drama-caption-title { min-width: 96px; }}
.short-drama-mobile.cczj-short-drama-surface .drama-header { background: linear-gradient(#000b,transparent); }
.short-drama-mobile .drama-heading h1 { font-size: calc(18rem / 14); }
.short-drama-mobile .drama-heading > span { font-size: calc(12rem / 14); }
.short-drama-mobile .drama-title { font-size: calc(17rem / 14); }
.short-drama-mobile .drama-info-row { gap: 12px; }
.short-drama-mobile .drama-stage { touch-action: none; @apply cczj-select-none; }
.short-drama-mobile .drama-return { min-width: 44px; min-height: 44px; background: transparent; }
</style>
