<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { tr } from '../../locales'
import { CreateSource, UpdateSource, WriteLog } from '../../api/app'
import { ApiFailure, normalizeApiError } from '../../api/errors'
import { onBackendEvent, type BackendEventPayloads } from '../../api/events'
import { usePluginStore } from '../../stores/plugins'
import { useConfirmStore } from '../../stores/confirm'
import { useErrorStore } from '../../stores/error'
import { useSourceStore } from '../../stores/source'
import { extractDomainKey } from '../../utils'
import { Button, Modal } from '../../components/ui'
import type { EditSource } from './useSourceDisplay'

/**
 * 新建/编辑采集源弹窗。
 *
 * 创建确认后关闭弹窗，编辑仍需保存策略并回读。定时配置（schedule_config）与 adv_config
 * 不在这份 payload 里，改源名不会抹掉它们。
 *
 * 弹窗由页面决定何时打开（传 modelValue + 待编辑的那一行），下面的 watch 只做
 * 表单初化，不取任何数据。
 */
const props = defineProps<{ modelValue: boolean; source: EditSource | null }>()

const emit = defineEmits<{ 'update:modelValue': [value: boolean]; created: [key: string] }>()

const sourceStore = useSourceStore()
const errorStore = useErrorStore()
const confirmStore = useConfirmStore()
const pluginStore = usePluginStore()

// === 采集适配策略选择 ===
// 内置 MAC CMS 永远可选；扩展包适配由 app/plugin 注册表提供；库里那份认不出来的
// 策略文档（手写的、或包已卸载）用 keep 表示"界面不动它"，否则保存源名就会抹掉配置。
const ADAPTER_BUILTIN = 'builtin'
const ADAPTER_KEEP = 'keep'

const form = ref({ name: '', api_url: '', collect_limit: 0, collect_hours: 0, enabled: true, adapter: ADAPTER_BUILTIN })
const showAdvanced = ref(false)
const saving = ref(false)
let pendingCreateKey = ''
/** 打开编辑弹窗时库里的 strategy_config，用于判断这次保存是否真的要动策略列。 */
const storedStrategy = ref('')

const adapterChoices = computed(() => {
  const list: { value: string; label: string }[] = [{ value: ADAPTER_BUILTIN, label: tr('sources.adapterBuiltin') }]
  if (form.value.adapter === ADAPTER_KEEP) list.push({ value: ADAPTER_KEEP, label: tr('sources.adapterCustom') })
  for (const { packId, packName, adapter } of pluginStore.sourceAdapters) {
    const name = pluginStore.localized(adapter.name) || adapter.id
    list.push({ value: `${packId}/${adapter.id}`, label: packName ? `${packName} · ${name}` : name })
  }
  return list
})

const autoKey = computed(() => extractDomainKey(form.value.api_url))

function strategyOfChoice(value: string): string | null {
  if (value === ADAPTER_BUILTIN) return ''
  const hit = pluginStore.sourceAdapters.find(o => `${o.packId}/${o.adapter.id}` === value)
  return hit ? pluginStore.strategyText(hit.adapter) : null
}

function adapterOfStored(stored?: string): string {
  const text = (stored || '').trim()
  if (!text) return ADAPTER_BUILTIN
  const hit = pluginStore.sourceAdapters.find(o => pluginStore.strategyText(o.adapter) === text)
  return hit ? `${hit.packId}/${hit.adapter.id}` : ADAPTER_KEEP
}

watch([() => props.modelValue, () => props.source], ([open, source]) => {
  if (!open) return
  pendingCreateKey = ''
  if (source) {
    storedStrategy.value = (source.strategy_config || '').trim()
    form.value = {
      name: source.name,
      api_url: source.api_url,
      collect_limit: source.collect_limit ?? 0,
      collect_hours: source.collect_hours ?? 0,
      enabled: (source.enabled ?? 1) === 1,
      adapter: adapterOfStored(source.strategy_config),
    }
    showAdvanced.value = !!(source.collect_limit || source.collect_hours || source.strategy_config)
  } else {
    form.value = { name: '', api_url: '', collect_limit: 50, collect_hours: 0, enabled: true, adapter: ADAPTER_BUILTIN }
    storedStrategy.value = ''
    showAdvanced.value = false
  }
}, { immediate: true })

async function createSource(payload: NonNullable<Parameters<typeof CreateSource>[0]>): Promise<string> {
  pendingCreateKey ||= 'src_' + Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, '0')).join('')
  const key = pendingCreateKey
  let unsubscribe: (() => void) | undefined
  const committed = new Promise<BackendEventPayloads['source:created']>(resolve => {
    try {
      unsubscribe = onBackendEvent('source:created', value => {
        if (value?.source_key === key && value.api_url === payload.api_url && typeof value.name === 'string') resolve(value)
      })
    } catch { /* The RPC and authoritative read also confirm the commit. */ }
  })
  const request = CreateSource({ ...payload, source_key: key })
  let deadline: ReturnType<typeof setTimeout> | undefined
  try {
    const created = await Promise.race([
      Promise.resolve(request),
      committed,
      new Promise<never>((_, reject) => {
        deadline = setTimeout(() => {
          reject(new ApiFailure({ code: 'TIMEOUT', message: tr('sources.addKeyNotFound') }, undefined))
          void Promise.resolve(request.cancel()).catch(() => {})
        }, 3000)
      }),
    ])
    if (created?.source_key !== key) throw new Error(tr('sources.addKeyNotFound'))
    sourceStore.publishCreatedSource(created)
  } catch (failure) {
    clearTimeout(deadline)
    // The transaction can commit before the renderer accepts its response.
    // Reuse the same identity when reconciling the write or retrying the form.
    try { await sourceStore.loadSources(true) } catch { throw failure }
    if (!sourceStore.sources.some(source => source.source_key === key && source.api_url === payload.api_url)) throw failure
    void WriteLog({ level: 'INFO', source: 'Sources.create', message: 'commit_recovered', detail: '',
      fields: { source_key: key, ui_request_id: request.request.requestId, code: normalizeApiError(failure).code },
    }).catch(() => {})
  } finally {
    clearTimeout(deadline)
    unsubscribe?.()
  }
  return key
}

async function save(): Promise<void> {
  if (saving.value) return
  const editing = props.source?.source_key
  const payload = {
    source_key: editing,
    name: form.value.name,
    api_url: form.value.api_url.trim(),
    collect_limit: Number(form.value.collect_limit) || 0,
    collect_hours: Number(form.value.collect_hours) || 0,
    enabled: form.value.enabled ? 1 : 0,
  }
  // Explicitly clearing a strategy and retaining an unknown adapter have different meanings.
  const choice = form.value.adapter
  const target = choice === ADAPTER_BUILTIN ? '' : (choice === ADAPTER_KEEP ? null : strategyOfChoice(choice))
  if (target === null && choice !== ADAPTER_KEEP) {
    errorStore.warn(tr('sources.adapterGoneTitle'), tr('sources.adapterGoneMsg'))
    return
  }
  saving.value = true
  try {
    if (!editing) {
      const key = await createSource({ ...payload, strategy_config: target ?? '' } as NonNullable<Parameters<typeof CreateSource>[0]>)
      emit('update:modelValue', false)
      emit('created', key)
      void sourceStore.loadSources(true).catch(error =>
        errorStore.fromError(tr('errors.loadSourcesFailed'), error, 'Sources.refreshAfterCreate'))
      return
    }
    if (props.source && props.source.api_url.trim() !== payload.api_url) {
      const sameSource = await confirmStore.confirm({
        title: tr('sources.changeAddress'),
        message: tr('sources.changeAddressHint'),
        okText: tr('sources.keepIdentity'),
        cancelText: tr('common.cancel'),
      })
      if (!sameSource || !props.modelValue || props.source?.source_key !== editing) return
    }
    const replace = target !== null && target !== storedStrategy.value
    await UpdateSource({ ...payload, replace_strategy: replace, strategy_config: replace ? target : '' } as Parameters<typeof UpdateSource>[0])
    if (target !== null) storedStrategy.value = target
    await sourceStore.loadSources(true)
    emit('update:modelValue', false)
  } catch (e) {
    const error=normalizeApiError(e)
    errorStore.fromError(tr('sources.saveFailed'), error.code==='SOURCE_URL_DUPLICATE' ? {...error,message:tr('sources.duplicateApiUrl')} : e, 'Sources.save')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <!-- 新建/编辑弹窗 -->
  <Modal
    :model-value="props.modelValue"
    :title="props.source ? tr('sources.edit') : tr('sources.add')"
    width="520px"
    :show-footer="true"
    :closable="!saving"
    :mask-closable="!saving"
    @update:model-value="(v: boolean) => !v && emit('update:modelValue', false)"
  >
    <div class="form-group">
      <label>{{ tr('sources.url') }} <span class="required">*</span></label>
      <input v-model="form.api_url" :placeholder="tr('sources.apiUrlPlaceholder')" />
    </div>
    <div v-if="form.api_url" class="auto-info">
      <span class="auto-label">{{ tr('sources.autoDetect') }}:</span>
      <code>{{ autoKey || tr('sources.enterValidUrl') }}</code>
    </div>
    <div class="form-group" style="display:flex;align-items:center;gap:8px">
      <label style="display:flex;align-items:center;gap:6px;cursor:pointer">
        <input type="checkbox" v-model="form.enabled" style="width:auto" />
        <span>{{ tr('sources.enableThisSource') }}</span>
      </label>
    </div>
    <div class="form-group">
      <label>{{ tr('sources.displayName') }} <span class="optional">{{ tr('sources.optional') }}</span></label>
      <input v-model="form.name" :placeholder="autoKey || tr('sources.autoUseSourceKey')" />
    </div>
    <button class="toggle-advanced" @click="showAdvanced = !showAdvanced">
      <span>{{ showAdvanced ? '▾' : '▸' }}</span>
      <span>{{ tr('sources.advancedOptions') }}</span>
    </button>
    <div v-if="showAdvanced" class="form-group">
      <label>{{ tr('sources.perPageLabel') }} <span class="optional">{{ tr('sources.perPageHint') }}</span></label>
      <input type="number" min="0" max="500" v-model.number="form.collect_limit" placeholder="50" />
    </div>
    <div v-if="showAdvanced" class="form-group">
      <label>{{ tr('sources.defaultHoursLabel') }}<span class="optional">{{ tr('sources.defaultHoursHint') }}</span></label>
      <input type="number" min="0" max="8760" v-model.number="form.collect_hours" placeholder="24" />
    </div>
    <div v-if="showAdvanced && adapterChoices.length > 1" class="form-group">
      <label>{{ tr('sources.adapterLabel') }} <span class="optional">{{ tr('sources.adapterHint') }}</span></label>
      <label v-for="opt in adapterChoices" :key="opt.value" class="adapter-option">
        <input type="radio" name="source-adapter" :value="opt.value" v-model="form.adapter" />
        <span>{{ opt.label }}</span>
      </label>
    </div>
    <template #footer>
      <Button variant="secondary" size="md" :disabled="saving" @click="emit('update:modelValue', false)">{{ tr('common.cancel') }}</Button>
      <Button variant="primary" size="md" :loading="saving" :disabled="!form.api_url.trim()" @click="save">{{ tr('common.save') }}</Button>
    </template>
  </Modal>
</template>

<style scoped>

/* Modal.vue 把内容 Teleport 到 body 下，页面的 scoped 选择器选不到这里，
   所以弹窗自己的文案/表单样式都留在本组件。 */
.form-group { @apply cczj-mb-7; }
.form-group label { @apply cczj-block cczj-text-sm cczj-text-secondary cczj-mb-3 cczj-font-medium; }
.form-group input {
  @apply cczj-w-full cczj-px-7-py-5; border-radius: 10px;
  @apply cczj-border; background: var(--bg-input);
  @apply cczj-text-primary cczj-text-13 cczj-outline-none cczj-transition-fast; box-sizing: border-box;
}
.form-group input:focus { @apply cczj-border-primary; box-shadow: 0 0 0 3px var(--accent-alpha-10); }
.form-group input::placeholder { @apply cczj-text-muted; }
.required { @apply cczj-text-danger; }
.optional { @apply cczj-text-muted; font-weight: normal; }
.adapter-option { @apply cczj-flex cczj-items-center cczj-gap-4 cczj-mb-2 cczj-text-13 cczj-text-primary cczj-cursor-pointer; }
.adapter-option input { width: auto; padding: 0; }
.adapter-option span { @apply cczj-overflow-hidden; text-overflow: ellipsis; @apply cczj-whitespace-nowrap; }
.auto-info {
  @apply cczj-flex cczj-items-center cczj-gap-4 cczj-text-sm cczj-text-accent;
  padding: 10px 12px; background: var(--accent-alpha-10);
  @apply cczj-rounded-md cczj-mb-7;
}
.auto-info code { @apply cczj-font-semibold; font-family: 'SF Mono', Consolas, monospace; }
.toggle-advanced {
  @apply cczj-inline-flex cczj-items-center cczj-gap-3;
  background: transparent; border: none;
  @apply cczj-text-muted cczj-cursor-pointer cczj-text-sm; padding: 6px 0; @apply cczj-mb-4;
  transition: color 0.15s ease;
}
.toggle-advanced:hover { @apply cczj-text-accent; }

</style>
