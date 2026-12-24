<script setup lang="ts">
defineOptions({ name: 'Recent' })
import { computed, onActivated, onDeactivated, onMounted, onScopeDispose, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { storeToRefs } from 'pinia'
import { useSourceStore } from '../stores/source'
import { useVideoStore } from '../stores/video'
import { useLayoutStore } from '../stores/layout'
import { createSceneSettledTask } from '../motion/sceneTasks'
import { useVideoList } from '../composables/useVideoList'
import VideoCard from '../components/VideoCard.vue'
import Icon from '../components/Icon.vue'
import { Tag, Spinner as LoadingSpinner, Empty as EmptyState } from '../components/ui'
import { getDetailPath } from '../utils'

const { t } = useI18n()
const router = useRouter()
const sourceStore = useSourceStore()
const videoStore = useVideoStore()
const layout = useLayoutStore()
const { gridStyle } = storeToRefs(layout)
const list = useVideoList()
const period = ref(7)
const typeId = ref('')
const periods = computed(() => [
  { value: 1, label: t('recent.today') },
  { value: 7, label: t('recent.week') },
  { value: 30, label: t('recent.month') },
])
const typeOptions = computed(() => [{ type_id: '', name: t('home.allTypes') }, ...videoStore.types])

async function load(): Promise<void> {
  if (!sourceStore.currentSourceKey) return
  await list.load(sourceStore.currentSourceKey, { type_id: typeId.value, year: '', area: '', keyword: '', sort: '', recent_days: period.value }, 1, 50)
}
function goDetail(video: any): void {
  if (sourceStore.currentSourceKey) router.push(getDetailPath(sourceStore.currentSourceKey, video))
}

// 首次挂载等待来源就绪，KeepAlive 回访时刷新。隐藏期间换源只清理旧筛选和列表。
let ready = false
let active = true
const returnRefresh = createSceneSettledTask(() => active && ready)
function refresh(): void {
  const key = sourceStore.currentSourceKey
  if (!key || !ready || !active) return
  void videoStore.loadTypes(key)
  void load()
}
watch(() => sourceStore.currentSourceKey, () => {
  typeId.value = ''
  list.reset()
  refresh()
})
onMounted(async () => {
  await layout.load()
  await sourceStore.loadSources()
  ready = true
  refresh()
})
onActivated(() => {
  if (active) return
  active = true
  void returnRefresh.schedule(refresh)
})
onDeactivated(() => { active = false; returnRefresh.cancel() })
onScopeDispose(() => { active = false })
</script>

<template>
  <div class="recent-page cczj-max-w-full cczj-text-primary">
    <div class="recent-head cczj-flex cczj-items-center cczj-justify-between cczj-gap-4 cczj-mb-6 cczj-flex-wrap">
      <div><h2 class="cczj-font-bold cczj-text-xl"><Icon name="clock" :size="18" /> {{ t('recent.title') }}</h2></div>
    </div>
    <div class="recent-tabs cczj-flex cczj-gap-2 cczj-mb-6">
      <button v-for="item in periods" :key="item.value" class="period-tab" :class="{ active: period === item.value }" @click="if (period !== item.value) list.reset(); period = item.value; load()">{{ item.label }}</button>
    </div>
    <div class="type-filter cczj-flex cczj-items-center cczj-flex-wrap cczj-gap-2 cczj-mb-6">
      <span class="cczj-text-sm cczj-text-muted">{{ t('home.type') }}</span>
      <Tag v-for="item in typeOptions" :key="item.type_id || 'all'" :active="typeId === item.type_id" @click="if (typeId !== item.type_id) list.reset(); typeId = item.type_id; load()">{{ item.name }}</Tag>
    </div>
    <LoadingSpinner v-if="list.loading && list.videos.length === 0" size="sm" :label="t('common.loading')" />
    <EmptyState v-else-if="list.videos.length === 0" :title="t('recent.empty')" />
    <div v-else class="recent-grid" :style="gridStyle"><VideoCard v-for="video in list.videos" :key="`${video.global_id}-${video.vod_id}`" :video="video" @click="goDetail(video)" /></div>
  </div>
</template>

<style scoped>
.recent-head h2 { @apply cczj-flex cczj-items-center cczj-gap-4; }
.recent-tabs { border-bottom: 1px solid var(--accent-alpha-20); }
.period-tab { @apply cczj-px-8-py-4; border: 0; border-bottom: 2px solid transparent; background: transparent; @apply cczj-text-muted cczj-cursor-pointer; font: inherit; }
.period-tab:hover, .period-tab.active { @apply cczj-text-accent; border-bottom-color: var(--accent); }
.recent-grid { @apply cczj-min-w-0; }
</style>
