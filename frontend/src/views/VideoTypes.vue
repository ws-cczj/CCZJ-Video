<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { createRequestScope } from '../api/requestScope'
import { onBackendEvent } from '../api/events'
import { useGeneration } from '../composables/useGeneration'
import { useViewActivity } from '../composables/useViewActivity'
import { tr } from '../locales'
import { GetVideoPrivacy, UpdateVideoPrivacy, GetGlobalTypes, SetGlobalTypeCollectEnabled } from '../api/app'
import { useErrorStore } from '../stores/error'
import { useVideoStore } from '../stores/video'
import Icon from '../components/Icon.vue'
import { Button, Modal, Badge, Spinner, Empty } from '../components/ui'
import { presentationProfile } from '../platform/presentation'

const errorStore = useErrorStore()
const videoStore = useVideoStore()
const mobile = presentationProfile().ui === 'mobile'

type Category = NonNullable<Awaited<ReturnType<typeof GetGlobalTypes>>[number]>
const types = ref<Category[]>([])
const active = useViewActivity(() => true, 'committed')
const scope = createRequestScope()
const loading = ref(false)
const failed = ref(false)
const searchKey = ref('')
const filteredTypes = computed(() => {
  const q = searchKey.value.trim().toLowerCase()
  return q ? types.value.filter(row => row.TypeName.toLowerCase().includes(q)) : types.value
})

const generation = useGeneration()
let pending = false

async function loadTypes() {
  if (!active.value) return
  if (busy.value || batchBusy.value || loading.value) {
    pending = true
    return
  }
  const request = generation.begin()
  pending = false
  loading.value = true
  try {
    const [state, rows] = await Promise.all([scope.run(GetVideoPrivacy), scope.run(GetGlobalTypes)])
    if (!generation.isCurrent(request)) return
    privacy.value = state
    // The service orders enabled items first. Keep the current page order
    // while reconciling aliases, removals and newly collected categories.
    const next = new Map((rows ?? []).filter((row): row is Category => !!row).map(row => [row.Id, row]))
    const ordered: Category[] = []
    for (const row of types.value) {
      const updated = next.get(row.Id)
      if (updated) {
        ordered.push(updated)
        next.delete(row.Id)
      }
    }
    types.value = ordered.concat([...next.values()])
    failed.value = false
  } catch (error) {
    if (!generation.isCurrent(request)) return
    failed.value = true
    errorStore.fromError(tr('videoTypes.loadFailed'), error, 'VideoTypes')
  } finally {
    if (generation.isCurrent(request)) {
      loading.value = false
      if (pending) void loadTypes()
    }
  }
}

const batchBusy = ref(false)
const privacy = ref<{Unlocked:boolean} | null>(null)
const promptOpen = ref(false)
let taps = 0
let lastTap = 0
function tapTitle() {
  if (!privacy.value || privacy.value.Unlocked || disabled.value || promptOpen.value) return
  const now = performance.now()
  taps = now - lastTap > 800 ? 1 : taps + 1
  lastTap = now
  if (taps === 5) {
    taps = 0
    promptOpen.value = true
  }
}
const busy = ref(false)
const password = ref('')
const warning = ref('')
const disabled = computed(() => busy.value || batchBusy.value || loading.value)

function closePassword() {
  promptOpen.value = false
  password.value = warning.value = ''
}

async function updatePrivacy(op: string, typeName = '', hidden = false) {
  if (!op || disabled.value) return
  busy.value = true
  warning.value = ''
  try {
    const state = await UpdateVideoPrivacy({action:op, password:password.value, type_name:typeName, hidden})
    if (state.Failure) {
      warning.value = tr(state.Failure === 'cooldown' ? 'videoTypes.cooldown' : 'videoTypes.incorrect')
      password.value = ''
      return
    }
    privacy.value = state
    closePassword()
    if (op === 'lock' || op === 'unlock') {
      // Dispose kept routes and their in-flight requests across visibility changes.
      types.value = []
      searchKey.value = ''
      window.location.reload()
    } else if (op === 'hide') {
      pending = true
    }
  } catch (e) {
    errorStore.fromError(tr('videoTypes.privacyFailed'), e, 'VideoTypes')
  } finally {
    busy.value = false
    if (pending) void loadTypes()
  }
}

async function toggleCollect(typeRow: Category) {
  if (disabled.value) return
  busy.value = true
  const newEnabled = typeRow.CollectEnabled !== 1
  try {
    await SetGlobalTypeCollectEnabled({ type_name: typeRow.TypeName, enabled: newEnabled })
    typeRow.CollectEnabled = newEnabled ? 1 : 0
    pending = true
    videoStore.notifyRefresh()
  } catch (e) {
    errorStore.fromError(tr('videoTypes.setTypeStatusFailed', { name: typeRow.TypeName }), e, 'VideoTypes')
  } finally {
    busy.value = false
    if (pending) void loadTypes()
  }
}

async function toggleAllCollect(enable: boolean) {
  if (disabled.value) return
  batchBusy.value = true
  const targets = types.value.filter(t => !(enable && t.Hidden) && t.CollectEnabled !== (enable ? 1 : 0))
  let ok = 0
  let fail = 0
  for (const t of targets) {
    try {
      await SetGlobalTypeCollectEnabled({ type_name: t.TypeName, enabled: enable })
      t.CollectEnabled = enable ? 1 : 0
      ok++
    } catch (e) {
      fail++
      errorStore.fromError(tr('videoTypes.setTypeFailed', { name: t.TypeName }), e, 'VideoTypes')
    }
  }
  if (targets.length > 0) {
    pending = true
    videoStore.notifyRefresh()
    errorStore.info(tr('videoTypes.batchDone'), tr('videoTypes.batchOk', { ok }) + (fail > 0 ? tr('videoTypes.batchFail', { fail }) : ''), '', 'VideoTypes')
  }
  batchBusy.value = false
  if (pending) void loadTypes()
}

watch(active, (visible, _, onCleanup) => {
  if (!visible) return
  void loadTypes()
  const refresh = () => void loadTypes()
  const stop = onBackendEvent('collect:done', refresh)
  const stopImport = onBackendEvent('source:created', refresh)
  onCleanup(() => {
    stop()
    stopImport()
    generation.invalidate()
    scope.cancel()
    loading.value = pending = false
    taps = 0
    closePassword()
  })
}, { immediate: true })
</script>

<template>
  <div class="video-types-page">
    <header v-if="!mobile"><h1 class="page-title cczj-text-2xl cczj-font-bold">{{ tr('videoTypes.title') }}</h1></header>
    <div class="types-card">
      <div class="types-header">
        <h3 class="types-title" tabindex="0" @click="tapTitle"
          @keydown.enter.prevent="!$event.repeat && tapTitle()" @keydown.space.prevent="!$event.repeat && tapTitle()">{{ tr('videoTypes.typesTitle') }}</h3>
        <div class="types-actions">
          <div class="search-box">
            <Icon name="search" :size="14" />
            <input v-model="searchKey" type="text" :placeholder="tr('videoTypes.searchPlaceholder')" class="search-input" />
          </div>
          <Button v-if="privacy?.Unlocked" size="sm" variant="primary" :disabled="disabled" @click="updatePrivacy('lock')">{{tr('videoTypes.lock')}}</Button>
          <div class="batch-actions">
            <Button variant="success" size="sm" @click="toggleAllCollect(true)" :disabled="disabled" class="batch-btn">
              <Icon name="check" :size="12" /> {{ tr(privacy?.Unlocked ? 'videoTypes.enableRegular' : 'videoTypes.enableAll') }}
            </Button>
            <Button variant="warning" size="sm" @click="toggleAllCollect(false)" :disabled="disabled" class="batch-btn">
              <Icon name="x" :size="12" /> {{ tr('videoTypes.disableAll') }}
            </Button>
          </div>
        </div>
      </div>

      <Button v-if="failed" size="sm" :disabled="disabled" @click="loadTypes">{{tr('common.retry')}}</Button>
      <Spinner v-if="loading && !types.length" size="sm" :label="tr('common.loading')" />
      <Empty v-else-if="!failed && types.length === 0" :title="tr('videoTypes.emptyTitle')">
        <p class="empty-hint">{{ tr('videoTypes.emptyHint') }}</p>
      </Empty>
      <div v-else-if="types.length" class="types-grid">
        <div
          v-for="row in filteredTypes"
          :key="row.Id"
          class="type-card"
        >
          <div class="type-card-left">
            <div class="type-dot" :class="{ collect: row.CollectEnabled === 1 }"></div>
            <span class="type-name">{{ row.TypeName }}</span>
          </div>
          <div class="type-card-right">
            <Badge v-if="row.DefaultBlocked" variant="warning">{{tr('videoTypes.hidden')}}</Badge>
            <Button v-else-if="privacy?.Unlocked" variant="ghost" size="sm" :disabled="disabled"
              :aria-label="tr(row.Hidden?'videoTypes.unhide':'videoTypes.hide')+' · '+row.TypeName"
              @click="updatePrivacy('hide',row.TypeName,!row.Hidden)">
              {{tr(row.Hidden?'videoTypes.unhide':'videoTypes.hide')}}
            </Button>
            <Button size="sm" variant="ghost" class="collect-switch" :class="{ active: row.CollectEnabled === 1 }"
              :aria-label="tr('videoTypes.collect') + ' · ' + row.TypeName" :aria-pressed="row.CollectEnabled === 1"
              :disabled="disabled" @click="toggleCollect(row)">
              <Icon v-if="row.CollectEnabled === 1" name="check" :size="12" />
              {{ tr('videoTypes.collect') }}
            </Button>
          </div>
        </div>
        <div v-if="filteredTypes.length === 0" class="types-empty">
          {{ tr('videoTypes.noMatch') }}
        </div>
      </div>
    </div>
    <Modal :model-value="promptOpen" :title="tr('videoTypes.unlock')"
      width="360px" :show-footer="true" :closable="!busy" :mask-closable="!busy" @update:model-value="v => !v && !busy && closePassword()">
      <form id="video-privacy" class="cczj-flex cczj-flex-col cczj-gap-6" @submit.prevent="updatePrivacy('unlock')">
        <label>{{tr('videoTypes.password')}}
          <input v-model="password" type="password" inputmode="numeric" autocomplete="off" required maxlength="6" :disabled="busy">
        </label>
        <span v-if="warning" role="alert" class="cczj-text-danger">{{warning}}</span>
      </form>
      <template #footer>
        <Button :disabled="busy" @click="closePassword">{{tr('common.cancel')}}</Button>
        <Button variant="primary" type="submit" form="video-privacy" :loading="busy">{{tr('common.confirm')}}</Button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.page-title { margin: 0; }
.video-types-page {
  @apply cczj-flex cczj-flex-col cczj-gap-8;
}

#video-privacy label {
  @apply cczj-flex cczj-flex-col cczj-gap-3;
}
#video-privacy input {
  @apply cczj-rounded-md cczj-border cczj-p-5 cczj-text-primary;
  background: var(--bg-secondary);
}
.types-card {
  background: var(--bg-card);
  @apply cczj-rounded-lg cczj-border;
  padding: 20px;
}

.types-header {
  @apply cczj-flex cczj-justify-between cczj-items-center cczj-mb-10 cczj-flex-wrap cczj-gap-6;
}

.types-title {
  user-select: none;
  touch-action: manipulation;
  @apply cczj-text-lg cczj-font-semibold cczj-text-primary;
  margin: 0;
}

.types-actions {
  @apply cczj-flex cczj-items-center cczj-gap-6 cczj-flex-wrap;
}

.search-box {
  @apply cczj-flex cczj-items-center cczj-gap-4 cczj-px-6-py-3 cczj-border cczj-rounded-md;
  background: var(--bg-secondary);
  min-width: 200px;
}

.search-box svg {
  @apply cczj-text-muted;
}

.search-input {
  border: none;
  @apply cczj-outline-none;
  background: transparent;
  @apply cczj-text-13 cczj-text-primary cczj-flex-1;
}

.search-input::placeholder {
  @apply cczj-text-muted;
}

.batch-actions {
  @apply cczj-flex cczj-items-center cczj-gap-3 cczj-p-2;
  background: var(--bg-secondary);
  @apply cczj-rounded-md;
}

.batch-btn {
  padding: 4px 10px;
}

.types-grid {
  @apply cczj-grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%,260px), 1fr));
  @apply cczj-gap-5;
}

.type-card {
  @apply cczj-flex cczj-flex-wrap cczj-gap-4 cczj-justify-between cczj-items-center cczj-px-8-py-6;
  background: var(--bg-secondary);
  border-radius: 10px;
  border: 1px solid transparent;
  @apply cczj-transition;
  user-select: none;
}

.type-card:hover {
  border-color: var(--accent-alpha-30);
  background: var(--accent-alpha-5);
}

.type-card-left {
  @apply cczj-min-w-0 cczj-flex cczj-items-center cczj-gap-5;
}

.type-dot {
  @apply cczj-w-2 cczj-h-2 cczj-rounded-50;
  background: var(--text-muted);
  @apply cczj-transition;
}

.type-dot.collect {
  background: var(--success);
  box-shadow: 0 0 8px rgba(34, 197, 94, 0.4);
}

.type-name {
  @apply cczj-wrap-anywhere cczj-text-base cczj-font-medium cczj-text-primary;
}

.type-card-right {
  @apply cczj-flex-shrink-0 cczj-flex cczj-items-center cczj-gap-3;
}

.type-card .collect-switch {
  @apply cczj-rounded cczj-text-muted cczj-text-sm;
  min-width: 5em;
  padding: 5px 10px;
  border: 1.5px solid var(--border);
}

.type-card .collect-switch.active {
  @apply cczj-text-success;
  border-color: var(--success);
  background: color-mix(in srgb, var(--success) 12%, transparent);
}

.types-empty {
  grid-column: 1 / -1;
  @apply cczj-text-center;
  padding: 32px;
  @apply cczj-text-muted cczj-text-base;
}

.empty-hint {
  @apply cczj-text-13 cczj-text-muted cczj-mt-6;
}
</style>
