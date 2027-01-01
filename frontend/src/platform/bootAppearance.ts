import { isDesktopRuntime, isMobileRuntime } from '../api/runtime'
import { setDesktopFestivalIcon } from '../api/events'
import springIcon from '../../../build/android/app/src/main/res/drawable/cczj_spring.png'
export { springIcon }
import { CCZJ } from '../constants/cczj'
/** Disposable first-paint cache, shared with index.html and the native launch
 * surface. Authoritative theme preferences stay in SQLite. */
export function cacheLaunchBackground(color: string,mode?:'video'|'novel'|'comic'): void {
  if (!/^#[\da-f]{6}$/i.test(color)) return
  try { localStorage.setItem(CCZJ.Storage.bootBackground, color) } catch { /* WebView storage can be disabled. */ }
  if(mode)try{localStorage.setItem(CCZJ.Keys.bootBackground(mode),color)}catch{}
  if (typeof document !== 'undefined') document.documentElement.style.setProperty('--cczj-boot-bg',color)
  try { (window as unknown as {wails?:{cacheLaunchBackground?:(color:string)=>void}}).wails?.cacheLaunchBackground?.(color) } catch { /* Older native host. */ }
}

export function prepareModeBackground(mode:'video'|'novel'|'comic'):void {
  let color=mode==='comic'?'#fffaf5':'#faf9f6'
  try{const saved=localStorage.getItem(CCZJ.Keys.bootBackground(mode));if(/^#[\da-f]{6}$/i.test(saved||''))color=saved!}catch{}
  cacheLaunchBackground(color)
}

export function springNavigationIcon(name:string):string {
  return name==='home'?'spring-home':name==='star'?'spring-star':name
}

export async function applySeasonIcon(enabled:boolean):Promise<void>{
  const link=document.querySelector<HTMLLinkElement>('link[rel="icon"]')
  if(link)link.href=enabled?springIcon:'data:,'
  if(isMobileRuntime()){
    const bridge=(window as unknown as {wails?:{setSpringIcon?:(enabled:boolean)=>void}}).wails
    bridge?.setSpringIcon?.(enabled)
  }else if(isDesktopRuntime())await setDesktopFestivalIcon(enabled)
}
