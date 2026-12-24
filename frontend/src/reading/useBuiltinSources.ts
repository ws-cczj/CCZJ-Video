import { computed, onBeforeUnmount, watch, ref } from 'vue'
import { listNovelBuiltinSources, listComicBuiltinSources, type BuiltinSourceRow } from '../api/readingSources'
import { setLibrarySourceEnabled, testLibrarySource } from '../api/library'
import { useViewActivity } from '../composables/useViewActivity'
import { useAsyncResource } from './asyncResource'
import { normalizeApiError } from '../api/app'

export function useBuiltinSources(kind:'novel'|'comic') {
  const query=ref(''),changing=ref(''),actionError=ref('')
  let alive=true,pending:ReturnType<typeof setLibrarySourceEnabled>|null=null
  onBeforeUnmount(()=>{alive=false;pending?.cancel()})
  const resource=useAsyncResource({load:kind==='novel'?listNovelBuiltinSources:listComicBuiltinSources})
  const inspection=useAsyncResource({load:(key:string)=>testLibrarySource(key)})
  const inspecting=ref('')
  const rows=computed(()=>(resource.data.value?.rows??[]).filter((row):row is BuiltinSourceRow=>!!row).filter(row=>[row.name,row.family,row.language,...row.capabilities].join(' ').toLowerCase().includes(query.value.trim().toLowerCase())))
  const inventory=computed(()=>{
    const all=resource.data.value?.rows??[]
    return { ready:all.filter(row=>row?.enabled&&row.searchState==='search_ready').length, cooling:all.filter(row=>row?.enabled&&row.searchRetryAt>now.value).length, unmeasured:all.filter(row=>row?.enabled&&row.state==='unmeasured').length }
  })
  function stateLabel(row:BuiltinSourceRow):string {
    if(['source_unavailable','chapter_verified','sample_verified','restricted','reading_failed','invalid_config','evidence_stale','sample_unconfirmed'].includes(row.state))return `sourceSupply.states.${row.state}`
    if(row.state==='search_ready')return 'sourceRouting.health.ready'
    if(row.state==='search_cooldown')return 'sourceRouting.health.cooling'
    if(['search_failed','search_unavailable','network_unknown','invalid_address','deep_unfinished','discovery_unfinished'].includes(row.state))return 'sourceRouting.health.failed'
    if(row.score>=0)return 'sourceRouting.health.sampled'
    return 'sourceRouting.health.waiting'
  }
  async function inspect(row:BuiltinSourceRow):Promise<void> {
    if(!active.value||inspecting.value)return
    inspecting.value=row.sourceKey
    inspection.data.value=null
    const generation=inspection.generation()+1
    await inspection.run(row.sourceKey)
    if(alive&&active.value&&generation===inspection.generation()){inspecting.value='';await resource.run()}
  }
  function cancelInspection():void {inspection.cancel();inspecting.value=''}
  async function toggle(row:BuiltinSourceRow):Promise<void> {
    if(!active.value||changing.value)return
    changing.value=row.sourceKey;actionError.value=''
    try{pending=setLibrarySourceEnabled(row.sourceKey,!row.enabled);await pending;if(alive&&active.value)await resource.run()}catch(error){if(alive)actionError.value=normalizeApiError(error).message}finally{pending=null;if(alive)changing.value=''}
  }
  const active=useViewActivity(()=>true,'committed')
  const now=ref(Math.floor(Date.now()/1000))
  watch(active,visible=>{
    if(!visible){cancelInspection();resource.cancel();return}
    now.value=Math.floor(Date.now()/1000)
    void resource.run()
  },{immediate:true})
  watch([active,()=>resource.data.value],([visible,data],_,cleanup)=>{
    if(!visible||!data)return
    now.value=Math.floor(Date.now()/1000)
    let next=Infinity
    for(const row of data.rows)if(row){
      for(const at of [row.searchRetryAt,row.checkRetryAt])if(at>now.value)next=Math.min(next,at)
    }
    if(!Number.isFinite(next))return
    const timer=setTimeout(()=>{if(!alive||!active.value)return;now.value=Math.floor(Date.now()/1000);void resource.run()},Math.max(1,next*1000-Date.now()+50))
    cleanup(()=>clearTimeout(timer))
  })
  return { ...resource,now,query,rows,changing,actionError,toggle,inventory,stateLabel,inspection,inspecting,inspect,cancelInspection }
}
