import { readingRequest } from '../../api/requestChain'
import { readingContentCache, readingStringBytes } from '../../reading/contentCache'
import { fetchComicContext,fetchChapterPages } from '../../api/library'
import type { ChapterPagesDTO,ReadingContextDTO,ReadingLocationDTO } from '../../api/library'
import type { ComicChapter,ComicPage,ComicSeries } from '../domain'

export interface ComicEpisode {
 item:ComicSeries;chapter:ComicChapter;previous:ComicChapter|null;next:ComicChapter|null
 index:number;count:number;cacheIdentity:string;pages:ComicPage[];warnings:string[];fromCache:boolean;ratios:number[]
}
/** Cache page tables, never decoded bitmaps. At most five images remain mounted
 * in the reader; the existing image proxy owns persistent image bytes. */
export function comicReaderSession(context=fetchComicContext,content=fetchChapterPages,limits={entries:12,bytes:2*1024*1024,ttl:5*60*1000}) {
 const cache=readingContentCache<{pages:ComicPage[];warnings:string[];ratios:number[]}>(limits)
 function remember(key:string, content:ChapterPagesDTO, started=cache.generation()) {
   const pages = (content.pages ?? []).filter((page): page is ComicPage => !!page?.url)
   const warnings = content.warnings ?? []
   if (pages.length) {
     const bytes = 256 + key.length * 2 + readingStringBytes(warnings)
       + pages.reduce((sum, page) => sum + page.url.length * 2 + 64, 0)
     cache.put(key, {pages, warnings, ratios: []}, bytes, started)
   }
   return pages.map(page => ({...page}))
 }
 function read(location:ReadingLocationDTO) {
  const started=cache.generation()
  return readingRequest<ComicEpisode>(async request=>{
   const view:ReadingContextDTO=await request(context(location)),chapter=view.chapter
   if(!view.item||!chapter)throw new Error('NOT_FOUND: 这一话不在目录里')
   const saved=cache.get(view.cacheIdentity)
   if (saved) return {...view,item:view.item,chapter,ratios:[...saved.ratios],pages:saved.pages.map(page=>({...page})),warnings:[...saved.warnings],fromCache:true}
   const found=await request(content(chapter.id))
   const pages=remember(view.cacheIdentity,found,started)
   return {...view,item:view.item,chapter,ratios:[],pages,warnings:[...(found.warnings??[])],fromCache:found.fromCache}
  })
 }
 function rememberRatio(key: string, index: number, ratio: number) {
   const saved = cache.get(key)
   if (saved && index >= 0 && index < saved.pages.length && Number.isFinite(ratio) && ratio > 0) saved.ratios[index] = ratio
 }
 return {read,clear:cache.clear,invalidate:cache.remove,remember,rememberRatio}
}
