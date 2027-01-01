export const operations = ['list','categories','search','detail','play'] as const
export type Operation = typeof operations[number]
export type Rule = {
  path: string
  method: string
  query: Record<string,string>
  body: Record<string,string>
  headers: Record<string,string>
  fields: Record<string,string>
  response: Record<string,string | string[]>
  category_name?:string
  next_cursor?:string
  lines?:string
  line_name?:string
  episodes?:string
  episode_url?:string
  episode_name?:string
  episode_id?:string
}
export interface RuleDoc { version:3;strategy:'custom_json';operations:Partial<Record<Operation,Rule>> }
export function newRule(name:Operation):Rule {
  const query:Record<string,string> = {}
  if(name==='list'||name==='search')query.page='{page}'
  if(name==='search')query.q='{keyword}'
  if(name==='detail'||name==='play')query.id='{id}'
  return {method:'GET',path:'',query,body:{},headers:{},fields:{},response:{list_path:'$'}}
}
export function template(){
  return JSON.stringify({version:3,strategy:'custom_json',operations:{list:newRule('list'),detail:newRule('detail')}},null,2)
}
export function parseRule(raw?:string):RuleDoc|null {
  if(!raw||raw.length>65536)return null
  try {
    const doc=JSON.parse(raw)
    if(doc?.version!==3||doc.strategy!=='custom_json'||!doc.operations||typeof doc.operations!=='object'||Array.isArray(doc.operations))return null
    for(const [key,op] of Object.entries(doc.operations)){
      if(!operations.includes(key as Operation)||!op||typeof op!=='object'||Array.isArray(op))return null
      const obj=op as Rule
      if(obj.method!==undefined && !['GET','POST_JSON','POST_FORM'].includes(obj.method))return null
      for(const [name,value] of Object.entries(obj)){
        if(!['body','query','headers','response','fields'].includes(name)&&typeof value!=='string')return null
      }
      for(const map of [obj.fields,obj.query,obj.body,obj.headers,obj.response]){
        if(map!==undefined&&(!map||typeof map!=='object'||Array.isArray(map)))return null
        for(const [name,value] of Object.entries(map??{})){
          if(name==='ok_codes' && map===obj.response){
            if(!Array.isArray(value)||!value.every(code=>typeof code==='string'))return null
          }else if(typeof value!=='string')return null
        }
      }
    }
    return doc
  }catch{return null}
}
export function sourceCapabilities(raw?:string){
  const doc=parseRule(raw)
  const list=doc?.operations.list
  return {search:!doc || !!doc.operations.search,incremental:!doc || !!list && [list.path,...Object.values(list.query??{}),...Object.values(list.body??{})].some(v=>typeof v==='string'&&v.includes('{hours}'))}
}
const names:Record<string,string[]> = {
  vod_id:['vod_id','video_id','id','vid','movieId'],vod_name:['vod_name','title','name','videoName'],
  vod_pic:['vod_pic','poster','cover','pic','image','thumbnail'],type_id:['type_id','category_id','categoryId','cid'],
  type_name:['type_name','categoryName','category','genre'],vod_year:['vod_year','year'],vod_area:['vod_area','area','region'],
  vod_remarks:['vod_remarks','remarks','statusText'],vod_content:['vod_content','description','intro','summary'],
  vod_play_url:['vod_play_url','playUrl','play_url','url'],vod_play_from:['vod_play_from','playFrom'],
  vod_actor:['vod_actor','actors','actor'],vod_director:['vod_director','director']
}
export const videoFields=Object.keys(names)
export const categoryFields=['type_id','type_name','type_pid']
type Row=Record<string,unknown>
function record(v:unknown):v is Row{return !!v && typeof v==='object'&&!Array.isArray(v)}
function key(row:Row,keys:string[]){return keys.find(k=>['string','number','boolean'].includes(typeof row[k]))}
function firstArray(row:Row,keys:string[]){return keys.find(k=>Array.isArray(row[k])&&record(row[k][0]))}
export function infer(raw:string,operation:Operation){
  const root:unknown=JSON.parse(raw)
  const aliases=operation==='categories'?{type_id:['id','type_id','cid'],type_name:['name','type_name','title'],type_pid:['parentId','pid','type_pid']}:names
  let best:{score:number;row:Row;path:string;fields:Record<string,string>}|undefined
  const response:Rule['response']={}
  let remaining=120
  function visit(value:unknown,path:string,depth:number){
    if(--remaining<0||depth>5)return
    const array=Array.isArray(value)
    const row=array?value[0]:value
    if(!record(row))return
    const fields:Record<string,string>={}
    for(const [target,keys] of Object.entries(aliases)){
      const found=key(row,keys)
      if(found)fields[target]=found
    }
    if(record(row.category)){
      if(key(row.category,['id']))fields.type_id='category.id'
      if(key(row.category,['name']))fields.type_name='category.name'
    }
    const score=Object.keys(fields).length+(array?2:0)+(fields.vod_name?4:0)+(fields.vod_id?3:0)
    if(!best||score>best.score)best={score,row,path:path||'$',fields}
    if(array)return
    const prefix=path?path+'.':''
    for(const [target,keys] of Object.entries({page_path:['page','currentPage'],pagecount_path:['pagecount','pages','totalPages','last_page'],total_path:['total','totalCount']})){
      const found=key(row,keys)
      if(found)response[target]=prefix+found
    }
    for(const [k,v] of Object.entries(row).slice(0,80)){
      if(record(v)||Array.isArray(v))visit(v,prefix+k,depth+1)
    }
  }
  visit(root,'',0)
  if(!best || !best.score)throw new Error()
  const {row,path,fields}=best
  response.list_path=path
  const patch:Partial<Rule>={response,fields}
  if(operation==='detail'||operation==='play'){
    const lines=firstArray(row,['lines','playLines','play_lines','sources'])
    const line=lines?(row[lines] as Row[])[0]:row
    const episodes=firstArray(line,['episodes','items','playlist','urls','videos'])
    if(episodes){
      if(lines){patch.lines=lines;patch.line_name=key(line,['name','label','title'])}
      const ep=(line[episodes] as Row[])[0]
      patch.episodes=episodes
      patch.episode_name=key(ep,['name','title','label','ep_name','number'])
      patch.episode_url=key(ep,['url','playUrl','play_url','ep_url','src'])
      patch.episode_id=key(ep,['id','episodeId','ep_id'])
    }
  }
  return patch
}
