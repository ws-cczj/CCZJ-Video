import { isAndroidRuntime } from '../../api/runtime'
import { presentationProfile } from '../../platform/presentation'
import { proxyHlsURL } from '../hls/proxy'

interface Bridge {
  dramaCommand(message:string):void
  dramaMove(owner:string, fraction:number, duration:number):void
}
function host():Bridge | undefined {
  if (!isAndroidRuntime() || presentationProfile().host !== 'native-mobile') return
  const bridge=(window as unknown as {wails?:Bridge}).wails
  return typeof bridge?.dramaCommand==='function' && typeof bridge.dramaMove==='function' ? bridge : undefined
}
export function supportsDramaOutput(){return !!host()}
export function nativeDramaAvailable(url:string) {
  return /^https?:\/\//i.test(url) && /\.m3u8(?:$|[?#])/i.test(url) && supportsDramaOutput()
}
export function dramaResource(url:string){
  return nativeDramaAvailable(url) ? proxyHlsURL(url).slice('/__cczj/hls?u='.length) : ''
}

let sequence=0
let activeOwner=''
let activeBridge:Bridge | undefined
export function createDramaOutput(){
  const bridge=host()
  const owner='drama-'+Date.now()+'-'+(++sequence)
  let revision=0
  let surfaces:HTMLElement[]=[]
  function attach(el:HTMLElement){
    activeOwner=owner
    activeBridge=bridge
    for(let parent:HTMLElement|null=el;parent;parent=parent.parentElement){
      parent.dataset.dramaWindow=owner
      surfaces.push(parent)
    }
  }
  function send(action:string,args:Record<string,unknown>={}){
    if (!bridge || activeOwner!==owner) return
    bridge.dramaCommand(JSON.stringify({owner,revision,action,...args}))
  }
  function release(){
    if(activeOwner===owner){
      send('release')
      activeOwner=''
      activeBridge=undefined
      document.documentElement.classList.remove('cczj-drama-immersive')
    }
    for(const el of surfaces)if(el.dataset.dramaWindow===owner)delete el.dataset.dramaWindow
    surfaces=[]
  }
  return {
    send,attach,release,
    next(){return ++revision},
    current(id:number){return activeOwner===owner && revision===id},
    accepts(event:{owner:string;revision:number}){return activeOwner===owner && event.owner===owner && event.revision===revision},
  }
}
export function translateDramaOutput(fraction:number,duration=0){
  if(activeOwner)activeBridge?.dramaMove(activeOwner,fraction,Math.round(duration))
}
