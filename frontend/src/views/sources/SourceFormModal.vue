<script setup lang="ts">
import VideoRuleEditor from './VideoRuleEditor.vue'
import {parseRule,template,sourceCapabilities} from './videoRules'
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
import { Button, Modal, NumberField, Select, ToggleSwitch } from '../../components/ui'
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
const custom = ref(template())
const validPairs=ref(true)
const ADAPTER_RULE = 'custom_json'

const form = ref({ name: '', api_url: '', collect_limit: 0, collect_hours: 0, enabled: true, adapter: ADAPTER_BUILTIN })
const showAdvanced = ref(false)
const saving = ref(false)
let pendingCreateKey = ''
/** 打开编辑弹窗时库里的 strategy_config，用于判断这次保存是否真的要动策略列。 */
const storedStrategy = ref('')

const adapterChoices = computed(() => {
  const list: { value: string; label: string }[] = [{ value: ADAPTER_BUILTIN, label: tr('sources.adapterBuiltin') }]
  list.push({value:ADAPTER_RULE,label:tr('rules.title')})
  if (adapterOfStored(storedStrategy.value) === ADAPTER_KEEP) list.push({ value: ADAPTER_KEEP, label: tr('sources.adapterCustom') })
  for (const { packId, packName, adapter } of pluginStore.sourceAdapters) {
    const name = pluginStore.localized(adapter.name) || adapter.id
    list.push({ value: `${packId}/${adapter.id}`, label: packName ? `${packName} · ${name}` : name })
  }
  return list
})

const autoKey = computed(() => extractDomainKey(form.value.api_url))

function strategyOfChoice(value: string): string | null {
  if (value === ADAPTER_RULE) return custom.value
  if (value === ADAPTER_BUILTIN) return ''
  const hit = pluginStore.sourceAdapters.find(o => `${o.packId}/${o.adapter.id}` === value)
  return hit ? pluginStore.strategyText(hit.adapter) : null
}

function adapterOfStored(stored?: string): string {
  const text = (stored || '').trim()
  if (!text) return ADAPTER_BUILTIN
  if (parseRule(text)) return ADAPTER_RULE
  const hit = pluginStore.sourceAdapters.find(o => pluginStore.strategyText(o.adapter) === text)
  return hit ? `${hit.packId}/${hit.adapter.id}` : ADAPTER_KEEP
}

watch([() => props.modelValue, () => props.source], ([open, source]) => {
  if (!open) return
  pendingCreateKey = ''
  validPairs.value=true
  custom.value=parseRule(source?.strategy_config) ? source!.strategy_config! : template()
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
    showAdvanced.value = !!(source.collect_limit && source.collect_limit!==50 || source.collect_hours)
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
  if(form.value.adapter===ADAPTER_RULE&&(!validPairs.value||!parseRule(custom.value))){
    errorStore.warn(tr('sources.saveFailed'),tr('rules.invalid'));return
  }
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
    :width="form.adapter===ADAPTER_RULE?'720px':'520px'"
    :show-footer="true"
    :closable="!saving"
    :mask-closable="!saving"
    @update:model-value="(v: boolean) => !v && emit('update:modelValue', false)"
  >
    <div class="form-group">
      <label for="source-api-url">{{ tr('sources.url') }} <span class="required">*</span></label>
      <input id="source-api-url" v-model="form.api_url" :placeholder="tr('sources.apiUrlPlaceholder')" />
    </div>
    <div v-if="form.api_url" class="auto-info">
      <span class="auto-label">{{ tr('sources.autoDetect') }}:</span>
      <code>{{ autoKey || tr('sources.enterValidUrl') }}</code>
    </div>
    <div class="source-basics cczj-grid cczj-gap-6 cczj-mb-7">
      <label class="cczj-grid cczj-gap-3 cczj-text-sm cczj-min-w-0">{{ tr('sources.displayName') }}
        <input v-model="form.name" :placeholder="autoKey || tr('sources.autoUseSourceKey')" />
      </label>
      <div class="cczj-grid cczj-gap-3 cczj-text-sm cczj-min-w-0">
        {{tr('sources.adapterLabel')}}
        <Select :model-value="form.adapter" :options="adapterChoices" :ariaLabel="tr('sources.adapterLabel')" @update:model-value="form.adapter=String($event)" />
      </div>
    </div>
    <div class="cczj-flex cczj-items-center cczj-flex-wrap cczj-justify-between cczj-gap-4 cczj-mb-4">
      <div class="cczj-flex cczj-items-center cczj-gap-4 cczj-text-sm">
        <ToggleSwitch v-model="form.enabled" :ariaLabel="tr('sources.enableThisSource')"/>{{tr('sources.enableThisSource')}}
      </div>
      <Button variant="text" size="sm" :aria-expanded="showAdvanced" @click="showAdvanced=!showAdvanced">{{tr('sources.advancedOptions')}} {{showAdvanced?'−':'+'}}</Button>
    </div>
    <div v-if="showAdvanced" class="source-basics cczj-grid cczj-gap-6 cczj-mb-7">
      <div class="cczj-grid cczj-gap-3 cczj-text-sm">
        {{tr('sources.perPageLabel')}}
        <NumberField v-model="form.collect_limit" :max="500" :ariaLabel="tr('sources.perPageLabel')"/>
        <small class="cczj-text-muted">{{tr('sources.perPageHint')}}</small>
      </div>
      <div v-if="form.adapter!==ADAPTER_RULE || sourceCapabilities(custom).incremental" class="cczj-grid cczj-gap-3 cczj-text-sm">
        {{tr('sources.defaultHoursLabel')}}
        <NumberField v-model="form.collect_hours" :max="8760" :ariaLabel="tr('sources.defaultHoursLabel')"/>
        <small class="cczj-text-muted">{{tr('sources.defaultHoursHint')}}</small>
      </div>
    </div>
    <VideoRuleEditor v-if="props.modelValue && form.adapter===ADAPTER_RULE" @base="form.api_url=$event" @valid="validPairs=$event" v-model="custom" :base="form.api_url" :original="storedStrategy" :opened="props.modelValue" />
    <template #footer>
      <Button variant="secondary" size="md" :disabled="saving" @click="emit('update:modelValue', false)">{{ tr('common.cancel') }}</Button>
      <Button variant="primary" size="md" :loading="saving" :disabled="!form.api_url.trim() || (form.adapter===ADAPTER_RULE && !validPairs)" @click="save">{{ tr('common.save') }}</Button>
    </template>
  </Modal>
</template>

<style scoped>

/* Modal.vue 把内容 Teleport 到 body 下，页面的 scoped 选择器选不到这里，
   所以弹窗自己的文案/表单样式都留在本组件。 */
.form-group { @apply cczj-mb-7; }
.form-group label { @apply cczj-block cczj-text-sm cczj-text-secondary cczj-mb-3 cczj-font-medium; }
:is(.form-group > input,.source-basics > label > input) {
  @apply cczj-w-full cczj-px-7-py-5; border-radius: 10px;
  @apply cczj-border; background: var(--bg-input);
  @apply cczj-text-primary cczj-text-13 cczj-outline-none cczj-transition-fast; box-sizing: border-box;
}
:is(.form-group > input,.source-basics > label > input):focus { @apply cczj-border-primary; box-shadow: 0 0 0 3px var(--accent-alpha-10); }
:is(.form-group > input,.source-basics > label > input)::placeholder { @apply cczj-text-muted; }
.required { @apply cczj-text-danger; }
.optional { @apply cczj-text-muted; font-weight: normal; }
.source-basics { grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr)); }
.auto-info {
  @apply cczj-flex cczj-items-center cczj-gap-4 cczj-text-sm cczj-text-accent;
  padding: 10px 12px; background: var(--accent-alpha-10);
  @apply cczj-rounded-md cczj-mb-7;
}
.auto-info code { @apply cczj-font-semibold; font-family: 'SF Mono', Consolas, monospace; }
</style>
