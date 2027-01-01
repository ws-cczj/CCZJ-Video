<script setup lang="ts">
import { recordTimeline } from '../diagnostics/session'
import { defineAsyncComponent, ref, nextTick, onMounted, onBeforeUnmount, watch, computed } from 'vue'
import PlayerSubtitleControls from '../player/views/PlayerSubtitleControls.vue'
import PlayerPreferencesControls from '../player/views/PlayerPreferencesControls.vue'
import PlayerDisplayPreferences from '../player/views/PlayerDisplayPreferences.vue'
import PlayerAdReportControls from '../player/views/PlayerAdReportControls.vue'
import PlayerQualityControls from '../player/views/PlayerQualityControls.vue'
import PortraitPlayerControls from '../player/views/PortraitPlayerControls.vue'
import Icon from './Icon.vue'
import { Button, Modal, MotionTransition } from './ui'
import { TsCache } from '../utils/tsCache'
import type { BlockedSegment } from '../utils/ts-cache/prefetch'
import { usePerfStore } from '../stores/perf'
import { usePluginStore } from '../stores/plugins'
import { preparePlayback } from '../player/preparation'
import { recordDiagnosticEvent } from '../diagnostics/recording'
import { registerPlayerResourceSnapshot } from '../diagnostics/browserResources'
import { createPlayerEvents } from '../diagnostics/playerEvents'
import { createPlayerTrace } from '../diagnostics/architecture'
import { releasePlayerAnimations } from '../player/releaseAnimations'
import { usePlaybackPreferences } from '../player/usePlaybackPreferences'
import { sizeVideoPicture, type VideoPictureSize } from '../utils/videoLayout'
import { usePlayerOsd } from '../player/usePlayerOsd'
import { useSubtitles } from '../player/useSubtitles'
import { useThumbnailScrubber } from '../player/useThumbnailScrubber'
import { useVideoQuality } from '../player/useVideoQuality'
import { playbackResumeKey, usePlaybackResume } from '../player/usePlaybackResume'
import { usePlayerChrome } from '../player/usePlayerChrome'
import { useAdReport } from '../player/useAdReport'
import { usePlaybackTelemetry } from '../player/usePlaybackTelemetry'
import { createPlaybackControl } from '../player/playbackControl'
import { usePlaybackInterruptions } from '../player/usePlaybackInterruptions'
import { createPlaybackSession, type PlaybackCheckpoint } from '../player/playbackSession'
import { usePlayerPresentationMode } from '../player/usePlayerPresentationMode'
import { useVideoInfo, type StreamVariantInfo } from '../player/useVideoInfo'
import { contiguousMediaEnd, mergeMediaRanges, readMediaRanges, type MediaRange } from '../player/mediaRanges'
import { formatPlaybackTime as fmt } from '../player/videoInfoFormat'
import { createPlaybackSource } from '../player/hls/playbackSource'
import { resumeStreaming } from '../player/hls/resumeStreaming'
import mobileVideoPoster from '../mobile/assets/player-poster.svg'
import loadingGif from '../assets/videos/loading.gif'
import pauseImg from '../assets/images/pause.png'
import { useI18n } from 'vue-i18n'
import { tr } from '../locales'
import { useMobilePlayerGestures } from '../mobile/useMobilePlayerGestures'
import { createPlayerPlatform } from '../player/platform'
import { normalizeApiError } from '../api/errors'
import type { MobileChromeHandle, CastPlaybackState } from '../player/views/controlState'
import { usePlayerVolume } from '../player/usePlayerVolume'
import { WriteLog } from '../api/app'
import PlayerDanmakuButtons from '../player/danmaku/PlayerDanmakuButtons.vue'
const PlayerDanmaku=defineAsyncComponent(()=>import('../player/danmaku/PlayerDanmaku.vue'))
const danmakuRef=ref<InstanceType<typeof PlayerDanmaku>|null>(null)
const PlayerDesktopControls = defineAsyncComponent(()=>import('../player/views/PlayerDesktopControls.vue'))
const desktopControls=ref<{engaged:boolean;close:()=>void}|null>(null)
const CczjMobilePlayerChrome=defineAsyncComponent(()=>import('../mobile/CczjMobilePlayerChrome.vue'))
const mobileChrome=ref<MobileChromeHandle|null>(null)
async function openDanmakuSettings():Promise<void>{
  mobileChrome.value?.close()
  await nextTick()
  danmakuRef.value?.open(wrapperRef.value)
}
const CczjMobileGestureOverlay = defineAsyncComponent(()=>import('../mobile/CczjMobileGestureOverlay.vue'))

const PlayerEnhancementWarning=defineAsyncComponent(()=>import('../player/views/PlayerEnhancementWarning.vue'))
const PlayerVideoInfoDialog=defineAsyncComponent(()=>import('../player/views/PlayerVideoInfoDialog.vue'))
const PlayerShortcutDialog=defineAsyncComponent(()=>import('../player/views/PlayerShortcutDialog.vue'))
const infoDialogVisited=ref(false),shortcutDialogVisited=ref(false)
const platform = createPlayerPlatform()
const mobile = platform.profile.ui === 'mobile'
const mobileMoreCategory=computed(()=>mobileChrome.value?.category??'quality')
const mobileMoreTarget = ref<HTMLElement | null>(null)
const desktopToolsTarget=ref<HTMLElement|null>(null)

const props = withDefaults(defineProps<{
  url: string
  presentation?: 'portrait'
  portraitControlsHost?: HTMLElement
  portraitPresentationHost?: HTMLElement
  portraitControlsPinned?:boolean
  autoplay?: boolean
  hasPrev?: boolean
  hasNext?: boolean
  videoKey?: string
  continuation?: PlaybackCheckpoint & {key:string}
  danmakuKey?:string
  mediaTitle?:string
  mediaYear?:string
  mediaKind?:string
  episodeLabel?:string
  showTitleBar?: boolean
  title?: string
  isFav?: boolean
  favBusy?: boolean
  doubanId?: string
  /** 取当前集在后端 watch_history 里的位置（秒），本地缓存缺失时兜底 */
  resumeImmediately?: boolean
  resolveResume?: () => Promise<number>
}>(), {
  autoplay: true,
  hasPrev: false,
  hasNext: false,
  videoKey: '',
  danmakuKey:'',mediaTitle:'',mediaYear:'',mediaKind:'',episodeLabel:'',
  showTitleBar: true,
  title: '',
  isFav: false,
  favBusy: false,
  doubanId: '',
  resolveResume: undefined,
})

const portrait = props.presentation === 'portrait'
const portraitContent = ref(false)
const emit = defineEmits(['back', 'prev', 'next', 'toggleFavorite', 'toggleAutoplay', 'showComments', 'swipe', 'swipe-progress', 'swipe-cancel', 'gesture-start', 'media-ready', 'media-presented', 'media-error', 'progress', 'ended'])
const mediaSession = createPlaybackSession()
const { t } = useI18n()
const perf = usePerfStore()
const playerTrace = createPlayerTrace()
const playerEvents = createPlayerEvents(playerTrace.id)
let mediaLoadStarted=performance.now(),firstPlayingLogged=false
let firstPresented=false
let mediaLoad = 0
const exportedStartupStages = new Set([
  'player_resume_loaded', 'player_source_attached', 'player_playlist_request', 'player_manifest_parsed',
  'player_level_loaded', 'player_first_fragment_loaded', 'player_metadata_loaded', 'player_autoplay_requested',
  'player_autoplay_blocked', 'player_media_playing', 'player_first_presented_frame',
])
function logStartup(kind:string,data:Record<string,unknown>={}):void {
  const detail={player_session_id:playerTrace.id,media_load:mediaLoad,elapsed_ms:Math.round(performance.now()-mediaLoadStarted),...data}
  if (kind === 'player_media_load') playerEvents.event(kind, detail)
  else if (exportedStartupStages.has(kind)) {
    const operation = kind === 'player_playlist_request' ? `${kind}.${data.operation}` : kind
    playerEvents.event('player_startup', {...detail, operation})
  }
  void WriteLog({level:'INFO',source:'player',message:`[player.startup] ${kind}`,detail:JSON.stringify(detail)}).catch(()=>{})
}

function mediaHost(url:string):string {try{return new URL(url).hostname}catch{return ''}}

const wrapperRef = ref<HTMLDivElement>()
const mobileControlStackRef = ref<HTMLDivElement>()
const mobileControlHeight = ref(56)
const videoElement = ref<HTMLVideoElement|null>(null)
const pictureSize = ref<VideoPictureSize>()
const errorMsg = ref('')
watch(errorMsg, message => { if (message) emit('media-error') })
const showNetworkError = ref(false)
type Continuation = PlaybackCheckpoint
let continuationState: Continuation | undefined
let consumedHandoff: typeof props.continuation
let lastCheckpoint: Continuation | undefined
function checkpoint(): Continuation | undefined {
  const video=getVideoEl()
  return video && Number.isFinite(video.currentTime) ? {position:casting.value&&castState.value?.hasPosition?castState.value.position:video.currentTime,rate:gestures.boosting.value?video.defaultPlaybackRate:video.playbackRate,paused:errorMsg.value&&lastCheckpoint?lastCheckpoint.paused:video.paused,muted:video.muted,volume:video.volume} : lastCheckpoint
}
const recoveryVisible=ref(false)
let recoveryTimer: ReturnType<typeof setTimeout> | undefined
function clearRecovery(): void { clearTimeout(recoveryTimer);recoveryTimer=undefined;recoveryVisible.value=false }
function clearNetworkErrTimer(): void { source.cancelNetworkTimeout() }
function retryPlayback(): void {
  if(casting.value){mobileChrome.value?.toggle('cast');return}
  const video = getVideoEl()
  if (!video || !props.url) return
  const state=errorMsg.value && lastCheckpoint ? { ...lastCheckpoint } : checkpoint()
  if(state&&!lastCheckpoint&&(portrait||autoPlayEnabled.value))state.paused=false
  errorMsg.value = ''
  showNetworkError.value = false
  loadHls(video, props.url, state)
}

const playing = ref(false)
const current = ref(0)
const duration = ref(0)
const speed = ref(1)
const {isFullscreen,isPiP,fullscreenBusy,toggleFullscreen,togglePiP,setFullscreenLocked} = usePlayerPresentationMode({
  platform,wrapperRef,video:getVideoEl,visible:keepVisible,
  fullscreenRoot:()=>props.portraitPresentationHost ?? wrapperRef.value,
  fullscreenOrientation:()=>{
    const video=getVideoEl()
    return video&&video.videoWidth>0&&video.videoHeight>0
      ? video.videoHeight>video.videoWidth?'portrait':'landscape'
      : portrait?'portrait':'landscape'
  },
  beforeFullscreen:()=>{cancelDesktopClick();cancelMobileTap();gestures.cancel();mobileScrubTime.value=-1;portraitScrubTime.value=-1;mobileChrome.value?.close()},
  failure:(operation,error)=>{
    playerEvents.issue(operation,error instanceof Error?error.name:'PLATFORM_OPERATION_FAILED',false)
    if(operation==='pip'){
      const code=normalizeApiError(error).code
      qualityToastText.value=t(code==='PERMISSION_DENIED'?'mobile.pipPermissionDenied':code==='UNSUPPORTED'?'mobile.pipUnavailable':'mobile.pipFailed')
    } else qualityToastText.value=t('player.fullscreenFailed')
  },
  unavailable:capability=>{qualityToastText.value = t(capability==='pip'?'mobile.pipUnavailable':'player.fullscreenUnavailable')},
})
const chrome=usePlayerChrome({mobile,playing,root:()=>props.portraitPresentationHost??wrapperRef.value,
  pinned:()=>!!props.portraitControlsPinned||mobileControlsPinned.value||!!desktopControls.value?.engaged||!!danmakuRef.value?.engaged,
  leaveBlocked:()=>!!desktopControls.value?.engaged||qualityOpen.value||!!danmakuRef.value?.engaged,
})
const {showControls,engaged:mobileControlsEngaged,mouseInside,controlsVisible,toggleShow,onMouseLeave}=chrome
function keepVisible():void {chrome.keepVisible()}
function revealMobileControls():void {chrome.reveal()}
watch(()=>props.portraitPresentationHost,(host,_previous,cleanup)=>{
  if(mobile||!host)return
  const move=(event:PointerEvent)=>{
    mouseInside.value=true
    const bounds=host.getBoundingClientRect()
    if(!playing.value||event.clientY>=bounds.bottom-100||desktopControls.value?.engaged)keepVisible()
  }
  host.addEventListener('pointermove',move)
  host.addEventListener('pointerleave',onMouseLeave)
  cleanup(()=>{host.removeEventListener('pointermove',move);host.removeEventListener('pointerleave',onMouseLeave)})
},{immediate:true,flush:'post'})
const loading = ref(true)
const accessoriesReady = ref(false), prepared = ref(false)
let preparingAccessories = false, settleDanmaku: ((status:string) => void) | undefined
const videoReady = ref(false)

// 弹出面板状态（音量和倍速）
const showPlaybackSettings = ref(false)
const showVideoInfo = ref(false)
const showShortcutModal = ref(false)
watch(showVideoInfo,open=>{if(open)infoDialogVisited.value=true})
watch(showShortcutModal,open=>{if(open)shortcutDialogVisited.value=true})

const m3u8StreamInfo = ref<StreamVariantInfo[]>([])
const {showReportAd,reportAdDomains,reportAdToast,toggleReportAd,doReportAd}=useAdReport(()=>props.url)


// ========= 外挂字幕 =========
const subtitleFileRef = ref<HTMLInputElement | null>(null)
const {
  showSubtitlePanel,
  subtitleCues,
  subtitleName,
  subtitleVisible,
  subtitleError,
  activeSubtitle,
  openSubtitlePicker,
  onSubtitleFileChosen,
  clearSubtitle,
} = useSubtitles({ current, fileInput: subtitleFileRef })

// Legacy flags use versioned vp_settings; hold speed and picture fit are durable SQLite settings.
const {settings,autoPlayEnabled,autoNextEnabled,autoResume:mobileAutoResume,toggleAutoPlay,toggleAutoNext,
  toggleAutoResume:toggleMobileAutoResume,holdSpeed,pictureFit,setHoldSpeed,setPictureFit}=usePlaybackPreferences(()=>props.autoplay,()=>emit('toggleAutoplay'))
const portraitFits = ref(false)
const effectivePictureFit=computed(()=>pictureFit.value==='auto'
  ? (mobile && portrait && portraitContent.value && portraitFits.value ? 'cover' : 'contain')
  : pictureFit.value)
const {read:readSetting,write:writeSetting}=settings
const {volume,muted,restorePlaybackVolume,setMobileVolume,onWheel,toggleMute,onVolumeInput,
 showVolumeToastRef,showVolumeToast,toastVolumePct}=usePlayerVolume({platform,video:getVideoEl,visible:keepVisible,settings})

// ========= 画质模式与增强管线 =========
// 模式：原高清 / 动画增强 M·L / 影视增强 / 扩展包着色器档位（useVideoQuality）。
const {
  qualityOpen,
  qualityMode,
  qualityOptions,
  qualityDropdownValue,
  onQualityChange,
  showAiWarning,
  confirmAiMode,
  cancelAiMode,
  qualityToastText,
  compareEnabled,
  compareSplit,
  toggleEnhancementCompare,
  updateEnhancementCompare,
  effectiveQualityLabel,
  onMediaReady,
  notifySeeked,
  syncEnhancementOutput,
  resetPipeline,
  pipelineActive,
} = useVideoQuality({
  getVideoEl,
  sourceHeight: () => pictureSize.value?.sourceHeight ?? 0,
  wrapperRef,
  settings: { read: readSetting, write: writeSetting },
  keepVisible,
})
function selectMobileQuality(value: string | number): void {
  onQualityChange(value)
  if (showAiWarning.value) mobileChrome.value?.close('more')
  keepVisible()
}

const resume = usePlaybackResume({
  canSave:()=>!casting.value||castState.value?.hasPosition===true,
  progress:()=>casting.value&&castState.value?.hasPosition?{position:castState.value.position,duration:castState.value.duration||duration.value}:undefined,
  getVideo: getVideoEl,
  getKey: () => playbackResumeKey(props.videoKey, props.url),
  resolveResume: () => props.resolveResume?.(),
  shouldResume: () => props.resumeImmediately === true,
  settings: { read: (key, fallback) => portrait && key === 'auto_resume_jump' ? '1' : readSetting(key, fallback), write: writeSetting },
})
const { savedTime, showResumePrompt, resumeRemainSec, dismissResumePrompt,
  flushPendingSeek, jumpToSavedTime } = resume

// 计算进度百分比（给 CSS 用）
const progressPct = computed(() => {
  const d = duration.value
  if (!d || d <= 0) return 0
  const pct = (current.value / d) * 100
  return Math.max(0, Math.min(100, pct))
})

const mediaRanges = ref<MediaRange[]>([])
const bufferRanges = computed(() => {
  const total = duration.value
  if (casting.value || !Number.isFinite(total) || total <= 0) return []
  return mergeMediaRanges([...mediaRanges.value, ...cachedRanges.value], total)
    .map(([start, end]) => ({ left: start / total * 100, width: (end - start) / total * 100 }))
})
function updateBuffer(): void {
  if(casting.value){mediaRanges.value=[];TsCache.setPlaybackBufferAhead(0);return}
  const v = getVideoEl()
  mediaRanges.value = v ? readMediaRanges(v.buffered) : []
  if (v) {
    const initial = v.readyState < 2 && !prepared.value
    TsCache.updatePlaybackState({ position: v.currentTime, rate: v.playbackRate, paused: v.paused && !initial,
      seeking: v.seeking, waiting: (!v.paused || initial) && v.readyState < 3, buffered: mediaRanges.value })
  }
  if (!v || !v.duration || v.duration <= 0) {
    TsCache.setPlaybackBufferAhead(0)
    return
  }
  const end = contiguousMediaEnd(mediaRanges.value, v.currentTime)
  TsCache.setPlaybackBufferAhead(Math.max(0, end - v.currentTime), v.playbackRate)
}

// 缓存监控
const telemetry=usePlaybackTelemetry({video:getVideoEl,url:()=>props.url,cachedBitrate:()=>extractBitrateFromCachedTs(),
  stall:(phase,detail)=>logStartup(`player_buffering_${phase}`,detail)})
const {cacheStats,cachedRanges,loadingCached,loadingTotal,loadingSpeed,loadingElapsed,startLoadingStats,stopLoadingStats,
  resetPerfBaseline,alignPlaybackClock,endStall}=telemetry
const { videoInfo, extractBitrateFromCachedTs } = useVideoInfo({
  getVideoEl, getUrl: () => props.url, duration, current, muted, volume, speed,
  streams: m3u8StreamInfo, cacheStats, qualityLabel: effectiveQualityLabel, t,
})

// ------ 工具 ------

function isHls(u: string): boolean {
  return /\.m3u8(\?|$)/i.test(u || '')
}

// ------ 获取 video 元素 ------
function getVideoEl(): HTMLVideoElement | null {
  return videoElement.value
}

const playback = createPlaybackControl({
  getVideo: getVideoEl,
  onMuted: () => { muted.value = true },
  onUnsupported: () => { errorMsg.value = t('player.errFormatUnsupported'); loading.value = false },
  autoplay: {
    session: mediaSession,
    ready: () => interruptions.allowed() && !continuationState?.paused && !casting.value && resume.ready() && prepared.value && videoReady.value,
    enabled: () => portrait || autoPlayEnabled.value,
    state: state => {
      if (state === 'requested') logStartup('player_autoplay_requested')
      else { loading.value = false; logStartup('player_autoplay_blocked') }
    },
  },
})
const { starting: autoplayStarting, tryAutoplay } = playback
function safePlay(auto: boolean) { return interruptions.allowed()?playback.play(auto):Promise.resolve('interrupted' as const) }
const interruptions=usePlaybackInterruptions({video:getVideoEl,current:()=>mediaSession.capture().current,pip:()=>isPiP.value||document.body.dataset.playerPip==='1',
  play:()=>{if(!casting.value)void safePlay(false)},
  retryAutoplay:()=>{const video=getVideoEl();if(video)tryAutoplay(video)},
  cancel:()=>{playback.cancel();gestures.cancel();clearRecovery()},
  save:()=>resume.save(),
})
const casting=ref(false)
const castState=ref<CastPlaybackState|null>(null)
function updateCastStatus(value:CastPlaybackState):void {
  castState.value=value
  if(casting.value&&value.hasPosition){
    resume.save()
    if(resume.canPersist())emit('progress',value.position,value.duration||duration.value)
  }
}
function setCasting(active:boolean,position?:number):void {
  recordTimeline('ui.lifecycle',{name:active?'cast.local_suspend':'cast.local_released'})
  casting.value=active
  if(!active){
    const video=getVideoEl()
    if(video&&position!==undefined&&Number.isFinite(position)&&video.readyState>=1){
      video.currentTime=Math.max(0,Math.min(position,Number.isFinite(video.duration)?video.duration:position))
      current.value=video.currentTime
      resume.save()
      if(resume.canPersist())emit('progress',video.currentTime,video.duration,true)
    }
    castState.value=null
    return
  }
  playback.cancel()
  const video=getVideoEl()
  video?.setAttribute('data-autoplay-done','1')
  video?.pause()
  source.suspend()
  interruptions.cancelResume();clearRecovery();resume.dismissResumePrompt()
  playing.value=false;loading.value=false
}
watch(autoPlayEnabled,enabled=>{if(enabled){const video=getVideoEl();if(video){video.removeAttribute('data-autoplay-done');tryAutoplay(video)}}})
function continueWatching():void {
  if(casting.value){mobileChrome.value?.toggle('cast');return}
  interruptions.intent(true)
  if(continuationState)continuationState.paused=false
  casting.value=false
  playback.cancel()
  jumpToSavedTime(false)
  const video=getVideoEl()
  if(!video)return
  if(!prepared.value){video.removeAttribute('data-autoplay-done');playback.requestResume();return}
  if(video.paused){video.setAttribute('data-autoplay-done','1');void safePlay(false)}
}
function onDanmakuPrepared(key:string,status:string):void {
  if(key!==props.danmakuKey)return
  playerEvents.event('player_danmaku_availability',{status})
  settleDanmaku?.(status)
}
async function prepareAccessories():Promise<void> {
  if(preparingAccessories)return
  preparingAccessories=true
  const session=mediaSession.capture()
  await preparePlayback({
    signal:session.signal,
    stage:stage=>logStartup('player_preparation',{stage}),
    accessories:async()=>{if(portrait)return;await initThumbSampler();await usePluginStore().ensureLoaded();if(session.current())onMediaReady()},
    danmaku:()=>{
      if(!props.danmakuKey)return Promise.resolve()
      const pending=new Promise<string>(resolve=>{settleDanmaku=resolve})
      accessoriesReady.value=true
      return pending
    },
    timeout:stage=>logStartup('player_preparation_deferred',{stage}),
  })
  if(!session.current())return
  settleDanmaku=undefined
}

function settleMediaReadiness(video: HTMLVideoElement): void {
  flushPendingSeek()
  if (!resume.ready() || video.seeking || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || video.videoWidth === 0) return
  videoReady.value = true
  if (prepared.value) { tryAutoplay(video); return }
  prepared.value = true
  loading.value = false
  stopLoadingStats()
  emit('media-ready', props.videoKey)
  if (portrait) {
    const key = props.videoKey
    // Some hosts do not deliver a presentation callback when paused or
    // autoplay is blocked. Leave the play and retry controls accessible.
    if (typeof video.requestVideoFrameCallback !== 'function') emit('media-presented', key, false)
    else mediaSession.later(() => {
      if (!firstPresented && prepared.value && key === props.videoKey) emit('media-presented', key, false)
    }, 450)
  }
  tryAutoplay(video)
  void prepareAccessories()
}

const segmentIssue = ref<BlockedSegment | null>(null)
let lastMediaProgress = 0
function noteMediaProgress() { lastMediaProgress = performance.now() }
const introMs = ref(0)
const source = createPlaybackSource({
  introBoundary: milliseconds => { introMs.value = milliseconds },
  progress: noteMediaProgress,
  segmentIssue: issue => { segmentIssue.value = issue },
  streams: streams => { m3u8StreamInfo.value = streams },
  error: (code, detail) => {
    clearRecovery()
    playerEvents.issue('source',code,code==='timeout')
    showNetworkError.value = code !== 'unsupported'
    errorMsg.value = code !== 'unsupported' && navigator.onLine === false ? tr('player.offline')
      : code === 'unsupported' ? tr('player.errHlsUnsupported')
      : code === 'load_failed' ? tr('player.errLoadFailed')
      : code === 'timeout' ? tr('player.errNetworkTimeout')
      : tr('player.errStreamLoadFailed', { detail: detail || tr('player.unknownError') })
    loading.value = false
  },
  fatal: detail => perf.noteError(detail, mediaHost(props.url)),
  recovering:detail=>{
    playerEvents.issue('source',detail,true)
    if(recoveryTimer===undefined){const lease=mediaSession.capture();recoveryTimer=setTimeout(lease.guard(()=>{recoveryVisible.value=true}),1500)}
  },
  recovered:()=>{clearRecovery();errorMsg.value='';showNetworkError.value=false},
  resume:()=>{if(!casting.value)void safePlay(false)},
  unrecoverable: () => {playback.cancel();getVideoEl()?.pause();source.dispose(getVideoEl()??undefined)},
  bufferChanged: updateBuffer,
  startup: logStartup,
  networkPolicy: detail => logStartup('player_network_policy', detail),
  networkIssue: detail => logStartup('player_network_issue', detail),
})

// This deadline also covers native playback and time spent resolving the
// transport before HLS has an error callback. Allow cached media to start offline.
function watchMediaWait(video: HTMLVideoElement, session: ReturnType<typeof mediaSession.capture>): void {
  let timer: ReturnType<typeof setTimeout> | undefined
  function blocked() {
    return !session.current() || !loading.value || casting.value || !!errorMsg.value || !!segmentIssue.value || (document.hidden && !isPiP.value)
  }
  function arm() {
    clearTimeout(timer)
    if (blocked()) return
    noteMediaProgress()
    check()
  }
  function check() {
    if (blocked()) return
    const offline = navigator.onLine === false
    const phase = !prepared.value ? 'startup' : video.seeking ? 'seek' : recoveryVisible.value ? 'recovery' : 'buffer'
    const budget = offline ? 1800 : phase === 'startup' ? 20000 : phase === 'seek' ? 15000 : phase === 'recovery' ? 30000 : 25000
    const remaining = budget - (performance.now() - lastMediaProgress)
    if (remaining > 0) {
      timer = setTimeout(session.guard(check), Math.ceil(remaining))
      return
    }
    logStartup('player_wait_expired', { phase, offline })
    if (prepared.value && video.currentTime > 0) lastCheckpoint = checkpoint()
    playerEvents.issue('source', offline ? 'offline' : 'timeout', true)
    playback.cancel()
    mediaSession.reset()
    telemetry.stop()
    source.dispose(video)
    video.onerror = null
    video.pause()
    video.removeAttribute('src')
    video.load()
    clearRecovery()
    endStall()
    playing.value = false
    loading.value = false
    showNetworkError.value = true
    errorMsg.value = t(offline ? 'player.offline' : 'player.errNetworkTimeout')
  }
  const stop = watch([loading, casting, errorMsg, segmentIssue, isPiP], arm, { immediate: true })
  const options = { signal: session.signal }
  video.addEventListener('seeking', arm, options)
  video.addEventListener('loadedmetadata', noteMediaProgress, options)
  let bufferedEnd = 0
  video.addEventListener('progress', () => {
    const ranges = video.buffered
    if (!ranges.length) return
    const end = ranges.end(ranges.length - 1)
    if (end !== bufferedEnd) noteMediaProgress()
    bufferedEnd = end
  }, options)
  window.addEventListener('offline', arm, options)
  window.addEventListener('online', arm, options)
  document.addEventListener('visibilitychange', arm, options)
  session.signal.addEventListener('abort', () => { clearTimeout(timer); stop() }, { once: true })
}

async function loadHls(video: HTMLVideoElement, url: string, continuation?:Continuation): Promise<void> {
  mediaLoadStarted=performance.now();firstPlayingLogged=false
  firstPresented=false
  mediaLoad = playerTrace.mediaChanged()
  logStartup('player_media_load',{host:mediaHost(url)})
  perf.beginLoad(mediaHost(url))
  resetPerfBaseline(video)
  destroyPlayerInternal(video)
  continuationState=continuation
  lastCheckpoint=continuation
  interruptions.reset(continuation ? !continuation.paused : true)
  if(continuation){
    video.playbackRate=continuation.rate
    speed.value=continuation.rate
    if(continuation.paused)video.setAttribute('data-autoplay-done','1')
    else playback.requestResume()
  }
  const session = mediaSession.capture()
  bindCommonVideoEvents(video)
  errorMsg.value = ''
  loading.value = true
  watchMediaWait(video, session)
  startLoadingStats()
  try {
    const startPosition = resume.load(continuation?.position).then(() => {
      if (session.current()) logStartup('player_resume_loaded')
      return resume.startPosition()
    })
    const attached = await source.load(video, url, session, startPosition)
    if (!session.current() || !attached) return
    resume.attached()
    if(casting.value)source.suspend()
    logStartup('player_source_attached')
    telemetry.start()
    settleMediaReadiness(video)
  } catch (error: unknown) {
    if (!session.current()) return
    destroyPlayerInternal(video)
    errorMsg.value = t('player.errInitFailed', { detail: error instanceof Error ? error.message : String(error) })
    loading.value = false
  }
}

let _retryCount = 0
function setupPlayer(continuation?:Continuation): void {
  const video = getVideoEl()
  if (!video) {
    if (_retryCount < 8) {
      _retryCount++
      mediaSession.later(()=>setupPlayer(continuation), 50)
    } else {
      errorMsg.value = t('player.errPlayerCreateFailed')
    }
    return
  }
  _retryCount = 0
  // Android uses one native media volume; desktop retains its saved element gain.
  restorePlaybackVolume(video)
  const savedSpeed = continuationState?.rate ?? (portrait ? 1 : parseFloat(readSetting('speed', '1')))
  if (isFinite(savedSpeed) && savedSpeed >= 0.5 && savedSpeed <= 3) {
    try { video.playbackRate = savedSpeed; speed.value = savedSpeed } catch { /* ignore */ }
  }

  const url = props.url
  if (!url) {
    errorMsg.value = t('player.errNoVideoUrl')
    return
  }
  // 非 .m3u8 后缀也走这条路：短链常 302 到 HLS，loadHls 先拆旧实例、按 m3u8 解析，
  // 拿不到清单再回退 video.src，两条分支本来就汇到同一个调用。
  loadHls(video, url, continuation)
}

function bindCommonVideoEvents(video: HTMLVideoElement): void {
  const signal = mediaSession.capture().signal
  const on = (name: string, listener: EventListenerOrEventListenerObject) =>
    video.addEventListener(name, listener, { signal: signal })
  if (!mobile) bindOsdListeners(video, signal)

  on('play', () => {
    updateBuffer()
    // Android may restore a background video's previous play state on return.
    // A confirmed cast owns playback until the receiver session is stopped.
    if(casting.value||!interruptions.allowed()){video.pause();playing.value=false;return}
    playing.value = true
    const ready = video.readyState >= 2 && video.videoWidth > 0
    loading.value = !ready
    videoReady.value = ready
    if (ready) stopLoadingStats()
    else startLoadingStats()
    clearNetworkErrTimer()

    // 暂停较久后 HLS 可能已经停止拉流。仅在没有可播放未来帧时，
    // 从当前位置恢复加载，避免无条件重启造成已有缓冲失效。
    if(!source.resume())resumeStreaming(video)
  })
  on('pause', () => {
    updateBuffer()
    if(!video.error&&!errorMsg.value&&(prepared.value||video.currentTime>0))lastCheckpoint=checkpoint()
    clearRecovery()
    endStall('paused')
    if(!firstPlayingLogged)logStartup('player_startup_pause',{prepared:prepared.value,autoplay_pending:autoplayStarting.value})
    if(!autoplayStarting.value)playback.cancel()
    if(resume.canPersist())emit('progress',video.currentTime,video.duration,true)
    resume.save()
    playing.value = false
    loading.value = !prepared.value || autoplayStarting.value
    stopLoadingStats()
    if (prepared.value) clearNetworkErrTimer()
  })
  on('seeked', () => alignPlaybackClock(video))
  on('timeupdate', () => {
    if(!video.error&&!errorMsg.value&&(video.currentTime>0||!video.paused))lastCheckpoint=checkpoint()
    current.value = video.currentTime
    if (video.duration) duration.value = video.duration
    updateBuffer()
    resume.track()
    if (resume.canPersist()) emit('progress', video.currentTime, video.duration)
  })
  on('loadedmetadata', () => {
    portraitContent.value = video.videoHeight > video.videoWidth
    syncVideoLayout()
    logStartup('player_metadata_loaded',{duration_ms:Math.round(video.duration*1000)})
    duration.value = video.duration
    restorePlaybackVolume(video)
    if(continuationState){video.muted=continuationState.muted;video.volume=continuationState.volume}
    const savedSpeed = continuationState?.rate ?? (portrait ? 1 : parseFloat(readSetting('speed', '1')))
    if (isFinite(savedSpeed) && savedSpeed >= 0.5 && savedSpeed <= 3) {
      try { video.playbackRate = savedSpeed; speed.value = savedSpeed } catch { /* ignore */ }
    }
    updateBuffer()
    flushPendingSeek()
    console.log(`[Player] loadedmetadata: duration=${video.duration.toFixed(1)}s, volume=${video.volume.toFixed(2)}`)
  })
  on('progress', updateBuffer)
  on('resize', () => {portraitContent.value=video.videoHeight>video.videoWidth;syncVideoLayout()})
  on('seeking', () => {clearRecovery();interruptions.cancelResume();updateBuffer()})
  on('seeked', () => {
    updateBuffer()
    notifySeeked()
    settleMediaReadiness(video)
  })
  on('waiting', () => {
    if (video.paused || video.ended) return
    updateBuffer()
    telemetry.beginStall()
    loading.value = true
    startLoadingStats()
  })
  on('playing', () => {
    clearRecovery();errorMsg.value='';showNetworkError.value=false
    if(casting.value||!interruptions.allowed()){video.pause();playing.value=false;return}
    playing.value=true
    loading.value=false
    if(!firstPlayingLogged){firstPlayingLogged=true;logStartup('player_media_playing',{prepared:prepared.value})}
    if(!firstPresented){
      mediaSession.presentFrame(video,metadata=>{
        firstPresented=true
        if (portrait) emit('media-presented',props.videoKey,true)
        logStartup('player_first_presented_frame',{media_time:metadata.mediaTime,presented_frames:metadata.presentedFrames})
      })
    }
    perf.markFirstFrame()
    endStall('playing')
  })
  on('loadeddata', () => settleMediaReadiness(video))
  on('canplay', () => {
    settleMediaReadiness(video)
    endStall('ready')
    if (prepared.value && !video.seeking) {
      loading.value = false
      stopLoadingStats()
    }
  })
  on('volumechange', () => {
    if(continuationState){continuationState.muted=video.muted;continuationState.volume=video.volume}
    const native = platform.device.read()
    if (native) { volume.value = native.volume; muted.value = video.muted || native.volume === 0; return }
    volume.value = video.volume
    muted.value = video.muted
    writeSetting('volume', String(video.volume))
    writeSetting('muted', video.muted ? '1' : '0')
    // ⭐ 统一由 volumechange 触发 toast，覆盖所有场景（滚轮/键盘/按钮）
    if (!mobile && !portrait) showVolumeToastRef()
  })
  on('ratechange', () => {
    updateBuffer()
    speed.value = video.playbackRate
    if(continuationState&&prepared.value&&video.readyState>=1&&!gestures.boosting.value)continuationState.rate=video.playbackRate
    if (portrait) return
    if (gestures.boosting.value) return
    // load() resets playbackRate to defaultPlaybackRate when switching media.
    // Keep the selected default, while temporary holds never change it.
    if (video.defaultPlaybackRate !== video.playbackRate) video.defaultPlaybackRate = video.playbackRate
    writeSetting('speed', String(video.playbackRate))
  })
  on('enterpictureinpicture', () => { isPiP.value = true })
  on('leavepictureinpicture', () => { isPiP.value = false })
  on('ended', () => {
    // 播放结束：移除当前进度（下次不跳回结尾）
    resume.ended()
    if (portrait) { emit('ended'); return }
    // 「自动连播」原先是个没有接线的开关：勾上了也没有任何代码消费它。
    if (autoNextEnabled.value && props.hasNext) emit('next')
  })
  on('error', () => {
    loading.value = false
    clearRecovery();errorMsg.value = navigator.onLine === false ? t('player.offline') : t('player.errLoadFailed'); showNetworkError.value = true
    // 媒体元素自己的错误只在换源回退直连时出现（hls.js 路径的错误走 Hls.Events.ERROR）。
    // 首播耗时不结算：这次装载根本没有出画，记它会把它算成一次成功的快。
    endStall()
    perf.noteError(String(video.error?.code ?? ''), mediaHost(props.url))
  })
}

function destroyPlayerInternal(video?: HTMLVideoElement | null): void {
  cancelDesktopClick()
  clearRecovery();interruptions.cancelResume();continuationState=undefined
  portraitContent.value = false
  playback.reset()
  mediaSession.reset()
  prepared.value=false;accessoriesReady.value=false;preparingAccessories=false;settleDanmaku=undefined
  resume.reset()
  clearNetworkErrTimer()
  m3u8StreamInfo.value = []
  current.value = 0
  duration.value = 0
  mediaRanges.value = []
  cachedRanges.value = []
  TsCache.setPlaybackBufferAhead(0)
  source.dispose(video ?? undefined)
  if (video) {
    video.onerror = null
    try { video.pause() } catch { /* ignore */ }
    try { video.removeAttribute('src') } catch { /* ignore */ }
    try { video.load() } catch { /* ignore */ }
    try { video.removeAttribute('data-autoplay-done') } catch { /* ignore */ }
  }
  telemetry.reset()
  resetPipeline()
  loading.value = true
  playing.value = false
  videoReady.value = false
  showResumePrompt.value = false
}

function destroyPlayer(): void {
  resume.save()
  destroyPlayerInternal(getVideoEl())
}

// ------ 用户交互控制 ------
function togglePlay(): void {
  cancelDesktopClick()
  if(casting.value){mobileChrome.value?.toggle('cast');return}
  const v = getVideoEl()
  if (!v || !prepared.value) return
  if(lastCheckpoint)lastCheckpoint.paused=!v.paused
  interruptions.intent(v.paused)
  if(continuationState)continuationState.paused=!v.paused
  casting.value=false
  playback.cancel()
  v.setAttribute('data-autoplay-done','1')
  if (v.paused) {
    safePlay(false) // 用户点击，不允许静音 fallback
  } else {
    playback.cancel()
    v.pause()
  }
  keepVisible()
}

const progressContainerRef = ref<HTMLDivElement>()
const thumbCanvasRef = ref<HTMLCanvasElement | null>(null)
const {
  progressHoverPct,
  progressHoverTime,
  thumbPreviewImg,
  thumbPreviewVisible,
  thumbPreviewState,
  thumbPreviewTime,
  initThumbSampler,
  destroyThumbSampler,
  onProgressHover,
  onProgressLeave,
  requestThumbnail,
  snapshot: thumbnailSnapshot,
} = useThumbnailScrubber({
  wrapperRef,
  progressContainerRef,
  thumbCanvasRef,
  getVideoEl,
  getUrl: () => props.url,
  isHlsUrl: isHls,
  idleReleaseMs: mobile ? 2000 : 10000,
  keepPreviousFrame: mobile,
})

const mobileScrubTime = ref(-1)
const portraitScrubTime = ref(-1)
const displayedProgress = computed(() => mobileScrubTime.value >= 0 && duration.value > 0 ? mobileScrubTime.value / duration.value * 100 : progressPct.value)
function onProgressPointerDown(event: PointerEvent): void {
  if (!mobile || mobileLocked.value || !event.isPrimary || event.button !== 0 || duration.value <= 0) return
  cancelMobileTap()
  const input = event.currentTarget as HTMLInputElement
  const rect = input.getBoundingClientRect()
  mobileScrubTime.value = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * duration.value
  input.setPointerCapture(event.pointerId)
  keepVisible()
}
function onProgressInput(event: Event): void {
  if (mobile && mobileScrubTime.value >= 0) {
    mobileScrubTime.value = Number((event.target as HTMLInputElement).value)
    return
  }
  seek(event)
}
function onProgressPointerEnd(event: PointerEvent): void {
  if (!mobile || mobileScrubTime.value < 0) return
  if (event.type !== 'pointercancel') {
    const video = getVideoEl()
    if (video) { video.currentTime = mobileScrubTime.value; current.value = mobileScrubTime.value }
  }
  mobileScrubTime.value = -1
  keepVisible()
}

watch(thumbPreviewState,(value,previous)=>{
  if(previous==='idle'&&value!=='idle')playerEvents.event('preview_started',{})
  if(value==='idle'&&previous!=='idle')playerEvents.event('preview_stopped',{})
  if(value==='unavailable')playerEvents.issue('preview','FRAME_UNAVAILABLE',true)
})
const detachResourceSnapshot = registerPlayerResourceSnapshot(() => ({
  quality_mode: qualityMode.value, enhancement_active: pipelineActive.value,
  presentation: {profile:platform.profile,controls:portrait?'portrait':mobile?'mobile':'desktop',
    fullscreen_adapter:platform.fullscreen.kind,pip_adapter:platform.pip.kind,
    native_volume:!!platform.device.read()},
  hls: source.snapshot(), thumbnail: thumbnailSnapshot(), issues:playerEvents.snapshot(),
  segment_cache: Object.fromEntries(Object.entries(TsCache.stats()).filter(([, value]) => typeof value === 'number' || typeof value === 'boolean')),
}), playerTrace.id)

function seek(e: Event): void {
  const v = getVideoEl()
  if (!v) return
  const target = e.target as HTMLInputElement
  const val = parseFloat(target.value)
  if (!isFinite(val)) return
  v.currentTime = val
  current.value = val
    // ⭐ 修复：seek 后让输入框失焦，避免键盘事件被拦截
    ; (target as HTMLElement).blur()
  wrapperRef.value?.focus?.()
}

function seekRelative(delta: number): void {
  const v = getVideoEl()
  if (!v) return
  const newTime = Math.max(0, Math.min(v.duration || 0, v.currentTime + delta))
  v.currentTime = newTime
  current.value = newTime
}

// 通过鼠标位置直接计算跳转时间（比 range input 更精确）
function onProgressMouseDown(e: MouseEvent): void {
  if (mobile) return
  const v = getVideoEl()
  if (!v || !progressContainerRef.value || !v.duration) return
  const rect = progressContainerRef.value.getBoundingClientRect()
  const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
  const newTime = pct * v.duration
  v.currentTime = newTime
  current.value = newTime
  // ⭐ 修复：seek 后让输入框失焦，避免键盘事件被拦截
  const slider = progressContainerRef.value.querySelector('.progress-slider') as HTMLElement | null
  if (slider) slider.blur()
  wrapperRef.value?.focus?.()
}

// ========= 操作 OSD（屏幕中央提示：快进/快退/音量/倍速） =========
const { osdText, osdIcon, bindOsdListeners, clearOsdTimer } = usePlayerOsd()

function changeSpeed(s: number): void {
  gestures.cancel()
  if(continuationState)continuationState.rate=s
  const v = getVideoEl()
  if (v) {
    v.playbackRate = s
    speed.value = s
    writeSetting('speed', String(s))
  }
  mobileChrome.value?.close('speed')
}

const gestures = useMobilePlayerGestures({ enabled: mobile || portrait, interaction: portrait ? 'portrait' : undefined, onSwipe: direction => emit('swipe', direction), device:platform.device, video: getVideoEl, visible: revealMobileControls, onVolume: setMobileVolume,
  surface: portrait ? () => props.portraitPresentationHost : undefined,
  onContact: () => emit('gesture-start'),
  onTap: event => { if (!errorMsg.value) onWrapperClick(event) },
  onSwipeProgress: distance => emit('swipe-progress', distance), onSwipeCancel: () => emit('swipe-cancel'),
  holdSpeed:()=>holdSpeed.value,
  onStart: () => { cancelMobileTap(); toggleShow(false) } })
const { locked: mobileLocked, hud: gestureHud, kind: gestureKind, seekTarget: gestureSeekTarget, level: gestureLevel, compact: gestureCompact } = gestures
watch([mobileLocked,portraitContent],([locked])=>setFullscreenLocked(locked),{flush:'sync'})
watch(fullscreenBusy,busy=>{if(!busy)setFullscreenLocked(mobileLocked.value)})
watch([gestureKind, gestureSeekTarget, mobileScrubTime, portraitScrubTime], ([kind, target, scrub, portraitTime]) => {
  if (!mobile && !portrait) return
  if (portraitTime >= 0) { void initThumbSampler(); requestThumbnail(portraitTime) }
  else if (scrub >= 0) requestThumbnail(scrub)
  else if (kind === 'seek' && target >= 0) requestThumbnail(target)
  else onProgressLeave()
})
const mobileControlPointer = ref(false)
const mobileControlsPinned = computed(() => mobile && (mobileControlPointer.value || mobileChrome.value?.pinned || showPlaybackSettings.value || showSubtitlePanel.value || showReportAd.value || qualityOpen.value || showVideoInfo.value))
function onControlPointerDown(event: PointerEvent): void {
  if (!mobile || !(event.target instanceof Element) || !event.target.closest('button,input,.progress-bar-wrapper')) return
  cancelMobileTap()
  mobileControlsEngaged.value = true
  mobileControlPointer.value = true
  keepVisible()
}
function onControlPointerUp(): void {
  if (!mobileControlPointer.value) return
  mobileControlPointer.value = false
  keepVisible()
}
onMounted(() => { if (mobile) { window.addEventListener('pointerup', onControlPointerUp); window.addEventListener('pointercancel', onControlPointerUp) } })
onBeforeUnmount(() => { window.removeEventListener('pointerup', onControlPointerUp); window.removeEventListener('pointercancel', onControlPointerUp) })
function closeSharedTools():void {qualityOpen.value=false;showPlaybackSettings.value=showSubtitlePanel.value=showReportAd.value=false}
if(mobile)watch([showPlaybackSettings,showSubtitlePanel,showReportAd,qualityOpen,showVideoInfo],(values,previous)=>{
  const opened=values.findIndex((value,i)=>value&&!previous[i]);if(opened<0)return
  const panels=[showPlaybackSettings,showSubtitlePanel,showReportAd,qualityOpen,showVideoInfo]
  panels.forEach((panel,i)=>{if(i!==opened)panel.value=false})
  mobileChrome.value?.close('quick')
})
watch(isFullscreen, () => {cancelDesktopClick();cancelMobileTap();gestures.cancel();mobileScrubTime.value=-1;mobileLocked.value=false;mobileChrome.value?.close();keepVisible()})
// ------ 键盘控制（仅在鼠标位于播放器内 或 全屏时生效） ------
function onKeyDown(e: KeyboardEvent): void {
  // ⭐ V2：键盘快捷键现已由 Player.vue 页面级统一处理
  //   VideoPlayer 仅在全屏模式下保留 ESC 退出逻辑，避免重复响应
  if (!isFullscreen.value || e.defaultPrevented || (portrait && showPlaybackSettings.value)) return
  if (e.key === 'Escape') {
    e.preventDefault()
    toggleFullscreen()
  }
}

const DESKTOP_DOUBLE_CLICK_MS = 300
let desktopClickTimer: ReturnType<typeof setTimeout> | undefined
function cancelDesktopClick(): void {
  clearTimeout(desktopClickTimer)
  desktopClickTimer = undefined
}
function onDesktopClick(event: MouseEvent, canToggle = true): void {
  if (fullscreenBusy.value) return
  if (likeDanmaku(event)) { cancelDesktopClick(); return }
  if (event.detail > 1) return
  cancelDesktopClick()
  if (event.detail === 0) {
    if (canToggle) togglePlay()
    return
  }
  // The browser dispatches the first click before it can report a double click.
  desktopClickTimer = setTimeout(() => {
    desktopClickTimer = undefined
    if (canToggle) togglePlay()
  }, DESKTOP_DOUBLE_CLICK_MS)
}
function onDesktopDoubleClick(): void {
  if (mobile || portrait || desktopClickTimer === undefined) return
  cancelDesktopClick()
  void toggleFullscreen()
}

let mobileTapTimer: ReturnType<typeof setTimeout> | undefined
let mobileTapPoint: {x:number;y:number} | undefined
function cancelMobileTap(): void {
  if (mobileTapTimer !== undefined) clearTimeout(mobileTapTimer)
  mobileTapTimer = undefined
  mobileTapPoint = undefined
}
function onWrapperClick(event?: MouseEvent): void {
  if (portrait) { if (!gestures.consumeClick()) togglePlay(); return }
  if (mobile) {
    if (gestures.consumeClick()) return
    mobileControlsEngaged.value = true
    if(mobileChrome.value?.pinned || showVideoInfo.value || showPlaybackSettings.value || showSubtitlePanel.value || showReportAd.value){
      cancelMobileTap()
      mobileChrome.value?.close()
      showVideoInfo.value=showPlaybackSettings.value=showSubtitlePanel.value=showReportAd.value=false
      keepVisible()
      return
    }
    if (event && likeDanmaku(event)) { cancelMobileTap(); return }
    const point = { x:event?.clientX ?? 0, y:event?.clientY ?? 0 }
    if (mobileTapTimer !== undefined && mobileTapPoint && Math.hypot(point.x - mobileTapPoint.x, point.y - mobileTapPoint.y) < 36) {
      cancelMobileTap()
      if (!loading.value || videoReady.value) { togglePlay(); keepVisible() }
      return
    }
    if (mobileTapTimer !== undefined) { cancelMobileTap(); toggleShow(!showControls.value) }
    mobileTapPoint = point
    mobileTapTimer = setTimeout(() => { cancelMobileTap(); if (!mobileLocked.value) toggleShow(!showControls.value) }, 260)
    return
  }
  if (event) onDesktopClick(event, !loading.value || videoReady.value)
  // 关闭所有弹出面板
  desktopControls.value?.close()
  mobileChrome.value?.close('speed')
}
function isVideoSurface(event: MouseEvent): boolean {
  return event.target === getVideoEl() || event.target === wrapperRef.value
}

function likeDanmaku(event: MouseEvent): boolean {
  return isVideoSurface(event) && !!danmakuRef.value?.interaction?.like(event)
}

function onSurfacePointerDown(event: PointerEvent): void {
  if (isVideoSurface(event)) danmakuRef.value?.interaction?.press(event)
  gestures.down(event)
}

function onSurfacePointerMove(event: PointerEvent): void {
  if (isVideoSurface(event)) danmakuRef.value?.interaction?.hover(event)
  else danmakuRef.value?.interaction?.leave()
  gestures.move(event)
}

function cancelSurfacePointer(event: PointerEvent): void {
  danmakuRef.value?.interaction?.cancelPress()
  gestures.end(event)
}

function onVideoClick(event: MouseEvent): void {
  if (portrait && props.portraitPresentationHost) return
  event.stopPropagation()
  if (mobile || portrait) onWrapperClick(event)
  else onDesktopClick(event)
}

function onMobileOverlayBack(event: Event): void {
  if (!mobile) return
  if(danmakuRef.value?.engaged){event.preventDefault();event.stopImmediatePropagation();danmakuRef.value.back();keepVisible();return}
  if (!(mobileChrome.value?.pinned || showVideoInfo.value || mobileLocked.value || showPlaybackSettings.value || showSubtitlePanel.value || showReportAd.value)) return
  event.preventDefault()
  event.stopImmediatePropagation()
  mobileChrome.value?.back()
  showVideoInfo.value = mobileLocked.value = showPlaybackSettings.value = showSubtitlePanel.value = showReportAd.value = false
  keepVisible()
}

// 挂载后那两件事（抢焦点、建缩略图采样器）都排在 100ms 之后，快速进出播放页时这个
// 定时器会跑到卸载之后的组件上，所以和 setupPlayer 的重试定时器一起记账、离开工件时清掉。
let _bootTimer: number | null = null
let playerDisposed = false
const releaseCache = TsCache.retainPlayback()
let displayResizeObserver: ResizeObserver | undefined
function syncVideoLayout():void {
  const controlsHeight = mobileControlStackRef.value?.offsetHeight
  if (mobile && controlsHeight && mobileControlHeight.value !== controlsHeight) mobileControlHeight.value = controlsHeight
  const video=getVideoEl(),host=wrapperRef.value
  if(!video||!host)return
  if (portrait && mobile) {
    // Auto may trim a narrow side margin, never the top/bottom subtitle area.
    const ratio = video.videoWidth / video.videoHeight
    const viewport = host.clientWidth / host.clientHeight
    portraitFits.value = ratio >= viewport && ratio <= viewport * 1.09
  }
  const pip=platform.pip.active(video)||document.body.dataset.playerPip==='1'
  const size=sizeVideoPicture(video,host,pip?'contain':effectivePictureFit.value,mobile)
  const previous=pictureSize.value
  if(size&&(!previous||size.width!==previous.width||size.height!==previous.height||size.sourceWidth!==previous.sourceWidth||size.sourceHeight!==previous.sourceHeight||size.viewportWidth!==previous.viewportWidth||size.viewportHeight!==previous.viewportHeight))pictureSize.value=size
  syncEnhancementOutput()
}
watch([effectivePictureFit,isPiP,isFullscreen],syncVideoLayout,{flush:'post'})
function applyPictureFit(value:string):void {
  setPictureFit(value)
  void nextTick(()=>{if(!playerDisposed)syncVideoLayout()})
}

onMounted(async () => {
  await nextTick()
  if (playerDisposed) return
  setupPlayer()
  displayResizeObserver=new ResizeObserver(syncVideoLayout)
  if(wrapperRef.value)displayResizeObserver.observe(wrapperRef.value)
  if(mobileControlStackRef.value)displayResizeObserver.observe(mobileControlStackRef.value)
  const video=getVideoEl()
  if(video)displayResizeObserver.observe(video)
  window.addEventListener('resize', syncVideoLayout)
  document.addEventListener('keydown', onKeyDown)
  if (mobile) window.addEventListener('cczj:android-overlay-back', onMobileOverlayBack)
  // 让播放器区域自动获得键盘焦点（上下键调节音量等）
  _bootTimer = window.setTimeout(() => {
    _bootTimer = null
    wrapperRef.value?.focus?.()
  }, 100)
})

onBeforeUnmount(() => {
  cancelMobileTap()
  playerDisposed = true
  displayResizeObserver?.disconnect()
  window.removeEventListener('resize', syncVideoLayout)
  // Disable motion before resetting progress, which can start a transition.
  releasePlayerAnimations(wrapperRef.value)
  if (_bootTimer !== null) { window.clearTimeout(_bootTimer); _bootTimer = null }
  _retryCount = 0
  void recordDiagnosticEvent('player_closing', perf.snapshot())
  destroyPlayer()
  destroyThumbSampler()
  releaseCache()
  detachResourceSnapshot()
  const issues=playerEvents.snapshot()
  playerEvents.close()
  playerTrace.close()
  void recordDiagnosticEvent('player_closed', {player_session_id:playerTrace.id,issues,...perf.snapshot()})
  clearNetworkErrTimer()
  document.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('cczj:android-overlay-back', onMobileOverlayBack)
  clearOsdTimer()
})

watch(() => [props.url, props.videoKey] as const, ([newUrl, newKey], [oldUrl, oldKey]) => {
  const video = getVideoEl()
  const continuation = props.continuation!==consumedHandoff&&props.continuation?.key===newKey ? props.continuation
    : oldUrl && newUrl !== oldUrl && newKey && newKey === oldKey ? checkpoint() : undefined
  if(continuation===props.continuation)consumedHandoff=props.continuation
  cancelMobileTap()
  gestures.cancel()
  mobileScrubTime.value = -1
  chrome.reset()
  desktopControls.value?.close()
  mobileChrome.value?.close()
  destroyPlayer()
  if (!newUrl) {
    lastCheckpoint=undefined
    return
  }
  const switched = Boolean(oldUrl && (oldUrl !== newUrl || oldKey !== newKey))
  if (switched) {
    // 字幕文件是对着某一集配的，换集后时间轴基本必然错位，直接清掉比留着误导人好
    clearSubtitle()
  }
  mediaSession.later(() => {
    setupPlayer(continuation)
  }, 0)
})

// 监听 loading 状态：播放中卡顿时自动显示加载统计
watch(loading, (val) => {
  if (val) {
    // 播放中卡顿，显示加载速度
    startLoadingStats()
  } else {
    stopLoadingStats()
  }
})

// 暴露 PiP 方法给父组件（Player.vue 快捷键调用）

const controlState = {
  get canPip(){if(casting.value)return false;void videoReady.value;const video=getVideoEl();return !!video&&platform.pip.supported(video)},
  get canFullscreen(){return !fullscreenBusy.value&&platform.fullscreen.supported(props.portraitPresentationHost ?? wrapperRef.value)}, get canCast(){return platform.cast.supported},
  get pip(){return isPiP.value}, get playing(){return playing.value}, get current(){return current.value}, get duration(){return duration.value},
  get fullscreen(){return isFullscreen.value}, get speed(){return speed.value}, get volume(){return volume.value},
  get muted(){return muted.value}, get hasPrev(){return props.hasPrev}, get hasNext(){return props.hasNext},
}
const controlSource={get url(){return props.url},get title(){return props.title},get mediaKey(){return props.videoKey},get continuation(){return props.continuation}}
const mobileCommands={video:getVideoEl,play:togglePlay,previous:()=>{if(props.hasPrev)emit('prev')},next:()=>{if(props.hasNext)emit('next')},
  fullscreen:toggleFullscreen,pip:togglePiP,speed:changeSpeed,cast:setCasting,castStatus:updateCastStatus,interaction:keepVisible}
const desktopCommands = {video:getVideoEl,play:togglePlay,previous:()=>emit('prev'),next:()=>emit('next'),
  fullscreen:toggleFullscreen,mute:()=>{const video=getVideoEl();if(portrait&&video?.volume===0){video.volume=1;video.muted=false}else toggleMute()},volume:onVolumeInput,speed:changeSpeed,interaction:keepVisible}

function portraitSeek(seconds: number): void {
  const video = getVideoEl()
  if (video && Number.isFinite(video.duration) && video.duration > 0) {
    video.currentTime = Math.max(0, Math.min(video.duration, seconds))
    current.value = video.currentTime
  }
}
function enablePortraitSound(): void {
  const video = getVideoEl()
  if (video) { video.muted = false; if (video.volume === 0) video.volume = 1; if (video.paused) togglePlay() }
}

defineExpose({ isPlaying:computed(()=>playing.value&&!loading.value&&!casting.value),isFullscreen,controlsVisible, togglePiP, toggleFullscreen, togglePlay, checkpoint, video:getVideoEl, canPersistProgress:resume.canPersist, overlayHost:()=>wrapperRef.value,
  openPlaybackSettings:()=>{gestures.cancel();showPlaybackSettings.value=true} })
</script>

<template>
  <div class="player-wrapper" :class="{ fullscreen: isFullscreen && !portraitPresentationHost, 'cczj-mobile-video': mobile, 'portrait-player': portrait, 'portrait-content': portrait && portraitContent, 'cczj-mobile-player-locked': mobileLocked, 'cursor-hidden': !portrait && !mobile && playing && !showControls, 'show-controls': showControls, 'danmaku-hovered': danmakuRef?.interaction?.hovered }"
    :data-video-fit="effectivePictureFit" :style="mobile ? { '--cczj-player-control-height': `${mobileControlHeight}px` } : undefined" ref="wrapperRef" tabindex="0" @mousemove="if (!mobile) { if(!portraitPresentationHost)toggleShow(true); mouseInside = true; updateEnhancementCompare($event) }" @mouseenter="mouseInside = true"
    @mouseleave="!portraitPresentationHost && onMouseLeave()" @pointerleave="danmakuRef?.interaction?.leave()" @click="!portraitPresentationHost && onWrapperClick($event)" @dblclick.stop="onDesktopDoubleClick" @wheel.prevent="!portrait && onWheel($event)"
    @pointerdown.capture="onControlPointerDown" @pointerdown="!portraitPresentationHost && onSurfacePointerDown($event)" @pointermove="!portraitPresentationHost && onSurfacePointerMove($event)" @pointerup="gestures.end" @pointercancel="cancelSurfacePointer" @lostpointercapture.self="gestures.end" @contextmenu="(mobile || portrait) && $event.preventDefault()">
    <PortraitPlayerControls v-if="portrait" :buffer-ranges="bufferRanges" :visible="mobile || controlsVisible" :controls-host="portraitControlsHost" :ready="prepared && !loading" :fullscreen="isFullscreen" :can-fullscreen="!fullscreenBusy && platform.fullscreen.supported(portraitPresentationHost ?? wrapperRef)" :current="current" :duration="duration" :playing="playing" :boosting="gestures.boosting.value" :boost-rate="speed" :muted="muted" @scrub="portraitScrubTime = $event ?? -1" @fullscreen="toggleFullscreen" @play="togglePlay" @seek="portraitSeek" @sound="enablePortraitSound">
      <slot name="portrait-info" />
      <template #status>
        <PlayerDesktopControls v-if="!mobile" ref="desktopControls" :playback="controlState" :commands="desktopCommands" :visible="controlsVisible" minimal>
          <template #danmaku><slot name="portrait-summary" /></template>
          <template #actions>
            <slot name="portrait-actions" />
            <button class="ctrl-btn" :disabled="!controlState.canPip" :aria-label="t(isPiP ? 'player.exitPip' : 'player.pipWithHotkey')" :title="t(isPiP ? 'player.exitPip' : 'player.pipWithHotkey')" @click="togglePiP"><Icon :name="isPiP ? 'pip-exit' : 'pip'" :size="18" /></button>
          </template>
        </PlayerDesktopControls>
      </template>
    </PortraitPlayerControls>
    <!-- 顶部栏：标题 + 缓存统计 + 收藏按钮 -->
    <Transition name="cczj-mobile-player-chrome" :css="mobile">
    <div v-if="!portrait" v-show="showTitleBar && !mobileLocked && (casting || controlsVisible)" class="player-title-bar" :class="{'player-title-bar-casting':casting}" @click.stop @dblclick.stop>
      <button v-if="mobile" class="cczj-mobile-player-back" :aria-label="t('common.back')" @click="isFullscreen ? toggleFullscreen() : emit('back')"><Icon name="chevron-left" :size="22" /></button>
      <span v-show="!casting && (!mobile || isFullscreen)" class="player-title">{{ title || url }}</span>
      <span v-if="!mobile && isHls(url) && cacheStats.transportActive && cacheStats.totalSegments > 0" class="cache-info"
        :class="{ working: cacheStats.queued + cacheStats.inflight > 0 }"
        :title="t('player.cacheStatsTip', { hits: cacheStats.hits, misses: cacheStats.misses, entries: cacheStats.entries, target: cacheStats.prefetchTarget, inventory: cacheStats.inventory, redundancy: cacheStats.redundancy })">
        {{ t('player.inventoryCountShort', { count: cacheStats.inventory }) }}<span v-if="cacheStats.replenishing"> · {{ t('player.prefetching') }}</span><span v-else> · {{ t('player.ready') }}</span> ·
        {{ t('player.hitRateShort') }} {{ (cacheStats.hitRate * 100).toFixed(0) }}%
      </span>
      <button v-if="mobile && !casting" class="cczj-mobile-player-favorite" :aria-label="t(isFav?'detail.removeFav':'detail.addFav')" :aria-pressed="isFav" :disabled="favBusy" @click.stop="emit('toggleFavorite')"><Icon name="star" :size="21" /></button>
      <button v-if="mobile && !casting && isFullscreen && controlState.canCast" class="cczj-mobile-player-cast" :aria-label="t('mobile.cast')" @click.stop="mobileChrome?.toggle('cast')"><Icon name="cast" :size="22" /></button>
      <button v-if="mobile && !casting && $slots.lines" class="cczj-mobile-player-lines" :aria-label="t('playLine.switch')" :aria-expanded="!!mobileChrome?.linesOpen" @click.stop="mobileChrome?.toggle('lines');keepVisible()">{{t('playLine.switch')}}</button>
      <button v-if="mobile && !casting" class="cczj-mobile-player-more-button" :aria-label="t('mobile.playerMore')" :aria-expanded="!!mobileChrome?.menuOpen" @click.stop="mobileChrome?.toggle('more'); keepVisible()"><Icon name="more" :size="22" /></button>
      <button v-show="!mobile" class="fav-btn-in-player" :class="{ 'is-fav': isFav }" :disabled="favBusy"
        :aria-label="isFav ? t('detail.removeFav') : t('player.addFavorite')"
        :title="isFav ? t('detail.removeFav') : t('player.addFavorite')" @click.stop="emit('toggleFavorite')">
        {{ isFav ? '★' : '☆' }}
      </button>
    </div>

    </Transition>

    <!-- The stable hit region owns native mousedown dragging; clicks stop before reaching playback. -->
    <div v-if="!portrait" v-show="mouseInside" @click.stop @dblclick.stop class="player-drag-handle" :title="t('player.dragMoveWindow')" />

    <video ref="videoElement" class="native-video" :poster="mobile ? mobileVideoPoster : undefined" playsinline preload="auto" @click="onVideoClick"></video>
    <PlayerDanmaku v-if="danmakuKey&&accessoriesReady" ref="danmakuRef" :media-key="danmakuKey" :intro-ms="introMs" :media-title="mediaTitle" :media-year="mediaYear" :media-kind="mediaKind" :episode-label="episodeLabel" :current="current" :duration="duration" :playing="playing&&!loading" :fullscreen="isFullscreen" :mobile="mobile" :host="wrapperRef" :video="getVideoEl"
      :interactive="!casting&&!fullscreenBusy&&!mobileLocked&&!isPiP&&!errorMsg&&!mobileControlsPinned&&!qualityOpen&&!showVideoInfo&&!showPlaybackSettings&&!showSubtitlePanel&&!showReportAd"
      @prepared="onDanmakuPrepared" />
    <div v-show="!casting && activeSubtitle" class="vp-subtitle" :class="{ 'with-controls': showControls }">
      <span>{{ activeSubtitle }}</span>
    </div>
    <div v-if="!casting && compareEnabled" class="enhance-compare-line" :style="{ left: compareSplit + '%' }" aria-hidden="true">
      <span>{{ t('player.compareOriginal') }}</span><i></i><span>{{ t('player.compareEnhanced') }}</span>
    </div>

    <!-- 操作 OSD：快进/快退/倍速 屏幕中央提示 -->
    <transition name="osd-fade">
      <div v-show="!mobile && osdText" class="action-osd">
        <span class="action-osd-icon">{{ osdIcon }}</span>
        <span class="action-osd-text">{{ osdText }}</span>
      </div>
    </transition>

    <Teleport v-if="!casting && !errorMsg && loading && (mobile || portrait)" :to="portraitPresentationHost ?? 'body'" :disabled="!portrait || !portraitPresentationHost">
      <div class="cczj-mobile-video-loading" :class="{ 'cczj-mobile-video-loading-initial': !videoReady && !portrait, 'cczj-mobile-video-loading-portrait': portrait }">
        <img :src="loadingGif" class="loading-spinner" alt="" aria-hidden="true" />
        <span><span role="status">{{ t(recoveryVisible ? 'player.recoveringPlayback' : 'mobile.videoLoading') }}</span><span v-if="loadingElapsed > 0"> · {{ loadingElapsed }}s</span><span v-if="loadingSpeed"> · {{ loadingSpeed }}</span><span v-if="prepared && loadingTotal > 0"> · {{ t('player.cachedSegments', { cached: loadingCached, total: loadingTotal }) }}</span></span>
      </div>
    </Teleport>
    <div v-if="!casting && !errorMsg && !mobile && !portrait && loading" class="loading">
      <div class="loading-overlay">
        <!-- 加载动画 -->
        <img :src="loadingGif" class="loading-spinner" :alt="t('common.loading')" />
        <!-- 缓冲信息 -->
        <div class="loading-info">
          <div class="loading-text" role="status" aria-live="polite">
            <template v-if="recoveryVisible">{{ t('player.recoveringPlayback') }}</template>
            <template v-else-if="!prepared">{{ t('playerPreparation.video') }}<span v-if="loadingElapsed > 0"> · {{ loadingElapsed }}s</span></template>
            <template v-else-if="loadingTotal > 0">{{ t('player.cachedSegments', { cached: loadingCached, total: loadingTotal }) }}</template>
            <template v-else>{{ t('player.connecting') }} {{ loadingElapsed }}s</template>
          </div>
          <div class="loading-speed" v-if="loadingSpeed">{{ loadingSpeed }}</div>
          <div class="loading-bar-wrap" v-if="prepared && loadingTotal > 0">
            <div class="loading-bar-fill"
              :style="{ width: (loadingTotal > 0 ? loadingCached / loadingTotal * 100 : 0) + '%' }">
            </div>
          </div>
        </div>
      </div>
    </div>

    <div v-if="!casting && errorMsg && mobile" class="cczj-mobile-playback-error" role="alert" @click.stop @pointerdown="!portrait && $event.stopPropagation()">
      <div class="cczj-mobile-playback-error-body">
        <p>{{ errorMsg }}</p>
        <div class="cczj-mobile-playback-error-actions">
          <Button size="sm" variant="secondary" @click.stop="retryPlayback">{{ t('player.retryPlayback') }}</Button>
          <Button v-if="$slots.lines" size="sm" variant="secondary" @click.stop="mobileChrome?.toggle('lines');keepVisible()">{{ t('playLine.switch') }}</Button>
          <Button v-else-if="portrait && hasNext" size="sm" variant="secondary" @click.stop="emit('next')">{{ t('player.next') }}</Button>
          <Button v-if="showTitleBar" size="sm" variant="text" @click.stop="emit('back')">{{ t('common.back') }}</Button>
        </div>
      </div>
    </div>
    <div v-else-if="!casting && errorMsg" class="player-error" role="alert">
      <span>⚠</span>
      <span>{{ errorMsg }}</span>
      <div v-if="showNetworkError || portrait" class="error-actions">
        <button class="error-btn error-btn-primary" @click.stop="retryPlayback()">{{ t('player.retryPlayback') }}</button>
      </div>
    </div>

    <div v-if="segmentIssue && !casting" class="resume-bili cczj-flex-wrap" role="status" aria-live="polite" @pointerdown.stop @click.stop @dblclick.stop>
      <span class="resume-bili-text">{{ t('player.segmentUnavailable', { seconds: Math.ceil(segmentIssue.seconds), retries: segmentIssue.retries }) }}</span>
      <Button variant="overlay" size="sm" @click.stop="source.retrySegment()">{{ t('player.segmentRetry') }}</Button>
      <Button variant="overlay" size="sm" @click.stop="source.skipSegment()">{{ t('player.segmentSkip') }}</Button>
    </div>

    <!-- 底部左侧的续播提示仅在有可恢复进度时出现。 -->
    <div v-if="showResumePrompt && !mobile && !portrait" class="resume-bili" @click.stop>
      <span class="resume-bili-text">{{ t('player.resumeLocatedAt') }} <b>{{ savedTime != null ? fmt(savedTime) : '00:00' }}</b></span>
      <button class="resume-bili-link" @click.stop="jumpToSavedTime(false)">{{ t('player.jumpBack') }}</button>
      <button class="resume-bili-link" @click.stop="jumpToSavedTime(true)">{{ t('player.jumpBackRemember') }}</button>
      <button class="resume-bili-link resume-bili-dismiss" @click.stop="dismissResumePrompt">
        {{ t('player.playFromStart') }} ({{ resumeRemainSec }}s)
      </button>
    </div>

    <div v-if="!casting && mobile && !portrait && showResumePrompt && !mobileLocked" class="cczj-mobile-resume" :class="{'cczj-mobile-resume-lowered':!controlsVisible}" @click.stop @pointerdown.stop>
      <button @click="continueWatching"><Icon name="play" :size="14" />{{ t('mobile.resume') }} <b>{{ savedTime != null ? fmt(savedTime) : '00:00' }}</b></button>
      <button :aria-label="t('common.close')" @click="dismissResumePrompt"><Icon name="close" :size="16" /></button>
    </div>
    <CczjMobileGestureOverlay v-if="portrait && portraitScrubTime >= 0" kind="seek" :hud="t('mobile.gestureSeek')" :level="0" :compact="false" :target="portraitScrubTime" :duration="duration" :image="thumbPreviewImg" :image-visible="thumbPreviewVisible" :preview-state="thumbPreviewState" :image-time="thumbPreviewTime" />
    <CczjMobileGestureOverlay v-if="mobile && !portrait" :kind="mobileScrubTime >= 0 ? 'seek' : gestureKind" :hud="mobileScrubTime >= 0 ? t('mobile.gestureSeek') : gestureHud"
      :level="gestureLevel" :compact="gestureCompact" :target="mobileScrubTime >= 0 ? mobileScrubTime : gestureSeekTarget" :duration="duration"
      :image="thumbPreviewImg" :image-visible="thumbPreviewVisible" :preview-state="thumbPreviewState" :image-time="thumbPreviewTime" />
    <button v-if="!casting && mobile && isFullscreen && (controlsVisible || mobileLocked)" class="cczj-mobile-player-lock" :aria-label="t(mobileLocked ? 'mobile.unlock' : 'mobile.lock')" :aria-pressed="mobileLocked" @click.stop="gestures.toggleLock()" @pointerdown.stop><Icon :name="mobileLocked ? 'lock' : 'unlock'" :size="21" /></button>
    <!-- 画质切换 toast（左下角，1.5 秒自动消失） -->
    <div v-show="qualityToastText" class="quality-toast">
      <span>{{ qualityToastText }}</span>
    </div>

    <PlayerEnhancementWarning v-if="showAiWarning" :open="showAiWarning" @cancel="cancelAiMode" @confirm="confirmAiMode" />

    <!-- Visible transport height includes wrapped fullscreen controls. -->
    <button v-show="!casting && !errorMsg && !portrait && prepared && !autoplayStarting && !playing && !loading && (!mobile || !mobileLocked)" type="button" class="pause-overlay" :class="{ 'pause-controls-visible': controlsVisible }" :aria-label="t('player.play')" @pointerdown.stop @click.stop="mobile ? togglePlay() : onDesktopClick($event)">
      <img :src="pauseImg" class="pause-icon" alt="" />
    </button>

    <div v-if="mobile && !portrait && !isFullscreen && !fullscreenBusy" v-show="!casting && playing && !controlsVisible && !mobileLocked" class="cczj-mobile-mini-progress" aria-hidden="true"><span :style="{ transform: `scaleX(${displayedProgress / 100})` }" /></div>
    <!-- 进度条（独立行，在控制条上方） -->
    <Transition name="cczj-mobile-player-chrome"><div v-if="mobile && !portrait" v-show="!casting && !mobileLocked && controlsVisible" class="cczj-mobile-control-shade" /></Transition>
    <!-- ⭐ @mousemove.stop 阻止冒泡到 player-wrapper，避免悬停进度条时触发控制栏和音量弹出 -->
    <Transition name="cczj-mobile-player-chrome" :css="mobile">
    <div v-if="!portrait" ref="mobileControlStackRef" :class="mobile ? 'cczj-mobile-control-stack' : 'cczj-player-desktop-control-stack'" v-show="!casting && (!mobile || (!mobileLocked && controlsVisible))">
    <div class="progress-bar-wrapper" v-show="mobile || (!mobileLocked && (controlsVisible || qualityOpen || showVideoInfo))" @click.stop
      @mousedown.stop @dblclick.stop @mousemove.stop>
      <div class="progress-container" ref="progressContainerRef" @mousedown.stop="onProgressMouseDown"
        @mousemove="!mobile && onProgressHover($event)" @mouseleave="!mobile && onProgressLeave()">
        <div class="progress-track-bg"></div>
        <div v-for="(range,index) in bufferRanges" :key="index" class="progress-buffer" :style="{ left: range.left + '%', width: range.width + '%' }" aria-hidden="true"></div>
        <div class="progress-played" :style="{ transform: `translateY(-50%) scaleX(${displayedProgress / 100})` }"></div>
        <!-- 悬停预览线 + 时间提示 + 缩略图 -->
        <div v-show="progressHoverPct >= 0" class="progress-hover-line" :style="{ left: progressHoverPct + '%' }"></div>
        <div v-show="!mobile && progressHoverPct >= 0 && progressHoverTime >= 0" class="progress-time-preview"
          :style="{ left: progressHoverPct + '%' }">
          <canvas v-show="false" ref="thumbCanvasRef"></canvas>
          <img v-if="thumbPreviewVisible && thumbPreviewImg" class="preview-thumb-img" :src="thumbPreviewImg" alt="" />
          <span class="preview-time">{{ fmt(progressHoverTime) }}</span>
        </div>
        <!-- 当前播放位置的“独特”指示点（白色内圆 + 蓝色光晕 + 外圈） -->
        <div class="progress-thumb" :style="{ left: displayedProgress + '%' }" :class="{ playing: playing }">
          <span class="thumb-halo cczj-motion-ornament"></span>
          <span class="thumb-core"></span>
          <span class="thumb-ring"></span>
        </div>
        <input class="progress-slider" type="range" :aria-label="t('player.currentTimeLabel')" min="0" :max="duration || 0" step="0.1" :value="mobileScrubTime >= 0 ? mobileScrubTime : current"
          @input="onProgressInput" @pointerdown="onProgressPointerDown" @pointerup="onProgressPointerEnd" @pointercancel="onProgressPointerEnd" />
      </div>
    </div>

    <!-- 底部控制条 -->
    <!-- ⭐ @wheel.stop 阻止 wheel 从控制栏/弹出面板冒泡到 player-wrapper，
         避免音量滑块和弹出面板内的滚动被 onWheel 劫持 -->
    <CczjMobilePlayerChrome v-if="mobile" ref="mobileChrome" :playback="controlState" :source="controlSource" :commands="mobileCommands" :host="wrapperRef"
      @tools-host="mobileMoreTarget=$event" @tools-closed="closeSharedTools" @category-changed="showSubtitlePanel=showReportAd=false" @quick-opened="closeSharedTools">
      <template v-if="danmakuKey" #danmaku><PlayerDanmakuButtons mobile :enabled="!!danmakuRef?.enabled" :ready="!!danmakuRef?.ready" :expanded="!!danmakuRef?.engaged" @toggle="danmakuRef?.toggle();keepVisible()" @settings="(anchor,hover)=>{danmakuRef?.open(anchor,hover);keepVisible()}" @leave="danmakuRef?.scheduleClose()" @dismiss="danmakuRef?.close()" /></template>
      <template v-if="$slots.episodes" #episodes="slotProps"><slot name="episodes" :close="slotProps.close" /></template>
      <template v-if="$slots.lines" #lines="slotProps"><slot name="lines" :close="slotProps.close" /></template>
    </CczjMobilePlayerChrome>
    </div>
    </Transition>
    <PlayerDesktopControls v-if="!mobile && !portrait" ref="desktopControls" :playback="controlState" :commands="desktopCommands"
      :visible="showControls || !playing || qualityOpen || showVideoInfo || showPlaybackSettings || showSubtitlePanel || showReportAd || !!danmakuRef?.engaged"
      @tools-host="desktopToolsTarget=$event">
      <template v-if="danmakuKey" #danmaku><PlayerDanmakuButtons :enabled="!!danmakuRef?.enabled" :ready="!!danmakuRef?.ready" :expanded="!!danmakuRef?.engaged" @toggle="danmakuRef?.toggle();keepVisible()" @settings="(anchor,hover)=>{danmakuRef?.open(anchor,hover);keepVisible()}" @leave="danmakuRef?.scheduleClose()" @dismiss="danmakuRef?.close()" /></template>
      <template #quality><PlayerQualityControls :mobile="false" :value="qualityDropdownValue" :options="qualityOptions" @change="onQualityChange" @open="qualityOpen=$event" /></template>
    </PlayerDesktopControls>

    <!-- 报告广告成功 toast -->
      <Teleport v-if="mobile ? !!mobileMoreTarget : !!desktopToolsTarget" :to="(mobile ? mobileMoreTarget : desktopToolsTarget)!">
        <div class="player-extra-controls" style="display: contents" :class="{ 'cczj-mobile-more-actions': mobile }">
          <template v-if="mobile">
            <PlayerQualityControls v-show="mobileMoreCategory==='quality'" :mobile="true" :value="qualityDropdownValue" :options="qualityOptions" @change="selectMobileQuality" />
            <template v-if="mobileMoreCategory==='tools'">
            <button v-if="!isFullscreen && controlState.canCast" class="ctrl-btn" :aria-label="t('mobile.cast')" @click="mobileChrome?.toggle('cast')"><Icon name="cast" :size="18" /></button>
            </template>
          </template>

      <button v-if="pipelineActive && (!mobile || mobileMoreCategory==='quality')" class="ctrl-btn" :class="{ active: compareEnabled }"
        @click.stop="toggleEnhancementCompare" :aria-label="t('player.compareToggleTip')" :title="t('player.compareToggleTip')">
        <Icon name="layers" :size="16" />
      </button>

      <PlayerPreferencesControls v-show="!mobile || mobileMoreCategory==='playback'" v-model:open="showPlaybackSettings" :mobile="mobile" :autoplay="autoPlayEnabled" :auto-next="autoNextEnabled" :auto-resume="mobileAutoResume" :hold-speed="holdSpeed" :picture-fit="pictureFit" :picture-size="pictureSize" :has-danmaku="!!danmakuKey" @hold-speed="setHoldSpeed" @picture-fit="applyPictureFit" @danmaku-settings="openDanmakuSettings" @autoplay="toggleAutoPlay" @auto-next="toggleAutoNext" @auto-resume="toggleMobileAutoResume" @interaction="keepVisible" @shortcuts="showShortcutModal=true" />
      <PlayerSubtitleControls v-show="!mobile || mobileMoreCategory==='tools'" v-model:open="showSubtitlePanel" v-model:visible="subtitleVisible" :name="subtitleName" :count="subtitleCues.length" :error="subtitleError" @pick="openSubtitlePicker" @clear="clearSubtitle" @interaction="keepVisible" />
      <input ref="subtitleFileRef" type="file" accept=".srt,.vtt,text/plain" class="subtitle-file-input"
        @change="onSubtitleFileChosen" />
      <PlayerAdReportControls v-show="!mobile || mobileMoreCategory==='tools'" :open="showReportAd" :domains="reportAdDomains" @toggle="toggleReportAd" @report="doReportAd" @interaction="keepVisible" />
      <!-- 视频信息 -->
      <div v-show="!mobile || mobileMoreCategory==='tools'" class="video-info-group" @click.stop>
        <button class="ctrl-btn" @click.stop="showVideoInfo = !showVideoInfo; mobileChrome?.close('more'); keepVisible()" :aria-label="t('player.videoInfo')" :title="t('player.videoInfo')">
          <Icon name="info" :size="16" />
        </button>
      </div>
      <!-- 豆瓣评论（仅有豆瓣ID时显示） -->
      <button v-if="doubanId && !mobile" class="ctrl-btn" @click.stop="emit('showComments'); keepVisible()" :aria-label="t('player.doubanComments')" :title="t('player.doubanComments')">
        <Icon name="comment" :size="16" />
      </button>
      <!-- 画中画 -->
      <button v-if="!mobile" class="ctrl-btn" data-player-action="pip" :disabled="!controlState.canPip" @click="togglePiP()" :aria-label="isPiP ? t('player.exitPip') : t('player.pipWithHotkey')" :title="isPiP ? t('player.exitPip') : t('player.pipWithHotkey')" :class="{ active: isPiP }">
        <Icon :name="isPiP ? 'pip-exit' : 'pip'" :size="16" />
      </button>
        </div>
      </Teleport>

    <MotionTransition preset="fade">
      <div v-show="reportAdToast" class="report-ad-toast">
        <Icon name="check" :size="14" />
        <span>{{ reportAdToast }}</span>
      </div>
    </MotionTransition>

    <PlayerVideoInfoDialog v-if="infoDialogVisited" :open="showVideoInfo" :video-info="showVideoInfo ? videoInfo : null" @close="showVideoInfo=false" />
    <Modal v-if="portrait" v-model="showPlaybackSettings" :title="t('settings.playback')" :teleport-to="portraitPresentationHost">
      <PlayerDisplayPreferences :hold-speed="holdSpeed" :picture-fit="pictureFit" :picture-size="pictureSize" @hold-speed="setHoldSpeed" @picture-fit="applyPictureFit" />
    </Modal>
    <PlayerShortcutDialog v-if="!mobile && shortcutDialogVisited" :open="showShortcutModal" @close="showShortcutModal=false" />
  </div>
</template>

<style scoped src="../styles/components/player.css"></style>

<style scoped>
.player-wrapper.portrait-player { height: 100%; aspect-ratio: auto; @apply cczj-min-h-0; border-radius: inherit; touch-action: none; }
</style>
