<script setup lang="ts">
import {computed,onBeforeUnmount,onMounted,ref,watch} from 'vue'
import {useI18n} from 'vue-i18n'
import ToggleSwitch from '../../components/ui/ToggleSwitch.vue'
import {Button,Spinner} from '../../components/ui'
import CczjMobilePlayerDrawer from '../../mobile/CczjMobilePlayerDrawer.vue'
import {useMobilePlayerGestures} from '../../mobile/useMobilePlayerGestures'
import {createReadingSystemBars} from '../../platform/readingSystemBars'
import {recordDiagnosticEvent} from '../../diagnostics/recording'
import {createPlayerPlatform} from '../platform'
import {usePlaybackPreferences} from '../usePlaybackPreferences'
import {playbackResumeKey} from '../usePlaybackResume'
import {readPlaybackTime,savePlaybackTime,clearPlaybackTime} from '../usePlaybackProgress'
import PlayerDisplayPreferences from '../views/PlayerDisplayPreferences.vue'
import PortraitPlayerControls from '../views/PortraitPlayerControls.vue'
import {createDramaOutput,dramaResource} from './nativeSurface'

defineOptions({inheritAttrs:false})
const props=defineProps<{
  videoKey:string;url:string;nextUrl?:string;portraitPresentationHost?:HTMLElement
  resumeImmediately:boolean;resolveResume:()=>Promise<number>;active:boolean
}>()
const emit=defineEmits<{
  'gesture-start':[];swipe:[direction:'previous'|'next'];'swipe-progress':[number];'swipe-cancel':[]
  'media-ready':[key:string];'media-presented':[key:string,actual:boolean]
  progress:[position:number,duration:number,force:boolean];ended:[];fallback:[]
}>()
const {t}=useI18n()
const output=createDramaOutput()
const {holdSpeed,pictureFit,setPictureFit,setHoldSpeed,autoNextEnabled,toggleAutoNext}=usePlaybackPreferences(()=>true,()=>{})
const root=ref<HTMLElement>(),settings=ref(false),fullscreen=ref(false)
const bars=createReadingSystemBars()
const ready=ref(false),playing=ref(false),waiting=ref(true),ended=ref(false)
const position=ref(0),duration=ref(0),buffered=ref(0),rate=ref(1)
const ranges=computed(()=>duration.value?[{left:0,width:Math.min(100,buffered.value*100/duration.value)}]:[])
let mounted=false,failed=false,wanted=true,held=false,attached=false
let ownerKey='',loadedUrl='',checkpoint='',lastSaved=0,started=0
let watchdog:ReturnType<typeof setTimeout>|undefined
let resize:ResizeObserver|undefined
let nextTimer:ReturnType<typeof setTimeout>|undefined
let sentNext=''
let allowResume=true
function geometry(){
  // Measure the stationary viewport, never a translated slide mid-gesture.
  const screen=root.value!.closest<HTMLElement>('.drama-screen') ?? root.value!
  let left=0,top=0
  for(let node:HTMLElement|null=screen;node;node=node.offsetParent as HTMLElement|null){
    left+=node.offsetLeft
    top+=node.offsetTop
  }
  return {viewport:window.innerWidth,left,top,width:screen.clientWidth,height:screen.clientHeight,fit:pictureFit.value}
}
function layout(){if(root.value&&attached)output.send('layout',geometry())}
function persist(force=false){
  if (!ready.value || !checkpoint || ended.value || ownerKey!==props.videoKey || !duration.value) return
  if (force || performance.now()-lastSaved>3000){
    savePlaybackTime(checkpoint,position.value,duration.value)
    lastSaved=performance.now()
  }
  emit('progress',position.value,duration.value,force)
}
function pause(){
  wanted=false
  output.send('pause')
  persist(true)
}
function togglePlay(){
  if(!props.active||held||settings.value||!ready.value)return
  if(playing.value){pause();return}
  allowResume=true
  wanted=true
  ended.value=false
  output.send('play')
}
function setFullscreen(value:boolean){
  fullscreen.value=value
  document.documentElement.classList.toggle('cczj-drama-immersive',value)
  if(value)bars.enter()
  else bars.release()
}
function back(event:Event){
  if(event.defaultPrevented)return
  if(settings.value){settings.value=false;event.preventDefault();event.stopImmediatePropagation();return}
  if(!fullscreen.value)return
  event.preventDefault();event.stopImmediatePropagation()
  setFullscreen(false)
}
function seek(seconds:number){
  if(!ready.value||!Number.isFinite(seconds)||!props.active)return
  ended.value=false
  output.send('seek',{position:Math.round(Math.min(duration.value,Math.max(0,seconds))*1000)})
}
function fallback(){
  if(failed||!mounted)return
  failed=true
  persist(true)
  clearTimeout(watchdog)
  clearTimeout(nextTimer)
  output.release()
  void recordDiagnosticEvent('short_drama_step',{outcome:'failed',operation:'native_fallback'})
  emit('fallback')
}
function planNext(){
  clearTimeout(nextTimer)
  if(!attached||!props.active||!ready.value||failed||ownerKey!==props.videoKey||loadedUrl!==props.url)return
  const source=dramaResource(props.nextUrl??'')
  if(source===sentNext)return
  if(sentNext)output.send('next',{source:''})
  sentNext=''
  if(!source)return
  nextTimer=setTimeout(()=>{
    if(!attached||!props.active||failed||!ready.value)return
    sentNext=source
    output.send('next',{source})
  },180)
}
class GestureClock extends EventTarget {
  get currentTime(){return position.value}
  set currentTime(value:number){seek(value)}
  get duration(){return duration.value}
  get readyState(){return ready.value?3:0}
  get paused(){return !playing.value}
  get ended(){return ended.value}
  get playbackRate(){return rate.value}
  set playbackRate(value:number){rate.value=value;output.send('speed',{rate:value})}
  volume=1
  muted=false
}
const clock=new GestureClock()
const gestures=useMobilePlayerGestures({
  enabled:true,interaction:'portrait',device:createPlayerPlatform().device,
  surface:()=>props.active?props.portraitPresentationHost:undefined,
  video:()=>clock, visible:()=>{},onVolume:()=>{},holdSpeed:()=>holdSpeed.value,
  onContact:()=>emit('gesture-start'),onTap:()=>{if(!gestures.consumeClick())togglePlay()},
  onSwipe:direction=>emit('swipe',direction),onSwipeProgress:dy=>emit('swipe-progress',dy),
  onSwipeCancel:()=>emit('swipe-cancel'),
})
async function load(){
  if(!mounted||!root.value||failed)return
  if(attached)output.send('pause')
  const id=output.next()
  const key=props.videoKey
  ownerKey=key
  loadedUrl=props.url
  checkpoint=playbackResumeKey(key,props.url)
  ready.value=false;playing.value=false;ended.value=false;waiting.value=true
  attached=false;sentNext='';position.value=duration.value=buffered.value=0
  started=performance.now()
  wanted=allowResume
  rate.value=1
  gestures.cancel()
  clearTimeout(nextTimer)
  clearTimeout(watchdog)
  watchdog=setTimeout(fallback,12000)
  let seconds=readPlaybackTime(checkpoint)
  if(seconds<=5||props.resumeImmediately){
    const saved=await props.resolveResume().catch(()=>0)
    if(!output.current(id)||key!==props.videoKey||loadedUrl!==props.url||!mounted||failed)return
    if(saved>5||seconds<=5)seconds=saved
  }
  const start=Number.isFinite(seconds)&&seconds>5?Math.max(0,seconds-(props.resumeImmediately?0:1)):0
  attached=true
  output.send('load',{...geometry(),source:dramaResource(props.url),position:Math.round(start*1000),play:props.active&&wanted&&!held})
}
type NativeState={owner:string;revision:number;kind:string;warm:boolean;position:number;duration:number;buffered:number;playing:boolean;wanted:boolean;buffering:boolean}
function update(event:Event){
  const data=(event as CustomEvent<NativeState>).detail
  if(!data||failed||!output.accepts(data)||ownerKey!==props.videoKey||loadedUrl!==props.url)return
  if(data.kind==='error'){fallback();return}
  if(!Number.isFinite(data.position)||!Number.isFinite(data.duration))return
  const wasPlaying=playing.value
  playing.value=data.playing
  const frame = data.kind==='frame'||data.kind==='decoded'
  const wasWaiting=waiting.value
  waiting.value=data.buffering || (!ready.value&&!frame)
  if (ready.value && wasWaiting!==waiting.value) {
    clearTimeout(watchdog)
    if(waiting.value && wanted && props.active) watchdog=setTimeout(fallback,15000)
  }
  position.value=data.position/1000
  duration.value=data.duration/1000
  buffered.value=data.buffered/1000
  if(wasPlaying&&!playing.value)clock.dispatchEvent(new Event('pause'))
  if(data.kind==='interrupted') {wanted=false;allowResume=false}
  if(frame){
    clearTimeout(watchdog)
    layout()
    ready.value=true
    emit('media-ready',ownerKey)
    emit('media-presented',ownerKey,data.kind==='frame')
    void recordDiagnosticEvent('short_drama_step',{operation:'native_first_frame',prepared:data.warm,elapsed_ms:Math.round(performance.now()-started),presented:data.kind==='frame'})
    planNext()
  }
  if(data.kind==='ended'){
    if(ended.value)return
    persist(true)
    ended.value=true
    clearPlaybackTime(checkpoint)
    clock.dispatchEvent(new Event('ended'))
    if(props.active)emit('ended')
  }else if(data.kind==='progress'||wasPlaying&&!playing.value)persist(!playing.value)
}
function interrupted(event:Event){
  const state=(event as CustomEvent).detail
  if(state==='noisy'){allowResume=false;pause()}
  if(state==='background'){gestures.cancel();persist(true)}
}
watch(()=>[props.url,props.videoKey] as const,()=>void load(),{flush:'post'})
watch(()=>props.nextUrl,planNext,{flush:'post'})
watch(pictureFit,layout,{flush:'post'})
watch(()=>props.active,active=>{
  if(!active){
    clearTimeout(watchdog)
    clearTimeout(nextTimer)
    persist(true)
    output.send('pause')
    output.send('next',{source:''})
    sentNext=''
    setFullscreen(false)
    settings.value=false
  }
  else if(wanted&&!held){if(waiting.value)watchdog=setTimeout(fallback,12000);output.send('play');planNext()}
})
onMounted(()=>{
  mounted=true
  output.attach(root.value!)
  window.addEventListener('cczj:drama',update)
  window.addEventListener('cczj:player-interruption',interrupted)
  window.addEventListener('cczj:android-overlay-back',back)
  window.addEventListener('pagehide',fallbackOnClose)
  resize=new ResizeObserver(layout)
  resize.observe(root.value!)
  void load()
})
function fallbackOnClose(){
  persist(true)
  clearTimeout(nextTimer)
  clearTimeout(watchdog)
  setFullscreen(false)
  output.release()
}
onBeforeUnmount(()=>{
  mounted=false
  persist(true)
  clearTimeout(watchdog);clearTimeout(nextTimer)
  resize?.disconnect()
  window.removeEventListener('cczj:drama',update)
  window.removeEventListener('cczj:player-interruption',interrupted)
  window.removeEventListener('cczj:android-overlay-back',back)
  window.removeEventListener('pagehide',fallbackOnClose)
  setFullscreen(false)
  output.release()
})
defineExpose({
  isPlaying:playing,video:()=>null,canPersistProgress:()=>ready.value,togglePlay,
  toggleFullscreen:()=>setFullscreen(!fullscreen.value),togglePiP:()=>{},openPlaybackSettings:()=>{settings.value=true},
  flush:()=>persist(true),
  hold(value:boolean){
    held=value
    if(value)output.send('pause')
    else if(wanted&&props.active&&ownerKey===props.videoKey&&loadedUrl===props.url)output.send('play')
  },
})
</script>

<template>
 <div ref="root" class="native-drama cczj-relative cczj-w-full cczj-h-full">
  <div v-if="waiting" class="native-wait cczj-absolute cczj-inset-0 cczj-flex cczj-items-center cczj-justify-center cczj-pointer-events-none"><Spinner /></div>
  <PortraitPlayerControls :current="position" :duration="duration" :buffer-ranges="ranges" :playing="playing" :boosting="gestures.boosting.value" :boost-rate="rate" :muted="false" :ready="ready&&!waiting" :fullscreen="fullscreen" can-fullscreen visible @play="togglePlay" @seek="seek" @fullscreen="setFullscreen(!fullscreen)">
   <slot name="portrait-info"/>
  </PortraitPlayerControls>
  <CczjMobilePlayerDrawer :open="settings" :title="t('settings.playback')" :host="portraitPresentationHost" :fullscreen="fullscreen" placement="bottom" solid lazy @close="settings=false">
   <div class="cczj-flex cczj-items-center cczj-justify-between">
    <span>{{t('player.autoNext')}}</span>
    <ToggleSwitch :model-value="autoNextEnabled" :ariaLabel="t('player.autoNext')" @update:model-value="toggleAutoNext"/>
   </div>
   <PlayerDisplayPreferences :hold-speed="holdSpeed" :picture-fit="pictureFit" @hold-speed="setHoldSpeed" @picture-fit="setPictureFit"/>
   <Button @click="fallback">{{t('shortDrama.webPlayer')}}</Button>
  </CczjMobilePlayerDrawer>
 </div>
</template>

<style>
/* Only the committed scene and its ancestors form the transparent viewport.
   Other pages and the navigation rail retain their own backgrounds. */
html[data-drama-window],html[data-drama-window] [data-drama-window] { background:transparent !important; }
html[data-drama-window] .cczj-mobile-route-backdrop,
html[data-drama-window] .cczj-mobile-route-viewport::before,
html[data-drama-window] .cczj-mobile-route-scene::after,
html.cczj-drama-immersive .cczj-mobile-navigation { @apply cczj-hidden; }
.native-drama .native-wait { z-index:3; color:#fff; }
</style>
