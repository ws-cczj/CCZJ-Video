/** Reader-owned hot copies. Persistent content belongs to the Go blob cache;
 * keys include its source revision and durable chapter identity. */
export function readingContentCache<T>(limits:{entries:number;bytes:number;ttl:number}) {
 const entries=new Map<string,{value:T;bytes:number;expires:number}>()
 let bytes=0,generation=0
 function evict(key:string){const old=entries.get(key);if(old)bytes-=old.bytes;entries.delete(key)}
 // Explicit invalidation also rejects content that was in flight before retry.
 function remove(key:string){generation++;evict(key)}
 function clear(){generation++;entries.clear();bytes=0}
 function get(key:string):T|undefined {
  const saved=entries.get(key)
  if(!saved)return
  if(saved.expires<=Date.now()){evict(key);return}
  entries.delete(key);entries.set(key,saved)
  return saved.value
 }
 function put(key:string,value:T,size:number,started:number) {
  if(!key||started!==generation)return
  evict(key)
  if(size>limits.bytes)return
  entries.set(key,{value,bytes:size,expires:Date.now()+limits.ttl});bytes+=size
  while(entries.size>limits.entries||bytes>limits.bytes)evict(entries.keys().next().value!)
 }
 return {get,put,remove,clear,generation:()=>generation}
}

export function readingStringBytes(values: readonly string[] | null | undefined): number {
  return values?.reduce((bytes, value) => bytes + 16 + value.length * 2, 0) ?? 0
}
