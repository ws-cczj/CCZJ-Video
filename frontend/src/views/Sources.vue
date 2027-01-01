<script setup lang="ts">
defineOptions({ name: 'Sources' })
import { createSceneSettledTask } from '../motion/sceneTasks'
import { isMobileRuntime } from '../api/runtime'
import { onBackendEvent } from '../api/events'
import { useViewActivity } from '../composables/useViewActivity'
import { onMounted, onBeforeUnmount, ref, computed, watch, nextTick } from 'vue'
import { useRoute } from 'vue-router'
import { useSourceStore } from '../stores/source'
import { useCollectStore } from '../stores/collect'
import { useErrorStore } from '../stores/error'
import { usePluginStore } from '../stores/plugins'
import type { SourceScheduleItem } from '../stores/collect'
import { DeleteSource, ExportSource, GetSourceParamsDoc, ProbeSource, ProbeSources, SourceProbeTimeline, normalizeApiError } from '../api/app'
import { createRequestScope } from '../api/requestScope'
import Icon from '../components/Icon.vue'
import { Button, MotionTransition, Spinner as LoadingSpinner, Empty as EmptyState, Select as SelectDropdown } from '../components/ui'
import { useConfirmStore } from '../stores/confirm'
import { tr } from '../locales'
import {sourceCapabilities} from './sources/videoRules'
import SourceCard from './sources/SourceCard.vue'
import SourceFormModal from './sources/SourceFormModal.vue'
import SourceImportModal from './sources/SourceImportModal.vue'
import SourceExportToast from './sources/SourceExportToast.vue'
import SourceGlobalSchedule from './sources/SourceGlobalSchedule.vue'
import { useSourceDisplay, type EditSource, type ExportResult, type ParamsDoc, type ScheduleForm } from './sources/useSourceDisplay'

/**
 * 采集源页面。
 *
 * 页面这一层只留"决定权"：过滤、每张卡的展开态、探测的触发与定时器、
 * 以及弹窗开合。卡片本身（sources/SourceCard.vue）和它的面板只读共享派生
 * （sources/useSourceDisplay.ts），要做事就往上抛事件——
 * 特别是探测：请求只从这一页发，Go 侧每源 5 分钟的闸门才不会被打穿，
 * 所以子组件不会在挂载时自己探一次。
 */
const errorStore = useErrorStore()
const sourceStore = useSourceStore()
const collectStore = useCollectStore()
const confirmStore = useConfirmStore()
const pluginStore = usePluginStore()
const { sk, isRunning, isPaused, hasError, sourceName } = useSourceDisplay()

// === 搜索与过滤 ===
const search = ref('')
const statusFilter = ref<string>('all')

const filteredSources = computed(() => {
  let list = sourceStore.sources
  if (search.value) {
    const q = search.value.toLowerCase()
    list = list.filter(s => {
      return (s.name || '').toLowerCase().includes(q) ||
             (s.source_key || '').toLowerCase().includes(q) ||
             (s.api_url || '').toLowerCase().includes(q)
    })
  }
  if (statusFilter.value !== 'all') {
    list = list.filter(s => {
      const key = sk(s)
      if (statusFilter.value === 'running') return isRunning(key) || isPaused(key)
      if (statusFilter.value === 'idle') return !isRunning(key) && !isPaused(key) && !hasError(key)
      if (statusFilter.value === 'error') return hasError(key)
      return true
    })
  }
  return list
})

// === 采集模式选择（每个源独立）===
const selectedModes = ref<Map<string, string>>(new Map())
const selectedHours = ref<Map<string, number>>(new Map())
function getMode(key: string): string {
  const mode=selectedModes.value.get(key) || 'full'
  return mode==='incremental' && !supportsTime(key)?'full':mode
}
function getHours(key: string): number {
  return selectedHours.value.get(key) || 0
}

// === 展开状态 ===
// 按 source_key 记，不按序号：一次只展开一张卡，卡片重排也不会串位。
const expandedKey = ref<string | null>(null)
const route = useRoute()
watch([() => route.query.source, () => sourceStore.sources], async ([key]) => {
  if (typeof key !== 'string' || !sourceStore.sources.some(source => sk(source) === key)) return
  search.value = ''
  statusFilter.value = 'all'
  expandedKey.value = key
  await nextTick()
  if (route.query.source !== key) return
  Array.from(document.querySelectorAll<HTMLElement>('[data-collection-source]'))
    .find(element => element.dataset.collectionSource === key)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
}, { immediate: true })
const paramsDoc = ref<ParamsDoc | null>(null)
const paramsDocLoading = ref(false)

function toggleExpand(key: string): void {
  if (expandedKey.value === key) {
    expandedKey.value = null
    paramsDoc.value = null
    return
  }
  expandedKey.value = key
  void collectStore.syncFromBackend(key)
}

// === 定时配置面板 ===
const scheduleVisible = ref<Set<string>>(new Set())
const scheduleForms = ref<Map<string, ScheduleForm>>(new Map())

function supportsTime(key:string){
  return sourceCapabilities(sourceStore.sources.find(source=>sk(source)===key)?.strategy_config).incremental
}
function openSchedule(key: string): void {
  const set = scheduleVisible.value
  if (set.has(key)) {
    set.delete(key)
    scheduleVisible.value = new Set(set)
    return
  }
  set.add(key)
  scheduleVisible.value = new Set(set)
  const item = collectStore.schedulerStatus?.source_schedules?.find((s: SourceScheduleItem) => s.source_key === key)
  if (item) {
    scheduleForms.value.set(key, { enabled: item.enabled, mode: supportsTime(key)?item.mode || 'incremental':'full', interval_min: item.interval_min || 30 })
  } else {
    scheduleForms.value.set(key, { enabled: false, mode: supportsTime(key)?'incremental':'full', interval_min: 30 })
  }
}

async function saveSchedule(key: string): Promise<void> {
  const f = scheduleForms.value.get(key)
  if (!f || f.saving) return
  f.saving = true
  try {
    if (!await collectStore.saveSourceSchedule(key, f.enabled, f.mode, f.interval_min)) return
  } finally { f.saving = false }
  if (scheduleForms.value.get(key) !== f) return
  const set = scheduleVisible.value
  set.delete(key)
  scheduleVisible.value = new Set(set)
}

// === 生命周期 ===
// 这一页是源列表唯一的写入方，每次 loadSources 都带 force：刚改完库要读回真实状态，
// 吃 store 的会话缓存会把"新增了一个源"显示成没生效。其他页不带 force，只借 currentSourceKey。
onMounted(async () => {
  try {
    await Promise.all([
      sourceStore.loadSources(true).catch(e => {
        console.error('[Sources] loadSources failed:', e)
        errorStore.fromError(tr('errors.loadSourcesFailed'), e)
      }),
      // 采集适配下拉要等扩展包注册表才有内容；读不到就只显示内置适配，不打扰用户。
      pluginStore.ensureLoaded().catch(() => { })
    ])
  } catch (e) {
    console.error('[Sources] onMounted init failed:', e)
  }
})

// 工具栏刷新：源列表 + 调度器 + 各源后端状态（后台采集时前端事件会漏）
async function refreshAll(): Promise<void> {
  await Promise.all([
    sourceStore.loadSources(true).catch(() => { }),
    collectStore.loadSchedule().catch(() => { }),
  ])
  await collectStore.syncAllFromBackend(sourceStore.sources.map(sk))
}

// === 添加/编辑弹窗 ===
// 表单与保存链路在 sources/SourceFormModal.vue，这里只决定"给谁开窗"。
const showForm = ref(false)
const editingSource = ref<EditSource | null>(null)
const sourceGrid = ref<HTMLElement | null>(null)

function openAdd(): void {
  editingSource.value = null
  showForm.value = true
}

async function showCreatedSource(key: string): Promise<void> {
  if (!filteredSources.value.some(source => sk(source) === key)) {
    search.value = ''
    statusFilter.value = 'all'
  }
  await nextTick()
  sourceGrid.value?.querySelector<HTMLElement>(`[data-collection-source="${CSS.escape(key)}"]`)
    ?.scrollIntoView({ block: 'nearest' })
}

function openEdit(s: EditSource): void {
  editingSource.value = s
  showForm.value = true
}

// === 删除 ===
const deletingKey = ref('')
const deleteRequests = createRequestScope()
onBeforeUnmount(() => deleteRequests.cancel())
async function deleteSourceConfirm(key: string): Promise<void> {
  if (deletingKey.value) return
  const yes = await confirmStore.confirm({
    title: tr('sources.deleteTitle'),
    message: tr('sources.deleteConfirmMsg'),
    okText: tr('common.delete'),
    level: 'danger',
  })
  if (!yes) return
  deletingKey.value = key
  const request = deleteRequests.run(() => DeleteSource(key))
  const deadline = setTimeout(() => { void request.cancel() }, 15000)
  let failure: unknown
  try { await request } catch (error) { failure = error }
  finally { clearTimeout(deadline) }
  try {
    await sourceStore.loadSources(true)
    if (sourceStore.sources.some(source => sk(source) === key)) {
      if (failure) throw failure
      throw new Error(tr('sources.deleteFailed'))
    }
    if (expandedKey.value === key) expandedKey.value = null
    selectedModes.value.delete(key)
    selectedHours.value.delete(key)
  } catch (error) {
    errorStore.fromError(tr('sources.deleteFailed'), error, 'Sources.deleteSource')
  } finally { deletingKey.value = '' }
}

const defaultSourceSaving = ref(false)

async function handleSetDefault(source: any): Promise<void> {
  const key = sk(source)
  if (defaultSourceSaving.value || key === sourceStore.currentSourceKey) return
  defaultSourceSaving.value = true
  try {
    await sourceStore.switchSource(key)
    errorStore.info(tr('sources.defaultSwitchedTitle'), tr('sources.defaultSwitched', { name: source.name }))
  } catch (e) {
    errorStore.fromError(tr('sources.saveFailed'), e, 'Sources.setDefault')
  } finally {
    defaultSourceSaving.value = false
  }
}

// === 采集操作 ===
function startCollect(key: string, mode?: string, hours?: number): void {
  const m = mode || getMode(key)
  const h = hours ?? getHours(key)
  if (m) selectedModes.value.set(key, m)
  if (h > 0) selectedHours.value.set(key, h)
  collectStore.startCollect(key, m as any, h)
}

// === 导入导出 ===
const exportResult = ref<ExportResult | null>(null)

async function exportSource(key: string): Promise<void> {
  try {
    const fpath = await ExportSource(key) as string
    exportResult.value = { path: fpath, sourceKey: key }
  } catch (e) {
    console.error('export failed', e)
  }
}

function dismissExport(): void {
  exportResult.value = null
}

const importDialogOpen = ref(false)

function openImportDialog(): void {
  importDialogOpen.value = true
}

// === 参数面板 ===
async function toggleParams(key: string, apiUrl: string): Promise<void> {
  if (expandedKey.value === key && paramsDoc.value) {
    paramsDoc.value = null
    return
  }
  expandedKey.value = key
  paramsDoc.value = null
  paramsDocLoading.value = true
  try {
    const doc = await GetSourceParamsDoc(key) as any
    paramsDoc.value = {
      base_url: apiUrl,
      path_params: doc.path_params || [],
      query_ac: doc.query_ac || [],
      query_common: doc.query_common || [],
      query_advanced: doc.query_advanced || [],
    }
  } catch (e) {
    paramsDoc.value = { base_url: apiUrl, path_params: [], query_ac: [], query_common: [], query_advanced: [] }
  } finally {
    paramsDocLoading.value = false
  }
}

// === 采集源连通性探测 ===
// 探测戳的就是这一页在管理的源接口，所以入口和流量都只挂在这一页上：
// 进入时探一轮，之后每分钟补一轮，离开页面立刻停表。闸门在 Go 侧，
// 批量巡检和单源复查共用最近一次有效结果。
const probingKey = ref('')
const probingAll = ref(false)
const autoProbing = ref(false)
const probes = ref<Record<string, Record<string, any>>>({})
const timelines = ref<Record<string, Record<string, any>[]>>({})
let probeTimer: ReturnType<typeof setInterval> | null = null
const probeRequests = createRequestScope()
let probeGeneration = 0, probeActive = false

// 60 秒一跳：点阵要按分钟走格，而真正发不发请求由 Go 侧的 5 分钟闸门决定。
const PROBE_TICK_MS = 60 * 1000

function probeOf(key: string): Record<string, any> | null {
  return probes.value[key] || null
}

function rememberProbes(list: Record<string, any>[]): void {
  const next = { ...probes.value }
  for (const probe of list) {
    if (probe && probe.source_key) {
      if (!probe.probe_time_unix && !probe.manual_at) continue
      if (next[probe.source_key]?.probe_time_unix > probe.probe_time_unix) continue
      const prior = next[probe.source_key]
      next[probe.source_key] = prior?.probe_time_unix === probe.probe_time_unix
        ? { ...probe, manual_at: Math.max(prior?.manual_at || 0, probe.manual_at || 0), batch_at: Math.max(prior?.batch_at || 0, probe.batch_at || 0) }
        : probe
    }
  }
  probes.value = next
}

function slotsOf(key: string): Record<string, any>[] {
  return timelines.value[key] || []
}

const now = ref(Date.now())
const pageActive = useViewActivity(() => true, 'committed')
const patrolStart = createSceneSettledTask(() => pageActive.value && probeActive)
const busy = computed(() => !!probingKey.value || probingAll.value || autoProbing.value)
function coolingText(key: string): string {
  const probe = probeOf(key)
  const manual = Math.ceil(((probe?.manual_at ?? 0) * 1000 - now.value) / 1000)
  if (manual > 0) return tr('sources.manualWait', { sec: manual })
  const remaining = Math.ceil(((probe?.batch_at ?? 0) * 1000 - now.value) / 1000)
  return remaining > 0 ? tr('sources.probeSkipped', { sec: remaining }) : ''
}

let timelineRead = 0
async function loadTimeline(generation = probeGeneration): Promise<void> {
  const token = ++timelineRead
  if (!probeActive || generation !== probeGeneration) return
  try {
    const list = ((await probeRequests.run(SourceProbeTimeline)) as unknown as Record<string, any>[]) || []
    if (!probeActive || generation !== probeGeneration) return
    if (token !== timelineRead) return
    const next: Record<string, Record<string, any>[]> = {}
    for (const timeline of list) {
      if (timeline && timeline.source_key) next[timeline.source_key] = timeline.slots || []
    }
    rememberProbes(list.map(row => row.latest).filter(Boolean))
    timelines.value = next
  } catch (e: any) {
    if (generation === probeGeneration && normalizeApiError(e).code !== 'CANCELLED') console.error('[Sources] 探测历史读取失败', e)
  }
}

async function autoProbe(): Promise<void> {
  if (!probeActive || busy.value) return
  const generation = probeGeneration
  const started = configurations.value
  autoProbing.value = true
  try {
    const list = ((await probeRequests.run(ProbeSources)) as unknown as Record<string, any>[]) || []
    if (!probeActive || generation !== probeGeneration) return
    rememberProbes(list.filter(row => started.has(row.source_key) && started.get(row.source_key) === configurations.value.get(row.source_key)))
  } catch (e: any) {
    if (generation === probeGeneration && normalizeApiError(e).code !== 'CANCELLED') errorStore.fromError(tr('sources.probeFailed'), e, 'Sources.autoProbe')
  } finally {
    if (generation === probeGeneration) { autoProbing.value = false; await loadTimeline(generation) }
  }
}

function startProbeLoop(): void {
  stopProbeLoop()
  probeActive = true
  void collectStore.loadSchedule()
  autoProbing.value = false; probingAll.value = false; probingKey.value = ''
  now.value = Date.now()
  let next = now.value + PROBE_TICK_MS
  if (isMobileRuntime()) void patrolStart.schedule(autoProbe)
  else void autoProbe()
  probeTimer = setInterval(() => {
    now.value = Date.now()
    if (now.value >= next && !busy.value) {
      next = now.value + PROBE_TICK_MS
      void autoProbe()
    }
  }, 1000)
}

function stopProbeLoop(): void {
  patrolStart.cancel()
  probeActive = false; probeGeneration++; probeRequests.cancel()
  if (probeTimer) {
    clearInterval(probeTimer)
    probeTimer = null
  }
}

async function probeOne(key: string): Promise<void> {
  if (!probeActive || busy.value) return
  patrolStart.cancel()
  const generation = probeGeneration
  const started = configurations.value.get(key)
  probingKey.value = key
  try {
    const probe = (await probeRequests.run(() => ProbeSource(key))) as unknown as Record<string, any>
    if (!probeActive || generation !== probeGeneration) return
    if (!started || started !== configurations.value.get(key)) return
    if (probe) rememberProbes([probe])
    if (probe?.skipped && probe.retry_after_sec > 0) {
      errorStore.info(
        tr('sources.probeCooling', { name: sourceName(key) }),
        tr('sources.probeCoolingMsg', { sec: Number(probe.retry_after_sec) || 0 }),
        '',
        'Sources.probeOne',
      )
    }
    await loadTimeline(generation)
  } catch (e: any) {
    if (generation === probeGeneration && normalizeApiError(e).code !== 'CANCELLED') errorStore.fromError(tr('sources.probeFailed'), e, 'Sources.probeOne')
  } finally {
    if (generation === probeGeneration) probingKey.value = ''
  }
}

async function probeAll(): Promise<void> {
  if (!probeActive || busy.value) return
  patrolStart.cancel()
  const generation = probeGeneration
  const started = configurations.value
  probingAll.value = true
  try {
    const list = ((await probeRequests.run(ProbeSources)) as unknown as Record<string, any>[]) || []
    if (!probeActive || generation !== probeGeneration) return
    rememberProbes(list.filter(row => started.has(row.source_key) && started.get(row.source_key) === configurations.value.get(row.source_key)))
  } catch (e: any) {
    if (generation === probeGeneration && normalizeApiError(e).code !== 'CANCELLED') errorStore.fromError(tr('sources.probeFailed'), e, 'Sources.probeAll')
  } finally {
    if (generation === probeGeneration) { probingAll.value = false; await loadTimeline(generation) }
  }
}

const configurations = computed(() => new Map(sourceStore.sources.map(s =>
  [sk(s), JSON.stringify([s.api_url, s.strategy_config, s.enabled, s.auto_disabled_at])] as const)))
let refreshPending = false
watch(configurations, (current, previous) => {
  const changed = new Set([...previous.keys(), ...current.keys()])
  for (const key of changed) {
    if (current.get(key) === previous.get(key)) continue
    if(expandedKey.value===key)paramsDoc.value=null
    if(!supportsTime(key) && scheduleForms.value.get(key)?.mode==='incremental')scheduleForms.value.delete(key)
    delete probes.value[key]
    delete timelines.value[key]
    timelineRead++
    if (probeActive) refreshPending = true
  }
  if (refreshPending && !busy.value) {
    refreshPending = false
    if (isMobileRuntime()) void patrolStart.schedule(autoProbe)
    else void autoProbe()
  }
})
watch(busy, running => {
  if (!running && refreshPending && probeActive) {
    refreshPending = false
    void autoProbe()
  }
})
watch([pageActive, () => sourceStore.loaded], ([active, loaded]) => {
  refreshPending = false
  if (active && loaded) startProbeLoop()
  else stopProbeLoop()
}, { immediate: true })
onBeforeUnmount(onBackendEvent('collect:schedule-changed', () => {
  if (pageActive.value) void collectStore.loadSchedule()
}))
onBeforeUnmount(stopProbeLoop)
</script>

<template>
  <div class="sources-page">
    <!-- 页头 -->
    <div class="page-header">
      <div class="page-title">
        <h1>{{ tr('sources.title') }}</h1>
      </div>
    </div>

    <!-- 顶部操作栏 -->
    <div class="toolbar">
      <div class="toolbar-left">
        <div class="search-box">
          <Icon name="search" :size="14" />
          <input v-model="search" :placeholder="tr('sources.searchPlaceholder')" />
          <button v-if="search" class="search-clear" @click="search = ''">
            <Icon name="close" :size="10" />
          </button>
        </div>
        <SelectDropdown v-model="statusFilter" :options="[{ value: 'all', label: tr('common.all') }, { value: 'running', label: tr('sources.statusRunning') }, { value: 'idle', label: tr('sources.statusIdle') }, { value: 'error', label: tr('sources.statusError') }]" size="sm" />
      </div>
      <div class="toolbar-right">
        <Button variant="secondary" size="sm" @click="refreshAll" :title="tr('common.refresh')">
          <Icon name="refresh" :size="14" />
          <span>{{ tr('common.refresh') }}</span>
        </Button>
        <Button variant="secondary" size="sm" :loading="probingAll" :disabled="busy" @click="probeAll" :title="tr('sources.probeNote')">
          <Icon name="globe" :size="14" />
          <span>{{ tr('sources.probeAll') }}</span>
        </Button>
        <Button variant="ghost" size="sm" @click="openImportDialog" :title="tr('common.import')">
          <Icon name="upload" :size="14" />
          <span>{{ tr('common.import') }}</span>
        </Button>
        <Button variant="primary" size="sm" @click="openAdd">
          <Icon name="plus" :size="14" />
          <span>{{ tr('sources.addSource') }}</span>
        </Button>
      </div>
    </div>

    <!-- 全局调度器状态条 + 全局调度参数 -->
    <SourceGlobalSchedule />

    <!-- 加载中 -->
    <div v-if="sourceStore.loading && !sourceStore.loaded && sourceStore.sources.length === 0" class="content-loader">
      <LoadingSpinner :label="tr('sources.loadingSources')" />
    </div>

    <!-- 空状态 -->
    <div v-else-if="sourceStore.sources.length === 0">
      <EmptyState icon="📡" :title="tr('sources.emptyTitle')" :description="tr('sources.emptyDescHint')">
        <Button variant="primary" size="sm" @click="openAdd">
          <Icon name="plus" :size="14" />
          <span>{{ tr('sources.add') }}</span>
        </Button>
      </EmptyState>
    </div>

    <!-- 源卡片网格 -->
    <div v-else ref="sourceGrid" class="card-grid">
      <SourceCard
        v-for="s in filteredSources"
        :key="sk(s)"
        :source="s"
        :source-key="sk(s)"
        :data-collection-source="sk(s)"
        :expanded="expandedKey === sk(s)"
        :incremental="supportsTime(sk(s))"
        :mode="getMode(sk(s))"
        :hours="getHours(sk(s))"
        :slots="slotsOf(sk(s))"
        :probe="probeOf(sk(s))"
        :cooling="coolingText(sk(s))"
        :probe-busy="busy || (probeOf(sk(s))?.manual_at ?? 0) * 1000 > now"
        :is-default="sk(s) === sourceStore.currentSourceKey"
        :default-busy="defaultSourceSaving"
        :deleting="deletingKey === sk(s)"
        :schedule-visible="scheduleVisible.has(sk(s))"
        :schedule-form="scheduleForms.get(sk(s)) || null"
        :doc="paramsDoc"
        :doc-loading="paramsDocLoading"
        @toggle="toggleExpand(sk(s))"
        @update-mode="(m: string) => { selectedModes.set(sk(s), m) }"
        @update-hours="(h: number) => { selectedHours.set(sk(s), h) }"
        @collect="startCollect(sk(s))"
        @collect-incremental="startCollect(sk(s), 'incremental', getHours(sk(s)) || s.collect_hours || 24)"
        @probe="probeOne(sk(s))"
        @export="exportSource(sk(s))"
        @set-default="handleSetDefault(s)"
        @edit="openEdit({ source_key: sk(s), name: s.name, api_url: s.api_url, collect_limit: s.collect_limit, collect_hours: s.collect_hours, enabled: Number(s.enabled ?? 1), strategy_config: s.strategy_config })"
        @delete="deleteSourceConfirm(sk(s))"
        @schedule-toggle="openSchedule(sk(s))"
        @schedule-save="saveSchedule(sk(s))"
        @params-toggle="toggleParams(sk(s), s.api_url)"
      />
    </div>

    <!-- 新建/编辑弹窗 -->
    <SourceFormModal v-model="showForm" :source="editingSource" @created="showCreatedSource" />

    <!-- 导入弹窗 -->
    <SourceImportModal v-model="importDialogOpen" />

    <!-- 导出成功提示条 -->
    <MotionTransition preset="toast-bottom">
      <SourceExportToast v-if="exportResult" :result="exportResult" @dismiss="dismissExport" />
    </MotionTransition>
  </div>
</template>

<style scoped>

.sources-page {
  max-width: 1280px;
  margin: 0 auto;
  @apply cczj-text-primary;
  animation: cczj-fade-in-up 0.4s ease;
  padding-bottom: 40px;
}

/* === 页头 === */
.page-header {
  @apply cczj-flex cczj-justify-between cczj-items-end cczj-mb-10 cczj-gap-10;
}
.page-title h1 {
  font-size: calc(28rem / 14);
  @apply cczj-font-bold;
  margin: 0 0 6px;
}
.add-btn {
  @apply cczj-inline-flex cczj-items-center cczj-gap-3;
  padding: 10px 20px;
  border-radius: 10px;
  border: none;
  background: var(--accent);
  color: var(--accent-contrast);
  @apply cczj-cursor-pointer cczj-text-base cczj-font-semibold cczj-transition-fast cczj-whitespace-nowrap;
}
.add-btn:hover {
  background: var(--accent-dim);
  transform: translateY(-1px);
  box-shadow: 0 4px 12px var(--accent-alpha-35);
}

/* === 顶部操作栏 === */
.toolbar {
  @apply cczj-flex cczj-items-center cczj-justify-between cczj-gap-6 cczj-mb-8 cczj-px-8-py-6;
  background: rgba(255,255,255,0.03);
  @apply cczj-border cczj-rounded-lg cczj-flex-wrap;
}
.toolbar-left {
  @apply cczj-flex cczj-items-center cczj-gap-5 cczj-flex-1 cczj-min-w-0;
}
.toolbar-right {
  @apply cczj-flex cczj-items-center cczj-gap-4 cczj-flex-shrink-0;
}
.search-box {
  @apply cczj-flex cczj-items-center cczj-gap-4;
  padding: 8px 14px;
  background: rgba(255,255,255,0.05);
  @apply cczj-border;
  border-radius: 10px;
  @apply cczj-flex-1;
  max-width: 360px;
  @apply cczj-min-w-0 cczj-text-muted;
}
.search-box input {
  border: none;
  background: transparent;
  @apply cczj-text-primary cczj-text-13 cczj-outline-none cczj-flex-1 cczj-min-w-0;
}
.search-box input::placeholder { @apply cczj-text-muted; }
.search-clear {
  border: none;
  background: transparent;
  @apply cczj-text-muted cczj-cursor-pointer;
  padding: 2px;
  @apply cczj-flex;
}
.search-clear:hover { @apply cczj-text-primary; }
.filter-select {
  padding: 8px 14px;
  border-radius: 10px;
  @apply cczj-border;
  background: rgba(255,255,255,0.05);
  @apply cczj-text-primary cczj-text-13 cczj-cursor-pointer cczj-outline-none;
}
.filter-select:focus { @apply cczj-border-primary; }
.tool-btn {
  @apply cczj-inline-flex cczj-items-center cczj-gap-3;
  padding: 9px 16px;
  border-radius: 10px;
  @apply cczj-border;
  background: rgba(255,255,255,0.05);
  @apply cczj-text-secondary cczj-cursor-pointer cczj-text-13 cczj-font-medium cczj-transition-fast cczj-whitespace-nowrap;
}
.tool-btn:hover { background: rgba(255,255,255,0.08); @apply cczj-text-primary; }
.tool-btn.accent { border-color: var(--accent-alpha-35); @apply cczj-text-accent; }
.tool-btn.accent:hover { background: var(--accent-alpha-10); }

/* === 小按钮 === */
/* 卡片里的两块面板、全局调度条和导出提示条共用这一套小按钮：规则只留在页面这一份，
   用 :deep 下发给子组件（子组件根节点带着页面的 scope id，选得到），免得各抄一份。 */
:deep(.mini-btn) {
  @apply cczj-inline-flex cczj-items-center cczj-gap-2;
  padding: 4px 10px; @apply cczj-rounded cczj-border; background: var(--bg-secondary);
  @apply cczj-text-secondary cczj-cursor-pointer cczj-text-11 cczj-font-medium cczj-transition-fast;
}
:deep(.mini-btn:hover) { background: var(--bg-hover); @apply cczj-text-primary; }
:deep(.mini-btn.accent) { border-color: var(--accent-alpha-35); @apply cczj-text-accent; }
:deep(.mini-btn.accent:hover) { background: var(--accent-alpha-10); }
:deep(.mini-btn.danger) { border-color: var(--danger); @apply cczj-text-danger; }
:deep(.mini-btn.danger:hover) { background: rgba(239, 83, 80, 0.1); }

/* === 加载/空 === */
.content-loader { padding: 60px 20px; }

/* === 卡片网格 === */
.card-grid {
  @apply cczj-grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 380px), 1fr));
  @apply cczj-gap-8;
  align-items: start;
}

@media (max-width: 480px) {
  .card-grid { grid-template-columns: 1fr; }
  .toolbar { @apply cczj-flex-col cczj-items-stretch; }
  .toolbar-left { @apply cczj-flex-col; }
  .search-box { max-width: none; }
}

/* === 弹窗外壳（拆分前就已经是没人用的历史规则） === */
.modal-overlay {
  @apply cczj-fixed; inset: 0;
  background: var(--overlay); backdrop-filter: blur(8px);
  @apply cczj-flex cczj-items-center cczj-justify-center cczj-z-200; padding: 20px;
  animation: cczj-fade-in 0.2s ease;
}
.modal-content {
  background: var(--bg-card); padding: 24px;
  @apply cczj-rounded-xl; width: 520px; max-width: 90vw;
  @apply cczj-border;
  box-shadow: 0 20px 60px rgba(0,0,0,0.3);
  animation: slideUp 0.3s cubic-bezier(0.4, 0, 0.2, 1);
}
@keyframes slideUp {
  from { opacity: 0; transform: translateY(20px); }
  to { opacity: 1; transform: translateY(0); }
}
.modal-header { @apply cczj-flex cczj-items-center cczj-justify-between cczj-mb-3; }
.modal-header h3 { @apply cczj-text-xl cczj-font-semibold; margin: 0; }
.close-btn {
  @apply cczj-w-32 cczj-h-32 cczj-rounded-md cczj-border; background: transparent;
  @apply cczj-text-secondary cczj-cursor-pointer cczj-flex cczj-items-center cczj-justify-center cczj-transition-fast;
}
.close-btn:hover { background: var(--bg-hover); @apply cczj-text-primary; }
.form-actions { @apply cczj-flex cczj-gap-5 cczj-justify-end; margin-top: 18px; }
.cancel-btn {
  padding: 10px 20px; @apply cczj-rounded-md cczj-border; background: var(--bg-secondary);
  @apply cczj-text-secondary cczj-cursor-pointer cczj-text-13 cczj-transition-fast;
}
.cancel-btn:hover { background: var(--bg-hover); @apply cczj-text-primary; }
.save-btn {
  padding: 10px 22px; @apply cczj-rounded-md; border: none;
  background: var(--accent); color: var(--accent-contrast);
  @apply cczj-cursor-pointer cczj-text-13 cczj-font-semibold cczj-transition-fast;
}
.save-btn:hover:not(:disabled) { background: var(--accent-dim); }
.save-btn:disabled { @apply cczj-opacity-40 cczj-cursor-not-allowed; }

</style>
