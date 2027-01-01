<script setup lang="ts">
import {computed,ref,watch,nextTick,shallowRef,onScopeDispose} from 'vue'
import {tr} from '../../locales'
import {PreviewVideoRule,ExportVideoRule} from '../../api/app'
import {normalizeApiError} from '../../api/errors'
import {createRequestScope} from '../../api/requestScope'
import {readFileText} from '../../api/fileTransfer'
import {useViewActivity} from '../../composables/useViewActivity'
import {useGeneration} from '../../composables/useGeneration'
import {revealDiagnosticExport} from '../../platform/diagnosticFiles'
import Icon from '../../components/Icon.vue'
import {Button,Select,Segment,NumberField} from '../../components/ui'
import {parseRule,operations,newRule,infer,categoryFields,videoFields,type Operation,type Rule} from './videoRules'

const tab=ref('requestTab')
const tabs=computed(()=>['requestTab','mappingTab','previewTab','fileTab'].map(value=>({value,label:tr('rules.'+value)})))
const operationOptions=computed(()=>operations.map(value=>({value,label:tr('rules.'+value)})))
const fileInput=ref<HTMLInputElement>()
const invalidMaps=ref(new Set<string>())
const emit=defineEmits<{base:[value:string];valid:[value:boolean]}>()
const raw=defineModel<string>({required:true})
const props=defineProps<{base:string;original:string;opened:boolean}>()
const active=useViewActivity(()=>props.opened,'committed')
const op=ref<Operation>('list')
const doc=computed(()=>parseRule(raw.value))
const rule=computed(()=>doc.value?.operations[op.value])
const sample=ref(''),problem=ref(''),notice=ref(''),busy=ref(false)
const review=()=>void nextTick(()=>{if(active.value)notice.value=tr('rules.review')})
const variables=ref({page:1,limit:24,hours:0,keyword:'',category:'',id:'',episode:'',cursor:''})
const preview=shallowRef<Awaited<ReturnType<typeof PreviewVideoRule>>>()
const scope=createRequestScope(), generation=useGeneration()
const methods=['GET','POST_JSON','POST_FORM'].map(value=>({value,label:value.replace('_',' ')}))
const maps=['query','headers','body'] as const
const paths=['list_path','code_path','ok_codes','msg_path','page_path','pagecount_path','total_path'] as const
const playback=['lines','line_name','episodes','episode_name','episode_url','episode_id'] as const
const comparison=computed(()=>{
 const old=parseRule(props.original)
 if(!old||!doc.value)return []
 return operations.filter(name=>JSON.stringify(old.operations[name])!==JSON.stringify(doc.value?.operations[name]))
})
function stop(){generation.invalidate();scope.cancel();busy.value=false}
watch([raw,op,()=>props.base,active,variables,sample],()=>{
 stop();preview.value=undefined;problem.value='';notice.value=''
},{deep:true,flush:'sync'})
watch(op,()=>{sample.value='';tab.value='requestTab'})
watch([doc,invalidMaps],()=>emit('valid',!!doc.value && !invalidMaps.value.size),{deep:true,immediate:true})
onScopeDispose(stop)
function set(next:Partial<Rule>|null){
 const d=doc.value
 if(!d)return
 const ops={...d.operations}
 if(!next)invalidMaps.value.clear()
 if(next)ops[op.value]={...(rule.value??newRule(op.value)),...next}
 else delete ops[op.value]
 raw.value=JSON.stringify({...d,operations:ops},null,2)
}
function input(e:Event){return (e.target as HTMLInputElement).value}
function field(group:'fields'|'response',k:string,v:string){
 const values:Record<string,string|string[]>={...rule.value?.[group]}
 if(v)values[k]=k==='ok_codes'?v.split(',').map(s=>s.trim()):v.trim()
 else delete values[k]
 set({[group]:values})
}
function fromURL(){
 try{
  const u=new URL(props.base.trim())
  if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.hash)throw new Error()
  const query:Record<string,string>=Object.create(null)
  const aliases=new Map(Object.entries({pg:'page',page:'page',pageindex:'page',pagenum:'page',limit:'limit',size:'limit',pagesize:'limit',h:'hours',hours:'hours',category:'category',type_id:'category',t:'category',wd:'keyword',q:'keyword',keyword:'keyword',id:'id',ids:'id',vod_id:'id',cursor:'cursor'}))
  for(const [key,value] of u.searchParams){
   if(/auth|cookie|pass|secret|token|api[-_]?key|^key$|credential|sign/i.test(key)||key in query)throw new Error()
   const variable=aliases.get(key.toLowerCase())
   query[key]=variable?'{'+variable+'}':value
  }
  emit('base',u.origin+'/')
  set({path:u.pathname,query});void nextTick(resetParams)
  review()
 }catch{problem.value=tr('rules.badAddress')}
}
type Group = typeof maps[number]
type Pair = {key:string;value:string}
const params=ref<Record<Group,Pair[]>>({query:[],headers:[],body:[]})
function resetParams(){
 for(const group of maps)params.value[group]=Object.entries(rule.value?.[group]??{}).map(([key,value])=>({key,value}))
}
watch(op,resetParams,{immediate:true})
watch(tab,()=>{stop();preview.value=undefined;problem.value='';notice.value=''})
function updateMap(group:Group){
 const entries:Record<string,string>=Object.create(null)
 for(const pair of params.value[group]){
  const key=pair.key.trim()
  if(!key&&!pair.value)continue
  if(!key||key in entries){invalidMaps.value.add(group);return}
  entries[key]=pair.value
 }
 invalidMaps.value.delete(group)
 set({[group]:entries})
}
function changeMethod(method:string){
 if(method==='GET'){params.value.body=[];invalidMaps.value.delete('body')}
 set({method,body:method==='GET'?{}:rule.value?.body})
}
function editRaw(value:string){
 invalidMaps.value.clear()
 raw.value=value
 void nextTick(resetParams)
}
const inputs=computed(()=>Object.keys(variables.value).filter(k=>JSON.stringify(rule.value??{}).includes('{'+k+'}')) as (keyof typeof variables.value)[])
function analyze(){
 try{const patch=infer(sample.value,op.value);set({...patch,response:{...rule.value?.response,...patch.response},fields:{...rule.value?.fields,...patch.fields}});tab.value='mappingTab';review()}
 catch{problem.value=tr('rules.badSample')}
}
async function run(action:'local'|'network'|'copy'|'export'|'import',file?:File){
 stop()
 const token=generation.begin()
 const current=()=>generation.isCurrent(token)&&active.value
 busy.value=true;notice.value='';problem.value='';preview.value=undefined
 try{
  if(action==='import'&&file){
   const text=await scope.run(()=>readFileText(file,65536))
   if(!current())return
   if(!parseRule(text))throw new Error(tr('rules.invalid'))
   editRaw(text);review();return
  }
  if(invalidMaps.value.size)throw new Error(tr('rules.pairs'))
  if(!doc.value)throw new Error(tr('rules.invalid'))
  if(action==='export'){
   const path=await scope.run(()=>ExportVideoRule(props.base.trim(),raw.value))
   if(current())await revealDiagnosticExport(path)
   return
  }
  const result=await scope.run(()=>PreviewVideoRule(props.base.trim(),raw.value,action==='copy'?'list':op.value,JSON.stringify(variables.value),action==='local'?sample.value:'',action==='network'))
  if(!current())return
  if(action==='copy'){await navigator.clipboard.writeText(raw.value);if(current())notice.value=tr('logs.copied');return}
  preview.value=result
 }catch(e){if(current())problem.value=e instanceof Error?e.message:normalizeApiError(e).message}
 finally{if(current())busy.value=false}
}
function importFile(e:Event){
 const el=e.target as HTMLInputElement,file=el.files?.[0];el.value=''
 if(file)void run('import',file)
}
</script>
<template>
 <section class="rule-editor cczj-grid cczj-gap-6 cczj-min-w-0 cczj-text-sm">
  <Segment :model-value="tab" :options="tabs" wrap @update:model-value="!invalidMaps.size && (tab=String($event))"/>
  <div v-if="tab!=='fileTab'" class="cczj-grid cczj-gap-5 cczj-min-w-0">
   <div class="rule-row cczj-flex cczj-flex-wrap cczj-gap-4 cczj-items-center">
    <Select :model-value="op" :options="operationOptions" :ariaLabel="tr('rules.operation')" :disabled="!!invalidMaps.size" @update:model-value="op=$event as Operation"/>
    <Select v-if="rule && tab==='requestTab'" :model-value="rule.method||'GET'" :options="methods" :ariaLabel="tr('rules.method')" @update:model-value="changeMethod(String($event))"/>
    <Button v-if="rule && op!=='list' && op!=='detail'" size="sm" variant="text" @click="set(null);nextTick(resetParams)">{{tr('rules.remove')}}</Button>
   </div>
   <p v-if="!doc" role="alert">{{tr('rules.invalid')}}</p>
   <Button v-else-if="!rule" @click="set(newRule(op));nextTick(resetParams)">{{tr('rules.enable')}}</Button>
   <div v-else-if="tab==='requestTab'" :key="op" class="cczj-grid cczj-gap-5 cczj-min-w-0">
    <span class="cczj-text-muted">{{tr('rules.publicOnly')}}</span>
    <Button v-if="base.includes('?')" variant="secondary" :disabled="!!invalidMaps.size" @click="fromURL">{{tr('rules.fromURL')}}</Button>
    <label>{{tr('rules.path')}}<input :value="rule.path" @change="set({path:input($event).trim()})"></label>
    <small class="cczj-wrap-anywhere">{{tr('rules.variables')}} <code v-pre>{page} {limit} {keyword} {category} {hours} {id} {episode} {cursor}</code></small>
    <div v-for="group in maps.filter(k=>k!=='body'||rule?.method?.startsWith('POST'))" :key="group" class="cczj-grid cczj-gap-3 cczj-min-w-0">
     <div class="cczj-flex cczj-items-center cczj-justify-between cczj-gap-4">
      <strong>{{tr('rules.'+group)}}</strong>
      <Button size="sm" variant="text" @click="params[group].push({key:'',value:''})"><Icon name="plus" :size="14"/>{{tr('rules.addParam')}}</Button>
     </div>
     <div v-for="(pair,i) in params[group]" :key="i" class="rule-pair cczj-grid cczj-gap-3 cczj-items-center">
      <input v-model="pair.key" :aria-label="tr('rules.paramName')" :placeholder="tr('rules.paramName')" @input="updateMap(group)">
      <input v-model="pair.value" :aria-label="tr('rules.paramValue')" :placeholder="tr('rules.paramValue')" @input="updateMap(group)">
      <Button variant="text" icon :aria-label="tr('common.delete')" @click="params[group].splice(i,1);updateMap(group)"><Icon name="x" :size="16"/></Button>
     </div>
    </div>
   </div>
   <div v-else-if="tab==='mappingTab'" class="cczj-grid cczj-gap-5 cczj-min-w-0">
    <strong>{{tr('rules.mapping')}}</strong>
     <div class="mapping cczj-grid cczj-gap-3">
      <label v-for="k in paths" :key="k">{{tr('rules.'+k)}}<input :value="rule.response?.[k]" @change="field('response',k,input($event))"></label>
      <label>{{tr('rules.next_cursor')}}<input :value="rule.next_cursor" @change="set({next_cursor:input($event)})"></label>
      <label v-if="op==='list'||op==='search'">{{tr('rules.category_name')}}<input :value="rule.category_name" @change="set({category_name:input($event)})"></label>
      <label v-for="k in op==='categories'?categoryFields:videoFields" :key="k">{{tr('rules.'+k)}}<input :value="rule.fields?.[k]" @change="field('fields',k,input($event))"></label>
     </div>
    <p v-if="op==='play'" class="cczj-text-muted">{{tr('rules.playHint')}}</p>
    <details v-if="op==='detail'||op==='play'"><summary>{{tr('rules.streams')}}</summary>
     <div class="mapping cczj-grid cczj-gap-3"><label v-for="k in playback" :key="k">{{tr('rules.'+k)}}<input :value="rule[k]" @change="set({[k]:input($event)})"></label></div>
    </details>
   </div>
   <template v-else>
    <label>{{tr('rules.sample')}}<textarea v-model="sample" rows="5" maxlength="1048576" spellcheck="false"/></label>
    <div class="cczj-flex cczj-flex-wrap cczj-gap-2">
     <Button size="sm" :disabled="!sample||busy" @click="analyze">{{tr('rules.infer')}}</Button>
     <Button size="sm" :disabled="busy" @click="run('local')">{{tr('rules.local')}}</Button>
    </div>
    <details v-if="inputs.length" open><summary>{{tr('rules.inputs')}}</summary>
     <div class="mapping cczj-grid cczj-gap-3">
      <div v-for="k in inputs" :key="k" class="cczj-grid cczj-gap-3 cczj-min-w-0">{{tr('rules.'+k)}}
       <NumberField v-if="k==='page'||k==='hours'||k==='limit'" v-model="variables[k]" :ariaLabel="tr('rules.'+k)"/>
       <input v-else v-model="variables[k]" :aria-label="tr('rules.'+k)">
      </div>
     </div>
    </details>
    <Button v-if="busy" @click="stop">{{tr('common.cancel')}}</Button>
    <Button v-else-if="op!=='play'||!JSON.stringify(rule).includes('{episode}')" variant="primary" :disabled="!base.trim()" @click="run('network')">{{tr('rules.network')}}</Button>
   </template>
  </div>
  <div v-else class="cczj-grid cczj-gap-4 cczj-min-w-0">
   <div class="cczj-flex cczj-flex-wrap cczj-gap-2">
    <input ref="fileInput" class="cczj-hidden" type="file" accept=".json,application/json" @change="importFile">
    <Button size="sm" variant="secondary" :disabled="busy" @click="fileInput?.click()">{{tr('rules.import')}}</Button>
    <Button size="sm" :disabled="busy" @click="run('copy')">{{tr('rules.copy')}}</Button>
    <Button size="sm" :disabled="busy" @click="run('export')">{{tr('rules.export')}}</Button>
   </div>
   <details v-if="comparison.length">
    <summary>{{tr('rules.changed')}} {{comparison.map(n=>tr('rules.'+n)).join(' / ')}}</summary>
    <template v-for="name in comparison" :key="name">
     <strong>{{tr('rules.'+name)}}</strong>
     <pre>− {{JSON.stringify(parseRule(original)?.operations[name]??null,null,2)}}
+ {{JSON.stringify(doc?.operations[name]??null,null,2)}}</pre>
    </template>
   </details>
   <label>{{tr('rules.json')}}<textarea :value="raw" @input="editRaw(input($event))" rows="12" spellcheck="false" maxlength="65536"/></label>
   <Button v-if="busy" @click="stop">{{tr('common.cancel')}}</Button>
  </div>
  <span v-if="invalidMaps.size" role="alert" class="cczj-text-danger">{{tr('rules.pairs')}}</span>
   <span v-if="notice" role="status">{{notice}}</span>
   <span v-if="problem||preview?.problem" role="alert" class="cczj-text-danger cczj-wrap-anywhere">{{problem||preview?.problem}}</span>
   <div v-if="preview" role="status" class="cczj-wrap-anywhere">
    <strong>{{preview.status?'HTTP '+preview.status:tr('rules.local')}} · {{preview.elapsed}} ms</strong>
    <p>{{preview.request}}</p>
    <p>{{tr('rules.results',{count:preview.count,pages:preview.pages})}}</p>
    <p v-for="(item,i) in preview.videos" :key="i">{{item}}</p>
    <pre v-if="preview.response">{{preview.response}}</pre>
   </div>
 </section>
</template>
<style scoped>
.rule-editor { grid-template-columns:minmax(0,1fr); border-top:1px solid var(--border); padding-top:16px; }
.rule-pair { grid-template-columns:minmax(0,2fr) minmax(0,3fr) auto; }
.rule-row > :not(.ui-btn) { flex:1 1 130px; @apply cczj-min-w-0; }
.mapping { grid-template-columns:repeat(auto-fit,minmax(min(100%,170px),1fr)); }
label { @apply cczj-grid cczj-gap-3 cczj-min-w-0 cczj-text-secondary; }
summary { @apply cczj-cursor-pointer cczj-text-accent cczj-py-4; display:list-item; }
input:not([type="file"]),textarea,pre { @apply cczj-w-full cczj-min-w-0 cczj-border cczj-rounded-md cczj-text-primary cczj-p-5; box-sizing:border-box; background:var(--bg-input); font:inherit; }
textarea,pre { @apply cczj-overflow-auto; max-height:300px; font-family:monospace; resize:vertical; }
input:focus,textarea:focus { border-color:var(--accent); }
</style>
