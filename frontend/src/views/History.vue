<script setup lang="ts">
import { isAndroidRuntime } from '../api/runtime'
import CczjMobileEditActions from '../mobile/CczjMobileEditActions.vue'
defineOptions({ name: 'History' })
import { ref, watch, onScopeDispose, computed } from 'vue'
import { createRequestScope } from '../api/requestScope'
import { createSceneSettledTask } from '../motion/sceneTasks'
import { useViewActivity } from '../composables/useViewActivity'
import { useGeneration } from '../composables/useGeneration'
import { tr } from '../locales'
import { useRouter } from 'vue-router'
import { GetRecentHistory, DeleteHistoryByVideo, ClearAllHistory, normalizeApiError } from '../api/app'
import { useSourceStore } from '../stores/source'
import { usePosterCacheStore } from '../stores/posterCache'
import { useErrorStore } from '../stores/error'
import Icon from '../components/Icon.vue'
import RemoteImage from '../components/RemoteImage.vue'
import { Button, Badge, Spinner as LoadingSpinner, Empty as EmptyState } from '../components/ui'
import { formatTime, getDetailPath } from '../utils'
import { epProgressKey, getEpProgress, getEpProgressPct } from '../utils/episodeProgress'
import type { HistoryItem } from '../types'
import { isMobileRuntime } from '../api/runtime'
import { useHoldToEdit } from '../mobile/useHoldToEdit'
import { useConfirmStore } from '../stores/confirm'

const router = useRouter()
const sourceStore = useSourceStore()
const sourceNames = computed(() => new Map(sourceStore.sources.map(source => [source.source_key, source.name])))
const posterCache = usePosterCacheStore()
const errorStore = useErrorStore()
const mobile = isMobileRuntime()

const history = ref<HistoryItem[]>([])
const loading = ref(false)
const loadingMore = ref(false)
const loadingPoster = ref<Set<string>>(new Set())
const manageMode = ref(false)
const selectedKeys = ref<Set<string>>(new Set<string>())
const searchKeyword = ref('')
const batchRemoving = ref(false)

// GetRecentHistory 只吃一个 limit（取最近 N 条），所以「加载更多」是把窗口
// 往后扩一格再整表重取，而不是 offset 翻页 —— 历史按时间倒序，扩窗口等价于翻页。
const HISTORY_PAGE = 100
const historyLimit = ref(HISTORY_PAGE)
const hasMoreHistory = ref(false)
const loadFailed = ref(false)
const historyRequests = createRequestScope()
const historyGeneration = useGeneration()
let posterReads: AbortController | undefined

function cancelHistoryRead(): void {
  posterReads?.abort()
  historyGeneration.invalidate()
  historyRequests.cancel()
  loadingPoster.value.clear()
  loading.value = loadingMore.value = false
}

async function reloadHistory(more = false): Promise<void> {
  if (!historyActive.value) return
  cancelHistoryRead()
  const generation = historyGeneration.begin()
  const limit = historyLimit.value + (more ? HISTORY_PAGE : 0)
  loading.value = true
  loadingMore.value = more
  loadFailed.value = false
  try {
    // 多取一条判断是否还有下一页，只有成功后才提交窗口大小。
    const result = await historyRequests.run(() => GetRecentHistory(limit + 1))
    if (!historyGeneration.isCurrent(generation)) return
    const rows = Array.isArray(result) ? result.filter(row => row !== null) : []
    history.value = rows.length > limit ? rows.slice(0, limit) : rows
    historyLimit.value = limit
    hasMoreHistory.value = rows.length > limit
    void hydrateMissingPosters(generation)
  } catch (e) {
    if (!historyGeneration.isCurrent(generation)) return
    loadFailed.value = true
    errorStore.error(tr('history.loadFailed'), normalizeApiError(e).message, '', 'History')
  } finally {
    if (historyGeneration.isCurrent(generation)) loading.value = loadingMore.value = false
  }
}

function loadMoreHistory(): void {
  if (!loading.value && hasMoreHistory.value && !batchRemoving.value) void reloadHistory(true)
}

const historyActive = useViewActivity(undefined, 'committed')
const returnRefresh = createSceneSettledTask(() => historyActive.value && !manageMode.value && !batchRemoving.value)
watch(historyActive, active => {
  if (!active) {
    returnRefresh.cancel()
    cancelHistoryRead()
    return
  }
  if (manageMode.value || batchRemoving.value) return
  void sourceStore.loadSources().catch(error => errorStore.fromError(tr('errors.loadSourcesFailed'), error, 'History.sources'))
  if (mobile && history.value.length) void returnRefresh.schedule(() => reloadHistory())
  else void reloadHistory()
}, { immediate: true })
onScopeDispose(cancelHistoryRead)

const confirmStore = useConfirmStore()
const { vHoldToEdit } = useHoldToEdit(mobile, manageMode, () => { selectedKeys.value = new Set() })
async function removeMobileHistory(item: HistoryItem): Promise<void> {
  if (batchRemoving.value || !await confirmStore.confirm({ message: tr('mobile.confirmItemRemoval', { name: resolveName(item) }), level: 'danger' })) return
  selectedKeys.value = new Set([keyOf(item)])
  await deleteSelected(true)
}

/**
 * 对没有名称或封面的历史项，异步从详情接口补齐信息。
 */
async function hydrateMissingPosters(generation: number): Promise<void> {
  const limit = 8
  const toLoad: HistoryItem[] = []
  for (const h of dedupedHistory.value) {
    if (h.vod_name && h.vod_pic) continue
    const cached = posterCache.get(h.source_key, h.vod_id)
    const hasName = h.vod_name || cached?.vod_name
    const hasPic = h.vod_pic || cached?.vod_pic
    if (!hasName || !hasPic) toLoad.push(h)
    if (toLoad.length >= limit) break
  }
  const owner = posterReads = new AbortController()
  for (const h of toLoad) {
    if (!historyGeneration.isCurrent(generation)) return
    const key = `${h.source_key}:${h.vod_id}`
    if (loadingPoster.value.has(key)) continue
    loadingPoster.value.add(key)
    try {
      await posterCache.ensureLoaded(h.source_key, h.vod_id, h, owner.signal)
    } finally {
      if (historyGeneration.isCurrent(generation)) loadingPoster.value.delete(key)
    }
  }
}

// GetRecentHistory 已按更新时间和行号倒序排列，首次出现的记录即最近观看的一集。
const dedupedHistory = computed(() => {
  const seen = new Map<string, HistoryItem>()
  for (const h of history.value) {
    const k = keyOf(h)
    if (!seen.has(k)) seen.set(k, h)
  }
  return Array.from(seen.values())
})

// 按关键字（名称/来源）过滤
const filteredHistory = computed(() => {
  const kw = searchKeyword.value.trim().toLowerCase()
  if (!kw) return dedupedHistory.value
  return dedupedHistory.value.filter((h) => {
    const name = (h.vod_name || posterCache.get(h.source_key, h.vod_id)?.vod_name || '').toLowerCase()
    const src = (h.source_key || '').toLowerCase()
    return name.includes(kw) || src.includes(kw) || sourceNames.value.get(h.source_key)?.toLowerCase().includes(kw)
  })
})

const groupedByDate = computed(() => {
  const groups: Record<string, HistoryItem[]> = {}
  for (const h of filteredHistory.value) {
    const dateKey = formatDateKey(h.updated_at)
    if (!groups[dateKey]) groups[dateKey] = []
    groups[dateKey].push(h)
  }
  return Object.keys(groups)
    .sort((a, b) => (a < b ? 1 : -1))
    .map(key => ({
      key,
      label: formatGroupLabel(key),
      items: groups[key],
    }))
})

const allKeys = computed(() => filteredHistory.value.map(keyOf))
const allSelected = computed(() => allKeys.value.length > 0 && allKeys.value.every(k => selectedKeys.value.has(k)))

function keyOf(h: HistoryItem): string {
  if (h.global_id && h.global_id > 0) return `g-${h.global_id}`
  return `${h.source_key}-${h.vod_id}`
}

function getWatchPct(h: HistoryItem): number {
  const entry = getEpProgress(epProgressKey(h.global_id, h.vod_name, h.ep_num))
  if (entry) return getEpProgressPct(entry)
  // 库里的 position 是秒且没有时长列，算不出百分比；只能按「看过但时长未知」的同一套约定走。
  return getEpProgressPct({ position: h.position || 0, updatedAt: 0 })
}

function enterManageMode(): void {
  selectedKeys.value = new Set()
  manageMode.value = true
}

function toggleSelect(h: HistoryItem): void {
  const k = keyOf(h)
  if (selectedKeys.value.has(k)) {
    selectedKeys.value.delete(k)
  } else {
    selectedKeys.value.add(k)
  }
  selectedKeys.value = new Set(selectedKeys.value)
}

function isSelected(h: HistoryItem): boolean {
  return selectedKeys.value.has(keyOf(h))
}

function toggleSelectAll(): void {
  if (allSelected.value) {
    selectedKeys.value = new Set()
  } else {
    selectedKeys.value = new Set(allKeys.value)
  }
}

async function deleteSelected(confirmed = false): Promise<void> {
  if (selectedKeys.value.size === 0 || batchRemoving.value) return
  if (mobile && !confirmed && !await confirmStore.confirm({ message: tr('mobile.confirmSelectedRemoval', { count: selectedKeys.value.size }), level: 'danger' })) return
  batchRemoving.value = true
  cancelHistoryRead()
  const failed: string[] = []
  const removed = new Set<string>()
  try {
    const toDelete = filteredHistory.value.filter(h => selectedKeys.value.has(keyOf(h)))
    for (const h of toDelete) {
      try {
        await DeleteHistoryByVideo({ source_key: h.source_key, vod_id: String(h.vod_id), global_id: h.global_id || 0 })
        removed.add(JSON.stringify([h.source_key, h.vod_id]))
      } catch (e) {
        console.error('删除失败:', e)
        failed.push(resolveName(h))
      }
    }
    // 删除按来源和站内 ID 提交。重读失败时仍应展示已提交的结果。
    if (removed.size) history.value = history.value.filter(h => !removed.has(JSON.stringify([h.source_key, h.vod_id])))
    if (failed.length > 0) {
      errorStore.error(
        tr('history.deleteFailed'),
        tr('history.deleteFailedDetail', { count: failed.length, names: failed.slice(0, 3).join('、') }),
        '',
        'History',
      )
    }
    selectedKeys.value = new Set()
    manageMode.value = false
    await reloadHistory()
  } finally {
    batchRemoving.value = false
  }
}

async function clearAll(): Promise<void> {
  if (batchRemoving.value) return
  if (!await confirmStore.confirm({ message: tr('history.confirmClear'), level: 'danger' })) return
  batchRemoving.value = true
  try {
    cancelHistoryRead()
    await ClearAllHistory()
    history.value = []
    historyLimit.value = HISTORY_PAGE
    hasMoreHistory.value = loadFailed.value = false
    selectedKeys.value = new Set()
    manageMode.value = false
  } catch (e) {
    const err = normalizeApiError(e)
    console.error('清空失败:', e)
    errorStore.error(tr('history.clearFailed'), err.message, '', 'History')
  } finally {
    batchRemoving.value = false
  }
}

function exitManage(): void {
  manageMode.value = false
  selectedKeys.value = new Set()
}

function formatDateKey(ts?: string | number): string {
  if (!ts) return 'unknown'
  const d = new Date(typeof ts === 'number' ? ts * 1000 : ts)
  if (isNaN(d.getTime())) return 'unknown'
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function formatGroupLabel(key: string): string {
  if (key === 'unknown') return tr('history.earlier')
  const today = new Date()
  const todayKey = formatDateKey(today.getTime() / 1000)
  if (key === todayKey) return tr('history.today')
  const yesterday = new Date(today.getTime() - 86400000)
  const yesterdayKey = formatDateKey(yesterday.getTime() / 1000)
  if (key === yesterdayKey) return tr('history.yesterday')
  const parts = key.split('-')
  if (parts.length === 3) {
    return tr('history.monthDay', { month: parseInt(parts[1]), day: parseInt(parts[2]) })
  }
  return key
}

function formatRelativeTime(ts?: string | number): string {
  if (!ts) return ''
  let timestamp: number
  if (typeof ts === 'number') {
    timestamp = ts * 1000
  } else {
    timestamp = new Date(ts).getTime()
  }
  if (isNaN(timestamp)) return ''
  const diff = Date.now() - timestamp
  const minutes = Math.floor(diff / 60000)
  if (minutes < 1) return tr('common.justNow')
  if (minutes < 60) return tr('common.minutesAgo', { n: minutes })
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return tr('common.hoursAgo', { n: hours })
  const days = Math.floor(hours / 24)
  if (days < 7) return tr('common.daysAgo', { n: days })
  return formatTime(String(ts))
}

function resolveName(h: HistoryItem): string {
  if (h.vod_name) return h.vod_name
  const cached = posterCache.get(h.source_key, h.vod_id)
  return cached?.vod_name || tr('history.unnamedVideo')
}

function resolvePic(h: HistoryItem): string {
  return h.vod_pic || posterCache.getPic(h.source_key, h.vod_id)
}

function isPicLoading(h: HistoryItem): boolean {
  return loadingPoster.value.has(`${h.source_key}:${h.vod_id}`)
}

function goDetail(h: HistoryItem): void {
  if (manageMode.value) {
    toggleSelect(h)
    return
  }
  posterCache.recordClick(h.source_key, h.vod_id)
  router.push(getDetailPath(h.source_key, { global_id: h.global_id, vod_id: h.vod_id }))
}
</script>

<template>
  <div class="history-page cczj-max-w-full cczj-text-primary" :class="{ 'cczj-mobile-history-managing': mobile && manageMode }">
    <div class="page-header cczj-flex cczj-items-start cczj-justify-between cczj-gap-8 cczj-mb-12 cczj-pb-8 cczj-border-bottom">
      <div class="page-header-left cczj-min-w-0 cczj-flex-1">
        <h2 class="cczj-inline-flex cczj-items-center cczj-gap-5 cczj-text-primary cczj-font-bold cczj-mb-2"><Icon name="clock" :size="20" /> {{ tr('history.title') }}</h2>
        <p class="desc cczj-text-muted cczj-mt-1" v-if="dedupedHistory.length > 0 && (mobile || !manageMode)">
          {{ tr('history.viewedCount', { count: dedupedHistory.length }) }}{{ searchKeyword ? tr('history.searchResultCount', { count: filteredHistory.length }) : '' }}
        </p>
        <p class="desc cczj-text-muted cczj-mt-1" v-else-if="!mobile && manageMode">{{ tr('history.selectedCount', { count: selectedKeys.size }) }}</p>
        <p class="desc cczj-text-muted cczj-mt-1" v-else>{{ tr('history.emptyHint') }}</p>
        <p v-if="mobile && dedupedHistory.length > 0 && !manageMode" class="cczj-mobile-history-hint">{{ tr('history.longPressManage') }}</p>
      </div>
      <div class="page-header-actions cczj-flex cczj-items-center cczj-gap-2 cczj-flex-shrink-0" :class="{ 'cczj-mobile-history-actions': mobile && manageMode }">
        <template v-if="mobile || !manageMode">
          <div class="search-box cczj-inline-flex cczj-items-center cczj-gap-4 cczj-px-3 cczj-py-2 cczj-rounded cczj-border cczj-bg-card">
            <Icon name="search" :size="14" class="cczj-text-muted" />
            <input v-model="searchKeyword" type="text" :placeholder="tr('history.searchPlaceholder')" class="cczj-bg-transparent cczj-outline-none cczj-flex-1 cczj-text-primary" />
          </div>
          <Button v-if="!mobile && dedupedHistory.length > 0" variant="ghost" size="sm" @click="enterManageMode">
            <Icon name="settings" :size="14" />
            <span>{{ tr('common.manage') }}</span>
          </Button>
        </template>
        <template v-else-if="!mobile">
          <Button variant="secondary" size="sm" @click="toggleSelectAll">
            <Icon name="check" :size="14" />
            <span>{{ allSelected ? tr('common.cancelSelectAll') : tr('common.selectAll') }}</span>
          </Button>
          <Button variant="danger" size="sm" @click="deleteSelected()" :disabled="selectedKeys.size === 0 || batchRemoving">
            <Icon name="trash" :size="14" />
            <span>{{ tr('common.deleteSelected') }}</span>
          </Button>
          <Button variant="ghost" size="sm" @click="clearAll" :disabled="batchRemoving">
            <Icon name="x" :size="14" />
            <span>{{ tr('history.clearAll') }}</span>
          </Button>
          <Button variant="primary" size="sm" @click="exitManage">
            <Icon name="check-circle" :size="14" />
            <span>{{ tr('common.done') }}</span>
          </Button>
        </template>
      </div>
    </div>

    <!-- 加载状态 -->
    <div v-if="loading && history.length === 0" class="loading-wrap cczj-flex cczj-justify-center cczj-items-center cczj-py-12">
      <LoadingSpinner :label="tr('history.loading')" />
    </div>

    <EmptyState v-else-if="loadFailed && !history.length" :title="tr('history.loadFailed')">
      <Button variant="primary" @click="reloadHistory()">{{ tr('common.retry') }}</Button>
    </EmptyState>

    <!-- 空状态 -->
    <div v-else-if="dedupedHistory.length === 0">
      <EmptyState
        icon="📺"
        :title="tr('history.emptyTitle')"
        :description="tr('history.emptyStateDesc')"
      >
        <Button variant="primary" @click="router.push('/')">{{ tr('history.goHome') }}</Button>
      </EmptyState>
    </div>

    <!-- 历史列表（按日期分组） -->
    <div v-else  :data-cczj-editing="mobile && manageMode || undefined" class="history-list cczj-flex cczj-flex-col cczj-gap-12">
      <div v-for="group in groupedByDate" :key="group.key" class="history-group cczj-flex cczj-flex-col cczj-gap-5">
        <div class="group-header cczj-flex cczj-items-center cczj-justify-between cczj-gap-6 cczj-mb-3 cczj-px-2">
          <span class="group-label cczj-text-lg cczj-font-semibold cczj-text-primary">{{ group.label }}</span>
          <span class="group-count cczj-text-sm cczj-text-muted">{{ tr('history.recordCount', { count: group.items.length }) }}</span>
        </div>

        <div class="history-cards cczj-grid cczj-gap-7">
          <div
            v-for="h in group.items"
            :key="keyOf(h)"
            class="history-card cczj-relative cczj-flex cczj-gap-7 cczj-p-6 cczj-rounded cczj-border cczj-bg-card cczj-transition cczj-cursor-pointer"
            :class="{ 'is-selected': manageMode && isSelected(h), 'cczj-mobile-history-card': mobile }"
            :role="mobile ? 'button' : undefined" :tabindex="mobile ? 0 : undefined"
            :aria-pressed="mobile && manageMode ? isSelected(h) : undefined"
            v-hold-to-edit @click="(!mobile || !manageMode) && goDetail(h)" @keydown.enter.self.prevent="goDetail(h)" @keydown.space.self.prevent="goDetail(h)"
          >
            <button v-if="mobile && manageMode" type="button" class="cczj-mobile-item-remove" data-cczj-remove :disabled="batchRemoving" :aria-label="`${tr('common.delete')}: ${resolveName(h)}`" @click.stop="removeMobileHistory(h)"><Icon name="close" :size="16" /></button>
            <label v-if="!mobile && manageMode" class="card-checkbox cczj-absolute cczj-top-2 cczj-left-2 cczj-z-10" @click.stop>
              <input
                type="checkbox"
                :checked="isSelected(h)"
                :disabled="batchRemoving"
                @change="toggleSelect(h)"
              />
              <span class="check-mark" />
            </label>
            <div class="poster cczj-relative cczj-overflow-hidden cczj-flex-shrink-0 cczj-bg-secondary cczj-border">
              <RemoteImage :poster-thumbnail="isAndroidRuntime()"
                v-if="resolvePic(h)"
                :src="resolvePic(h)"
                :alt="resolveName(h)"
                loading="lazy"
                class="cczj-w-full cczj-h-full cczj-object-cover"
              />
              <div v-else-if="isPicLoading(h)" class="poster-loading cczj-absolute cczj-inset-0 cczj-flex cczj-items-center cczj-justify-center cczj-bg-secondary cczj-w-full cczj-h-full">
                <LoadingSpinner size="sm" />
              </div>
              <div v-else class="poster-placeholder cczj-absolute cczj-inset-0 cczj-flex cczj-items-center cczj-justify-center cczj-bg-secondary cczj-text-muted cczj-w-full cczj-h-full">
                <Icon name="film" :size="24" />
              </div>
              <div class="play-overlay cczj-absolute cczj-inset-0 cczj-flex cczj-items-center cczj-justify-center cczj-opacity-0 cczj-text-white">
                <Icon name="play" :size="16" class="cczj-text-white" />
              </div>
            </div>

            <div class="info cczj-flex-1 cczj-flex cczj-flex-col cczj-gap-4 cczj-min-w-0">
              <span class="title cczj-text-base cczj-font-semibold cczj-line-clamp-2 cczj-text-primary">{{ resolveName(h) }}</span>
              <div class="meta-row cczj-flex cczj-flex-wrap cczj-gap-3">
                <Badge variant="primary">{{ tr('history.epProgress', { num: h.ep_num }) }}</Badge>
                <Badge v-if="getWatchPct(h) > 0" variant="success">{{ getWatchPct(h) }}%</Badge>
                <Badge :title="sourceNames.get(h.source_key) || h.source_key">{{ sourceNames.get(h.source_key) || h.source_key }}</Badge>
              </div>
              <div class="time-row cczj-inline-flex cczj-items-center cczj-gap-2 cczj-text-xs cczj-text-muted cczj-mt-auto cczj-pt-2">
                <Icon name="clock" :size="11" />
                <span>{{ formatRelativeTime(h.updated_at) }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div v-if="hasMoreHistory && !manageMode" class="load-more cczj-flex cczj-justify-center cczj-pt-2">
        <Button variant="secondary" size="sm" :disabled="loading || batchRemoving" @click="loadMoreHistory">
          <Icon name="chevron-down" :size="14" />
          <span>{{ loadingMore ? tr('history.loadingMore') : tr('history.loadMore') }}</span>
        </Button>
      </div>
    </div>
  </div>
<CczjMobileEditActions v-if="mobile" :open="manageMode" @done="exitManage" @cancel="exitManage" />
</template>

<style scoped>
.history-page {
  animation: cczj-fade-in-up 0.4s ease;
}

/* 搜索框 */
.search-box {
  padding: 8px 14px;
  border-radius: 20px;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.search-box:focus-within {
  @apply cczj-border-primary;
  background: var(--bg-hover);
}
.search-box input {
  border: none;
  @apply cczj-text-13;
  font-family: inherit;
  width: 180px;
}
.search-box input::placeholder {
  @apply cczj-text-muted cczj-opacity-80;
}

/* 历史分组 */
.group-header .group-label {
  @apply cczj-text-base;
}
.group-header .group-count {
  @apply cczj-text-sm;
}

/* 卡片网格 */
.history-cards {
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  @apply cczj-min-w-0;
}

.history-card {
  @apply cczj-min-w-0;
}

/* 单张卡片 */
.history-card:hover {
  @apply cczj-border-primary;
  transform: translateY(-2px);
  box-shadow: 0 4px 16px var(--accent-alpha-10);
}
.history-card.is-selected {
  @apply cczj-border-primary;
  background: var(--accent-alpha-5);
  box-shadow: 0 2px 12px var(--accent-alpha-10);
}
.history-card:hover .play-overlay { @apply cczj-opacity-100; }

.card-checkbox {
  top: 10px;
  right: 10px;
  z-index: 2;
  @apply cczj-w-24 cczj-h-24 cczj-flex cczj-items-center cczj-justify-center cczj-cursor-pointer;
}
.card-checkbox input {
  @apply cczj-absolute cczj-opacity-0;
  width: 0;
  height: 0;
  @apply cczj-pointer-events-none;
}
.check-mark {
  width: 22px;
  height: 22px;
  @apply cczj-rounded;
  background: rgba(255, 255, 255, 0.9);
  border: 2px solid var(--accent);
  @apply cczj-transition-fast;
}
.check-mark::after {
  content: '';
  @apply cczj-hidden;
  width: 6px;
  height: 11px;
  border: solid var(--accent);
  border-width: 0 2.5px 2.5px 0;
  transform: rotate(45deg) translate(-1px, -1px);
}
.card-checkbox input:checked + .check-mark {
  background: var(--accent);
}
.card-checkbox input:checked + .check-mark::after {
  @apply cczj-block;
  border-color: #ffffff;
}
.card-checkbox input:disabled + .check-mark {
  @apply cczj-opacity-50 cczj-cursor-not-allowed;
}

/* 封面 */
.poster {
  width: 90px;
  height: 130px;
  @apply cczj-rounded-md;
  transition: border-color 0.2s ease;
}
.history-card:hover .poster { @apply cczj-border-primary; }

.play-overlay {
  background: linear-gradient(to top, rgba(0,0,0,0.55) 0%, transparent 55%);
  transition: opacity 0.2s ease;
}

/* 信息区 */
.info .title {
  line-height: 1.4;
  transition: color 0.15s ease;
}
.history-card:hover .info .title { @apply cczj-text-accent-readable; }
</style>
