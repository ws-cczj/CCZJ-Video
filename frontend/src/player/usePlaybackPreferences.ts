import { CCZJ } from '../constants/cczj'
import { ref, watch, onMounted, type Ref } from 'vue'
import { readStorageBoolean, writeStorage } from '../platform/storage'
import { createPlayerSettings } from './settings'
import { GetSetting, SetSetting } from '../api/app'
import { createSettingsQueue } from '../api/settingsQueue'
import { useErrorStore } from '../stores/error'
import { tr } from '../locales'

export const HOLD_SPEEDS = [2, 2.5, 3, 4] as const
export const PICTURE_FITS = ['auto', 'contain', 'cover', 'fill', 'width', 'height'] as const
export type PictureFit = typeof PICTURE_FITS[number]
const holdSpeed = ref(2), pictureFit = ref<PictureFit>('auto')
let holdEdited = false, fitEdited = false, loaded = false, loading: Promise<void> | undefined
// Shared across overlapping player instances so older writes cannot win later.
const preferenceWrites = createSettingsQueue((key,value)=>SetSetting(key,value),(_pending,error)=>{
  if(error)useErrorStore().fromError(tr('player.preferenceSaveFailed'),error,'Player.preferences')
})
function loadDisplayPreferences(): Promise<void> {
  if(loaded)return Promise.resolve()
  if(loading)return loading
  loading=Promise.all([GetSetting(CCZJ.Settings.playerHoldSpeed),GetSetting(CCZJ.Settings.playerPictureFit)]).then(([speed,fit])=>{
    const value=Number(speed)
    if(!holdEdited && HOLD_SPEEDS.some(option=>option===value))holdSpeed.value=value
    if(!fitEdited && PICTURE_FITS.some(option=>option===fit))pictureFit.value=fit as PictureFit
    loaded=true
  }).catch(error=>{useErrorStore().fromError(tr('player.preferenceLoadFailed'),error,'Player.preferences')}).finally(()=>{loading=undefined})
  return loading
}

// A short-drama scene may replace its playback engine without replacing the
// user's autoplay choice. Both engines and the normal player share this key.
let nextPreference: Ref<boolean> | undefined
export function useAutoNext() {
  const autoNextEnabled = nextPreference ??= ref(readStorageBoolean(CCZJ.Storage.autoNext,true))
  function toggleAutoNext(): void {
    const value=!autoNextEnabled.value
    if(writeStorage(CCZJ.Storage.autoNext,value))autoNextEnabled.value=value
  }
  return {autoNextEnabled,toggleAutoNext}
}

/** Persistence and effective values are shared by settings and media events. */
export function usePlaybackPreferences(autoplay:()=>boolean, notify:()=>void) {
  const settings=createPlayerSettings()
  const autoPlayEnabled=ref(readStorageBoolean(CCZJ.Storage.autoPlay,autoplay()))
  const {autoNextEnabled,toggleAutoNext}=useAutoNext()
  const autoResume=ref(settings.read('auto_resume_jump','0')==='1')
  onMounted(()=>{void loadDisplayPreferences()})
  function setHoldSpeed(value:number):void {
    if(!HOLD_SPEEDS.some(option=>option===value))return
    holdEdited=true;holdSpeed.value=value
    void preferenceWrites.set(CCZJ.Settings.playerHoldSpeed,String(value))
  }
  function setPictureFit(value:string):void {
    if(!PICTURE_FITS.some(option=>option===value))return
    fitEdited=true;pictureFit.value=value as PictureFit
    void preferenceWrites.set(CCZJ.Settings.playerPictureFit,value)
  }
  watch(autoplay,value=>{autoPlayEnabled.value=value})
  function toggleAutoPlay():void {
    const value=!autoPlayEnabled.value
    if(writeStorage(CCZJ.Storage.autoPlay,value)){autoPlayEnabled.value=value;notify()}
  }
  function toggleAutoResume():void {
    const value=!autoResume.value
    if(settings.write('auto_resume_jump',value?'1':'0'))autoResume.value=value
  }
  return {settings,autoPlayEnabled,autoNextEnabled,autoResume,toggleAutoPlay,toggleAutoNext,toggleAutoResume,holdSpeed,pictureFit,setHoldSpeed,setPictureFit}
}
