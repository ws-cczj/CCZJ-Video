<script setup lang="ts">
import { computed, useAttrs } from 'vue'

const props = defineProps<{
  /** 按钮变体 */
  variant?: 'primary' | 'secondary' | 'success' | 'warning' | 'danger' | 'info' | 'ghost' | 'text' | 'overlay'
  /** 按钮尺寸 */
  size?: 'sm' | 'md' | 'lg'
  /** 是否为图标按钮（正方形） */
  icon?: boolean
  /** 是否禁用 */
  disabled?: boolean
  /** 是否加载中 */
  loading?: boolean
  /** 是否块级按钮 */
  block?: boolean
  /** 图标按钮的无障碍名称；同时保留 title 作为可见提示。 */
  ariaLabel?: string
}>()

const attrs = useAttrs()
const accessibleLabel = computed(() => props.ariaLabel
  || (typeof attrs['aria-label'] === 'string' ? attrs['aria-label'] : undefined)
  || (typeof attrs.title === 'string' ? attrs.title : undefined))
</script>

<template>
  <button
    class="ui-btn cczj-inline-flex cczj-items-center cczj-justify-center cczj-gap-3"
    :class="[
      `ui-btn--${variant || 'secondary'}`,
      `ui-btn--${size || 'md'}`,
      {
        'ui-btn--icon': icon,
        'ui-btn--block': block,
        'ui-btn--disabled': disabled,
        'ui-btn--loading': loading,
      },
    ]"
    :disabled="disabled || loading"
    :aria-busy="loading"
    :aria-label="accessibleLabel"
  >
    <!-- 内容始终留在原位，spinner 盖在正中：见下面 .ui-btn--loading 那段。 -->
    <span class="ui-btn__content cczj-inline-flex cczj-items-center cczj-gap-3"><slot /></span>
    <span v-if="loading" class="ui-btn__spinner"></span>
  </button>
</template>

<style scoped>
/* ========== Button Base ========== */
.ui-btn {
  border: 1px solid transparent;
  @apply cczj-rounded-sm cczj-font-semibold cczj-leading-none cczj-whitespace-nowrap;
  transition: background-color var(--transition-fast), border-color var(--transition-fast), color var(--transition-fast), box-shadow var(--transition-fast), transform var(--transition-fast), opacity var(--transition-fast);
  font-family: inherit;
  user-select: none;
  -webkit-user-select: none;
  @apply cczj-no-underline cczj-cursor-pointer;
  touch-action: manipulation;
}
.ui-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* ========== Size ========== */
.ui-btn--sm  { --cczj-control-height: var(--cczj-mobile-control-sm, 36px); padding: 5px 12px; @apply cczj-text-sm; border-radius: 3px; }
.ui-btn--md  { --cczj-control-height: var(--cczj-mobile-control-md, 44px); @apply cczj-px-8-py-4 cczj-text-13; }
.ui-btn--lg  { --cczj-control-height: var(--cczj-mobile-control-lg, 48px); padding: 10px 22px; @apply cczj-text-base; }

.ui-btn--icon.ui-btn--sm  { padding: 5px; width: 28px; height: 28px; }
.ui-btn--icon.ui-btn--md  { padding: 7px; width: 34px; height: 34px; }
.ui-btn--icon.ui-btn--lg  { padding: 9px; width: 40px; height: 40px; }

/* ========== Variant: Primary ========== */
.ui-btn--primary {
  background: var(--btn-solid);
  color: var(--btn-solid-text);
  border-color: var(--btn-solid);
  box-shadow: 0 2px 8px var(--btn-solid-alpha-20);
}
@media (hover:hover) and (pointer:fine) {
.ui-btn--primary:hover {
  background: var(--btn-solid-hover);
  border-color: var(--btn-solid-hover);
  transform: translateY(-1px);
  box-shadow: 0 4px 12px var(--btn-solid-alpha-35);
}
}
.ui-btn--primary:active {
  transform: translateY(0);
  box-shadow: 0 1px 4px var(--btn-solid-alpha-20);
}

/* ========== Variant: Secondary ========== */
.ui-btn--secondary {
  background: var(--btn-soft,var(--bg-secondary));
  color:var(--btn-soft-text,var(--text-secondary));
  @apply cczj-border-gray-300;
}
@media (hover:hover) and (pointer:fine) {
.ui-btn--secondary:hover {
  background: var(--bg-hover);
  @apply cczj-text-primary cczj-border-primary;
}
}
.ui-btn--secondary:active { @apply cczj-bg-border; }

/* ========== Semantic variants ========== */
.ui-btn--success,
.ui-btn--warning,
.ui-btn--info {
  color: var(--semantic-contrast);
  background: var(--semantic-color);
  border-color: var(--semantic-color);
  box-shadow: 0 2px 8px var(--semantic-alpha);
}
.ui-btn--success {
  --semantic-color: var(--success);
  --semantic-contrast: var(--success-contrast);
  --semantic-alpha: var(--success-alpha-10);
}
@media (hover:hover) and (pointer:fine) {
.ui-btn--success:hover { --semantic-color: var(--success-hover); transform: translateY(-1px); }
}
.ui-btn--warning {
  --semantic-color: var(--warning);
  --semantic-contrast: var(--warning-contrast);
  --semantic-alpha: var(--warning-alpha-10);
}
@media (hover:hover) and (pointer:fine) {
.ui-btn--warning:hover { --semantic-color: var(--warning-hover); transform: translateY(-1px); }
}
.ui-btn--info {
  --semantic-color: var(--info);
  --semantic-contrast: var(--info-contrast);
  --semantic-alpha: var(--info-alpha-10);
}
@media (hover:hover) and (pointer:fine) {
.ui-btn--info:hover { --semantic-color: var(--info-hover); transform: translateY(-1px); }
}
.ui-btn--success:active,
.ui-btn--warning:active,
.ui-btn--info:active { transform: translateY(0); }

/* ========== Variant: Danger ========== */
.ui-btn--danger {
  background: transparent;
  color:var(--danger-text,var(--danger));
  border-color: var(--danger);
}
@media (hover:hover) and (pointer:fine) {
.ui-btn--danger:hover {
  background: var(--danger);
  color: var(--danger-contrast);
  transform: translateY(-1px);
}
}
.ui-btn--danger:active { transform: translateY(0); opacity: 0.9; }

/* ========== Variant: Ghost ========== */
.ui-btn--ghost {
  background: transparent;
  @apply cczj-text-accent-readable cczj-border-primary;
}
@media (hover:hover) and (pointer:fine) {
.ui-btn--ghost:hover { background: var(--accent-alpha-10); }
}
.ui-btn--ghost:active { background: var(--accent-alpha-20); }

/* ========== Variant: Text ========== */
.ui-btn--text {
  background: transparent;
  @apply cczj-text-secondary;
  border-color: transparent;
}
@media (hover:hover) and (pointer:fine) {
.ui-btn--text:hover {
  background: var(--bg-hover);
  @apply cczj-text-primary;
}
}
.ui-btn--text:active { @apply cczj-text-accent-readable; }

/* ========== Variant: Overlay ========== */
/* 浮动在卡片/图片上方的按钮（如删除、关闭标记）。
 * 不设置 position/overflow，不影响外部 absolute 定位和 stacking context。
 * 背景半透明，hover 时变色。 */
.ui-btn--overlay {
  background: rgba(0, 0, 0, 0.6);
  @apply cczj-text-white;
  border: none;
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
}
@media (hover:hover) and (pointer:fine) {
.ui-btn--overlay:hover {
  background: var(--danger);
  color: var(--danger-contrast);
}
}
.ui-btn--overlay:active {
  background: var(--danger-hover);
}

/* ========== Block / Disabled / Loading ========== */
.ui-btn--block { @apply cczj-w-full; }
.ui-btn--disabled { @apply cczj-opacity-50 cczj-cursor-not-allowed cczj-pointer-events-none; }

/* loading 绝不能把内容换成 spinner：按钮会从七八十字宽塌成 14px，同一排的别的按钮和
   标签跟着重排，用户点一下开关就看见整行抖一下。内容留在原位撑住宽度，spinner 盖在正中。 */
.ui-btn--loading {
  cursor: wait;
  @apply cczj-pointer-events-none cczj-relative;
}
.ui-btn--loading .ui-btn__content {
  visibility: hidden;
}

.ui-btn__spinner {
  @apply cczj-absolute;
  left: 50%;
  top: 50%;
  width: 14px;
  height: 14px;
  margin: -7px 0 0 -7px;
  border: 2px solid currentColor;
  border-top-color: transparent;
  @apply cczj-rounded-50;
  animation: cczj-spin 800ms linear infinite;
}

</style>
