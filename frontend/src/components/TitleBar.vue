<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { tr } from '../locales'
import { Window } from '../api/runtime'
import { WindowIsMax, WindowToggleMax } from '../api/app'
import Icon from './Icon.vue'
import appIcon from '../../../icon.png'
import lantern from '../assets/spring.svg'
import { springIcon } from '../platform/bootAppearance'
import { useThemeStore } from '../stores/theme'
const theme = useThemeStore()
defineProps<{ cinema?: boolean, decorated?: boolean }>()
const isMaximized = ref(false)
let alive = true

async function refreshMaxState(): Promise<void> {
  try {
    const maximized = await WindowIsMax()
    if (!alive) return
    isMaximized.value = maximized
    document.documentElement.dataset.cczjWindowMaximized = String(maximized)
  } catch {
    // 浏览器开发环境下忽略
  }
}

let resizeTimer: number | undefined = undefined
function onResize(): void {
  if (resizeTimer !== undefined) {
    window.clearTimeout(resizeTimer)
  }
  resizeTimer = window.setTimeout(() => {
    refreshMaxState()
  }, 80)
}

onMounted(() => {
  refreshMaxState()
  window.addEventListener('resize', onResize)
})

onBeforeUnmount(() => {
  alive = false
  delete document.documentElement.dataset.cczjWindowMaximized
  window.removeEventListener('resize', onResize)
  if (resizeTimer !== undefined) {
    window.clearTimeout(resizeTimer)
  }
})

function onToggleMax(): void {
  try {
    WindowToggleMax()
  } catch {
    // 忽略
  }
}

function onMinimize(): void {
  try {
    Window.Minimise()
  } catch {
    // 忽略
  }
}

function onQuit(): void {
  try {
    Window.Close()
  } catch {
    // 忽略
  }
}
</script>

<template>
  <!--
    Wails 无边框窗口使用 CSS 自定义属性 `--wails-draggable: drag`
    来标记可拖动区域。本组件：
      · <header> 整体设为 drag，允许拖动
      · 右侧按钮容器显式设为 no-drag，确保按钮点击不被拖拽吞噬
  -->
  <header
    class="titlebar"
    :class="{ 'titlebar-cinema cczj-short-drama-surface': cinema }"
    style="--wails-draggable: drag"
    @dblclick="onToggleMax"
  >
    <div class="titlebar-left" style="--wails-draggable: drag">
      <img class="app-badge" :src="theme.festive?springIcon:appIcon" alt="" width="22" height="22" draggable="false" />
      <span class="app-title">CCZJ Video</span>
    </div>

    <img v-if="decorated" class="lantern-static cczj-absolute cczj-pointer-events-none" :src="lantern" width="25" height="28" alt="" draggable="false" />
    <div @dblclick.stop class="titlebar-controls" style="--wails-draggable: no-drag">
      <button
        class="tb-btn minimize"
        @click="onMinimize"
        :title="tr('common.minimize')"
        :aria-label="tr('common.minimize')"
      >
        <Icon name="minimize" :size="10" />
      </button>
      <button
        class="tb-btn maximize"
        @click="onToggleMax"
        :title="isMaximized ? tr('common.restore') : tr('common.maximize')"
        :aria-label="isMaximized ? tr('common.restore') : tr('common.maximize')"
      >
        <Icon v-if="!isMaximized" name="maximize" :size="10" />
        <svg
          v-else
          class="restore-icon"
          width="10"
          height="10"
          viewBox="0 0 10 10"
          fill="none"
          stroke="currentColor"
          stroke-width="1.2"
          stroke-linejoin="round"
        >
          <rect x="2.5" y="0.5" width="6" height="6" rx="0.5" />
          <rect x="0.5" y="3.5" width="6" height="6" rx="0.5" fill="var(--bg-card)" />
        </svg>
      </button>
      <button
        class="tb-btn close"
        @click="onQuit"
        :title="tr('common.close')"
        :aria-label="tr('common.close')"
      >
        <Icon name="close" :size="10" />
      </button>
    </div>
  </header>
</template>

<style scoped>
.titlebar {
  height: 36px;
  @apply cczj-w-full cczj-flex cczj-items-center cczj-justify-between;
  background: transparent;
  @apply cczj-text-primary;
  border-bottom: 1px solid rgba(127, 127, 127, 0.18);
  -webkit-user-select: none;
  user-select: none;
  transition: background 0.3s ease, border-color 0.3s ease, color 0.3s ease;
  @apply cczj-relative;
  z-index: 1000;
  box-sizing: border-box;
  backdrop-filter: saturate(1.1) blur(4px);
  -webkit-backdrop-filter: saturate(1.1) blur(4px);
}
.titlebar.titlebar-cinema {
  background: var(--cczj-drama-chrome);
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  @apply cczj-transition-none;
}

.titlebar-left {
  @apply cczj-flex cczj-items-center cczj-gap-5;
  padding-left: 14px;
}

.app-badge {
  @apply cczj-flex cczj-items-center cczj-justify-center;
  width: 22px;
  height: 22px;
  object-fit: contain;
  @apply cczj-flex-shrink-0;
}

.app-title {
  @apply cczj-text-sm cczj-font-semibold;
  letter-spacing: 0.3px;
  @apply cczj-text-primary;
  opacity: 0.9;
}

.titlebar-controls {
  @apply cczj-flex cczj-items-stretch cczj-h-full;
}

.tb-btn {
  width: 46px;
  height: 36px;
  border: none;
  background: transparent;
  @apply cczj-text-secondary cczj-cursor-pointer cczj-inline-flex cczj-items-center cczj-justify-center;
  transition: background 0.15s ease, color 0.15s ease, transform 0.1s ease;
  @apply cczj-relative;
}

.tb-btn:hover {
  background: var(--bg-hover);
  @apply cczj-text-primary;
}

.tb-btn:active {
  transform: scale(0.92);
}

.tb-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -3px;
}

.tb-btn.minimize:hover {
  background: var(--btn-min);
  color: var(--btn-min-contrast);
}

.tb-btn.maximize:hover {
  background: var(--btn-hide);
  color: var(--btn-hide-contrast);
}

.tb-btn.close:hover {
  background: var(--btn-close);
  color: var(--btn-close-contrast);
}

.tb-btn.close:active {
  filter: brightness(0.86);
}

.restore-icon {
  @apply cczj-block;
  color: currentColor;
}

@media (prefers-reduced-motion: reduce) {
  .titlebar,
  .tb-btn { @apply cczj-transition-none; }
}
</style>
