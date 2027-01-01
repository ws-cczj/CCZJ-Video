<script setup lang="ts">
import { computed, ref, shallowRef, watch, onScopeDispose } from 'vue'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import { Button, Empty, Skeleton, Spinner } from '../../components/ui'
import { GetShortDramaHistory } from '../../api/app'
import { createRequestScope } from '../../api/requestScope'
import { useGeneration } from '../../composables/useGeneration'
import { formatPlaybackTime } from '../videoInfoFormat'
import RemoteImage from '../../components/RemoteImage.vue'
import Icon from '../../components/Icon.vue'
import VirtualVideoGrid from '../../components/VirtualVideoGrid.vue'
import { useSourceStore } from '../../stores/source'
import { useVideoList } from '../../composables/useVideoList'
import type { Video } from '../../types'

const props = defineProps<{active:boolean;mobile:boolean;historyRevision:number}>()
const emit = defineEmits<{play:[video:Video];random:[];resume:[video:Video,number:number]}>()
const {t}=useI18n()
const {currentSourceKey}=storeToRefs(useSourceStore())
const historyScope=createRequestScope(), historyGeneration=useGeneration()
type ResumeRow = NonNullable<NonNullable<Awaited<ReturnType<typeof GetShortDramaHistory>>>[number]>
const recentTitles=shallowRef<ResumeRow[]>([])
const historyError=ref(false)
function cancelHistory(){
  historyGeneration.invalidate()
  historyScope.cancel()
}
async function refreshHistory(){
  cancelHistory()
  const source=currentSourceKey.value
  if(!props.active||!source)return
  const token=historyGeneration.begin()
  historyError.value=false
  try{
    const rows=await historyScope.run(()=>GetShortDramaHistory(source))
    if(historyGeneration.isCurrent(token))recentTitles.value=(rows??[]).filter((row):row is ResumeRow=>
      !!row&&row.source_key===source&&!!row.vod_id&&row.ep_num>0&&Number.isFinite(row.position))
  }catch{
    if(historyGeneration.isCurrent(token))historyError.value=true
  }
}
watch([currentSourceKey,()=>props.active,()=>props.historyRevision],([key,visible],prior)=>{
  if(key!==prior?.[0])recentTitles.value=[]
  if(visible)void refreshHistory()
  else cancelHistory()
},{immediate:true,flush:'post'})
onScopeDispose(cancelHistory)
const stale = shallowRef<Video[]>([])
const list=useVideoList({
  enabled:()=>props.active, remoteShortDrama:true,
  onDeleted: (vod, source) => {
    stale.value = stale.value.filter(item => String(item.vod_id) !== vod || (item.source_key || list.sourceKey) !== source)
    if (source === currentSourceKey.value) {
      recentTitles.value = recentTitles.value.filter(item => String(item.vod_id) !== vod)
      void refreshHistory()
    }
  },
})
const displayed = computed(() => list.sourceKey === currentSourceKey.value ? (list.videos.length ? list.videos : stale.value) : [])
const pending = computed(() => list.loading || list.refreshing)
const draft=ref(''), keyword=ref(''), recent=ref(false)
const filters=computed(()=>({short_drama:true,type_id:'',year:'',area:'',keyword:keyword.value,recent_days:recent.value?7:0}))
let signature='', pendingPage=1, revision=0
function load(page=1):void {
  if(!props.active || !currentSourceKey.value)return
  const next=JSON.stringify([currentSourceKey.value,filters.value])
  if (next !== signature) {
    const sameSource = list.sourceKey === currentSourceKey.value
    if (!sameSource) stale.value = []
    else if (list.videos.length) stale.value = list.videos
    list.reset(sameSource)
    signature = next
  }
  else if(page===1 && !keyword.value && list.error && !list.videos.length)list.reset()
  pendingPage=page
  const token = ++revision
  void list.load(currentSourceKey.value, filters.value, page, 24).then(() => {
    if (token !== revision || list.interrupted || !props.active || list.sourceKey !== currentSourceKey.value) return
    if (list.videos.length || (!list.error && !list.refreshFailed)) stale.value = []
  })
}
function search():void {
  const value=draft.value.trim()
  if(value===keyword.value)load()
  else keyword.value=value
}
watch([currentSourceKey,()=>props.active],([key,active])=>{
  if(!key){revision++;stale.value=[];list.reset();signature='';return}
  if(active && (list.interrupted || list.needsRefresh() || !list.videos.length || signature!==JSON.stringify([key,filters.value])))load()
},{immediate:true,flush:'post'})
watch([keyword,recent],()=>load())
</script>

<template>
  <div class="drama-theatre cczj-h-full cczj-overflow-y-auto" :class="{'drama-theatre-mobile':mobile}">
    <header class="theatre-toolbar cczj-flex cczj-items-center cczj-justify-between cczj-flex-wrap cczj-gap-8">
      <nav v-if="mobile" class="theatre-mobile-tabs cczj-flex cczj-items-center cczj-gap-6" :aria-label="t('shortDrama.title')">
        <Button variant="text" :aria-pressed="false" @click="emit('random')">{{t('shortDrama.recommendTab')}}</Button>
        <Button variant="text" class="theatre-tab-active" :aria-pressed="true">{{t('shortDrama.theatre')}}</Button>
      </nav>
      <div v-else class="cczj-flex cczj-items-baseline cczj-gap-6"><h1>{{t('shortDrama.title')}}</h1><span v-if="list.videos.length" class="theatre-count">{{t('shortDrama.titleCount',{count:list.total})}}</span></div>
      <div class="theatre-actions cczj-flex cczj-items-center cczj-gap-6">
        <form class="theatre-search cczj-flex cczj-items-center cczj-gap-4" role="search" @submit.prevent="search">
          <Icon name="search" :size="17"/>
          <input v-model="draft" type="search" :placeholder="t('shortDrama.searchPlaceholder')" :aria-label="t('shortDrama.searchPlaceholder')"/>
          <Button variant="text" type="submit">{{t('sidebar.search')}}</Button>
        </form>
        <Button class="theatre-random" variant="primary" :aria-label="t('shortDrama.randomPlay')" :disabled="!currentSourceKey" @click="emit('random')"><Icon name="play" :size="16"/><span>{{t('shortDrama.randomPlay')}}</span></Button>
      </div>
    </header>
    <section v-if="!keyword && (recentTitles.length||historyError)" class="theatre-resume cczj-mt-6" :aria-label="t('home.continueWatching')">
      <div class="cczj-flex cczj-items-center cczj-gap-4">
        <strong>{{t('home.continueWatching')}}</strong>
        <Button v-if="historyError" variant="text" size="sm" @click="refreshHistory">{{t('history.loadFailed')}} · {{t('common.retry')}}</Button>
      </div>
      <div class="resume-strip cczj-flex cczj-gap-5 cczj-overflow-x-auto cczj-py-4">
        <Button v-for="row in recentTitles" :key="row.vod_id" variant="text" class="resume-item cczj-flex-shrink-0" @click="emit('resume',row,row.ep_num)">
          <span class="resume-art cczj-relative cczj-w-full cczj-overflow-hidden cczj-rounded-lg cczj-bg-hover">
            <RemoteImage v-if="row.vod_pic" :src="row.vod_pic" alt="" loading="lazy" poster-thumbnail class="resume-cover cczj-absolute cczj-inset-0 cczj-w-full cczj-h-full"/>
            <span class="resume-time cczj-absolute cczj-inset-0 cczj-flex cczj-items-end cczj-gap-3 cczj-text-white">
              <Icon name="play" :size="16"/>{{formatPlaybackTime(row.position)}}
            </span>
            <progress v-if="row.duration>0" :value="row.position" :max="row.duration" :aria-label="row.vod_name" class="cczj-absolute cczj-bottom-0 cczj-left-0 cczj-w-full"/>
          </span>
          <span class="cczj-w-full cczj-truncate cczj-text-left cczj-font-semibold">{{row.vod_name}}</span>
          <span class="theatre-meta cczj-w-full cczj-truncate cczj-text-left">{{t('shortDrama.currentEpisode',{num:row.ep_num})}}</span>
        </Button>
      </div>
    </section>
    <nav class="theatre-filters cczj-flex cczj-flex-wrap cczj-items-center cczj-gap-8" :aria-label="t('shortDrama.catalogFilter')">
      <span v-if="list.remoteName" class="theatre-count">{{list.remoteName}}</span>
      <Button variant="text" :aria-pressed="!recent" @click="recent=false">{{t('shortDrama.allDramas')}}</Button>
      <Button variant="text" :aria-pressed="recent" @click="recent=true">{{t('shortDrama.recentDramas')}}</Button>
      <Spinner v-if="pending && displayed.length" inline size="sm" role="status" :aria-label="t('common.loading')" />
    </nav>
    <Skeleton class="theatre-skeleton" :loading="pending && !displayed.length" variant="cards" :title="false" :rows="6" :label="t('common.loading')">
    <Empty v-if="!displayed.length" class="theatre-empty" :title="list.error ? t('shortDrama.loadFailed') : t('shortDrama.empty')" :description="list.error || (list.remoteEmpty ? t('shortDrama.providerEmpty',{source:list.remoteName}) : t(!currentSourceKey ? 'shortDrama.noSource' : keyword ? 'shortDrama.noMatches' : 'shortDrama.emptyHint'))">
      <Button v-if="currentSourceKey" @click="load(list.nextCursor?list.page+1:1)">{{t(list.nextCursor?'shortDrama.loadMore':'common.retry')}}</Button>
      <router-link v-if="!list.error && !keyword" to="/sources">{{t('sidebar.sources')}}</router-link>
    </Empty>
    <VirtualVideoGrid v-else class="theatre-grid cczj-grid cczj-gap-8" :items="displayed" :aria-busy="pending" @select="emit('play',$event)">
      <template #meta="{item}"><span class="theatre-meta cczj-truncate">{{[item.type_name,item.vod_year].filter(Boolean).join(' · ')}}</span></template>
    </VirtualVideoGrid>
    </Skeleton>
    <footer v-if="displayed.length" class="theatre-footer cczj-flex cczj-flex-col cczj-items-center cczj-gap-6">
      <Button v-if="list.refreshFailed" :loading="list.refreshing" @click="load()">{{t('common.retry')}}</Button>
      <p v-if="list.error" role="alert">{{list.error}}</p>
      <Button v-if="list.error || list.nextCursor" :loading="list.loading||list.refreshing" @click="load(list.error ? pendingPage : list.page+1)">{{t(list.error?'common.retry':'shortDrama.loadMore')}}</Button>
      <span v-else-if="!pending && list.videos.length" class="theatre-count">{{t('shortDrama.titleCount',{count:list.total})}}</span>
    </footer>
  </div>
</template>

<style scoped>
.resume-strip { scroll-snap-type:x proximity; }
.resume-item { width:136px; scroll-snap-align:start; padding:0; color:var(--text-primary); }
.resume-item :deep(.ui-btn__content) { @apply cczj-w-full cczj-min-w-0 cczj-flex-col cczj-gap-2; }
.resume-art { aspect-ratio:4 / 5; }
.resume-cover { object-fit:cover; }
.resume-time { padding:10px; font-variant-numeric:tabular-nums; background:linear-gradient(transparent 45%,#000c); }
.resume-item progress { height:4px; accent-color:var(--accent); }
.drama-theatre-mobile .resume-item { width:clamp(96px,30%,132px); }
.drama-theatre { --theatre-columns:repeat(auto-fill,minmax(160px,1fr)); --cczj-skeleton-columns:var(--theatre-columns); padding: 24px 30px; scrollbar-width: none; }
.theatre-toolbar h1 { margin: 0; font-size: calc(24rem / 14); font-weight: 600; }
.theatre-count,.theatre-meta { color: var(--text-muted); font-size: calc(12rem / 14); }
.theatre-search { padding-left: 12px; border: 1px solid var(--border-strong); border-radius: 10px; color: var(--text-secondary); background: var(--bg-card); }
.theatre-search:focus-within { border-color: var(--accent); outline: 1px solid var(--accent); outline-offset: 0; }
.theatre-search input:focus-visible { outline: 0; }
.theatre-search input { @apply cczj-flex-1 cczj-min-w-0; width: 220px; border: 0; padding: 10px 0; background: transparent; color: var(--text-primary); font: inherit; font-size: calc(13rem / 14); }
.theatre-search .ui-btn,.theatre-random { min-height: 42px; }
.theatre-search .ui-btn { font-weight: 400; }
.theatre-random { border-radius: 10px; padding: 8px 14px; }
.theatre-filters { margin: 18px 0 24px; border-bottom: 1px solid var(--border); }
.theatre-filters .ui-btn { @apply cczj-relative; padding: 12px 0; min-height: 44px; color: var(--text-secondary); font-weight: 400; border-radius: 0; }
.theatre-filters .ui-btn[aria-pressed=true] { color: var(--text-primary); font-weight: 600; }
.theatre-filters .ui-btn[aria-pressed=true]::after { content: ''; @apply cczj-absolute cczj-left-0 cczj-right-0 cczj-bottom-0; height: 2px; background: currentColor; }
.theatre-grid { grid-template-columns:var(--theatre-columns); }
.theatre-skeleton :deep(.ui-skeleton__cards) { @apply cczj-gap-8; }
.theatre-skeleton :deep(.ui-skeleton__card) { @apply cczj-gap-0 cczj-overflow-hidden; border-radius:12px; background:var(--bg-card); }
.theatre-skeleton :deep(.ui-skeleton__caption) { padding:12px; min-height:46px; }
.theatre-grid :deep(.video-card) { border-radius: 12px; }
.theatre-grid :deep(.video-card:hover) { transform: translateY(-3px); box-shadow: none; }
.theatre-grid :deep(.poster-badge) { font-weight: 400; }
.theatre-grid :deep(.info) { padding: 12px; }
.theatre-grid :deep(.title) { font-weight: 500; font-size: calc(14rem / 14); }
.theatre-empty { min-height: 280px; }
.theatre-footer { padding: 32px 0 12px; }
.theatre-footer p { margin: 0; font-size: calc(13rem / 14); color: var(--text-secondary); }
.drama-theatre-mobile { padding: 8px 16px 20px; }
.drama-theatre-mobile .theatre-toolbar { gap: 12px; }
.drama-theatre-mobile .theatre-toolbar,.drama-theatre-mobile .theatre-actions { @apply cczj-w-full; }
.drama-theatre-mobile .theatre-actions { gap: 8px; }
.drama-theatre-mobile .theatre-search { @apply cczj-flex-1 cczj-min-w-0; }
.drama-theatre-mobile .theatre-search input { width: 80px; }
.drama-theatre-mobile .theatre-random { min-width: 44px; padding: 8px 12px; }
.drama-theatre-mobile .theatre-random span { @apply cczj-hidden; }
.theatre-mobile-tabs .ui-btn { @apply cczj-relative; min-height: 44px; padding: 4px 0; font-size: calc(17rem / 14); font-weight: 400; }
.theatre-mobile-tabs .theatre-tab-active { color: var(--text-primary); font-weight: 600; }
.theatre-mobile-tabs .theatre-tab-active::after { content: ''; @apply cczj-absolute cczj-bottom-0; width: 18px; height: 2px; left: calc(50% - 9px); background: currentColor; }
.drama-theatre-mobile .theatre-filters { margin: 8px 0 16px; }
.drama-theatre-mobile { --theatre-columns:repeat(2,minmax(0,1fr)); }
.drama-theatre-mobile .theatre-grid,.drama-theatre-mobile .theatre-skeleton :deep(.ui-skeleton__cards) { @apply cczj-gap-6; }
</style>
