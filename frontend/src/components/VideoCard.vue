<script lang="ts">
// Share observers by viewport margin, rather than allocating one per card.
// Desktop keeps its existing window-based fade boundary. Mobile preparation
// below shares the image observer rooted in the preview's own scroll host.
const visibleHandlers = new WeakMap<Element, () => void>()
const sharedObservers: Array<IntersectionObserver | undefined> = [undefined, undefined]

function getSharedObserver(preload: boolean): IntersectionObserver {
  const index = preload ? 1 : 0
  if (!sharedObservers[index]) {
    sharedObservers[index] = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return
          const handler = visibleHandlers.get(entry.target)
          if (handler) handler()
          unobserveVisibility(entry.target)
        })
      },
      { threshold: 0.08, rootMargin: preload ? '240px' : '0px' }
    )
  }
  return sharedObservers[index]!
}

function observeVisibility(el: Element, onVisible: () => void, preload: boolean) {
  visibleHandlers.set(el, onVisible)
  getSharedObserver(preload).observe(el)
}

function unobserveVisibility(el: Element) {
  visibleHandlers.delete(el)
  sharedObservers.forEach(observer=>observer?.unobserve(el))
}
</script>

<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, useAttrs, watch } from 'vue'
import { Tag } from './ui'
import RemoteImage from './RemoteImage.vue'
import { presentationProfile } from '../platform/presentation'
import { useViewActivity } from '../composables/useViewActivity'
import { isAndroidRuntime } from '../api/runtime'
import { observeViewportVisibility } from '../utils/imageVisibility'

defineProps<{
  video: { vod_pic?: string; vod_name?: string; vod_remarks?: string; type_name?: string }
  inCatalog?: boolean
  catalogLabel?: string
  posterThumbnail?: boolean
  /** 合并曲库用：同一部片在几个源里有货。空串表示不显示。 */
  sourceLabel?: string
}>()

// @click 是父级网格透传到根 div 上的：鼠标用户点得动，键盘用户既聚焦不到也按不动。
// 只有真的挂了点击行为才补 button 语义，纯展示的卡片保持原样。
type ClickHandler = (event: Event) => void
const attrs = useAttrs()
const clickHandler = computed<ClickHandler | ClickHandler[] | undefined>(() => attrs.onClick as ClickHandler | ClickHandler[] | undefined)
const clickable = computed(() => clickHandler.value !== undefined)

function onCardKeydown(event: KeyboardEvent) {
  if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return
  const handler = clickHandler.value
  if (!handler) return
  // 空格默认会把整个网格滚下去，必须在这里吃掉。
  event.preventDefault()
  if (Array.isArray(handler)) handler.forEach((fn) => fn(event))
  else handler(event)
}

const cardEl = ref<HTMLDivElement>()
const visible = ref(false)
const profile = presentationProfile()
const mobile = profile.ui === 'mobile'
const android = isAndroidRuntime()
const active = useViewActivity()
let stopPreparing: (() => void) | undefined
// Preserve the poster's aspect-ratio and text layout while keeping offscreen
// mobile cards free of image, badge and overlay subtrees until near the viewport.
const mediaVisible = computed(() => !mobile || visible.value)

function prepareMedia(): void {
  stopPreparing?.(); stopPreparing = undefined
  if(!active.value){if(cardEl.value)unobserveVisibility(cardEl.value);return}
  if(mobile){
    if(!active.value||!cardEl.value)return
    // The preview's scroll host stays in its own geometry while the whole
    // scene is translated offscreen. Prepare both badges and images there.
    stopPreparing = observeViewportVisibility(cardEl.value, near => {
      if (active.value && (near || android)) visible.value = near
    }, cardEl.value.closest('.cczj-mobile-route-scene .main-content'), '320px')
    return
  }
  if (visible.value) return
  if (!('IntersectionObserver' in window)) {
    visible.value = true
    return
  }
  if (cardEl.value) observeVisibility(cardEl.value, () => { visible.value = true }, mobile)
}
onMounted(prepareMedia)
watch(active,prepareMedia,{flush:'post'})

onBeforeUnmount(() => {
  stopPreparing?.()
  if (cardEl.value) unobserveVisibility(cardEl.value)
})
</script>

<template>
  <div
    ref="cardEl"
    class="video-card cczj-bg-card cczj-rounded-lg cczj-overflow-hidden cczj-cursor-pointer cczj-border cczj-flex cczj-flex-col"
    :class="{ visible: mobile || visible }"
    :role="clickable ? 'button' : undefined"
    :tabindex="clickable ? 0 : undefined"
    @keydown="onCardKeydown"
  >
    <div class="poster-wrap cczj-relative cczj-bg-secondary cczj-overflow-hidden">
      <RemoteImage v-if="video.vod_pic && mediaVisible" :src="video.vod_pic" :alt="video.vod_name" :loading="mobile ? 'eager' : 'lazy'" :poster-thumbnail="android || (posterThumbnail && profile.host === 'native-desktop')" class="cczj-w-full cczj-h-full cczj-block" />
      <div v-else-if="!video.vod_pic" class="poster-placeholder cczj-w-full cczj-h-full cczj-flex cczj-items-center cczj-justify-center cczj-text-muted cczj-opacity-40">
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M10 9l5 3-5 3V9z" fill="currentColor" />
        </svg>
      </div>
      <Tag v-if="mediaVisible && video.vod_remarks" size="sm" class="poster-badge cczj-absolute">{{ video.vod_remarks }}</Tag>
      <div v-if="mediaVisible && inCatalog" class="catalog-badge cczj-absolute">
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3">
          <path d="M5 13l4 4L19 7" />
        </svg>
        <span>{{ catalogLabel }}</span>
      </div>
      <div v-if="mediaVisible" class="overlay cczj-absolute cczj-inset-0 cczj-flex cczj-items-center cczj-justify-center cczj-opacity-0 cczj-transition-fast">
        <div class="play-btn cczj-rounded-full cczj-bg-accent cczj-flex cczj-items-center cczj-justify-center">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
            <path d="M5 3l14 9-14 9V3z" />
          </svg>
        </div>
      </div>
    </div>
    <div class="info cczj-flex-1 cczj-flex cczj-flex-col cczj-gap-2">
      <h4 class="title cczj-truncate cczj-font-semibold cczj-text-primary" :title="video.vod_name">{{ video.vod_name }}</h4>
      <slot name="meta">
        <div v-if="video.type_name" class="sub cczj-truncate cczj-text-13 cczj-text-muted">{{ video.type_name }}</div>
        <div v-if="sourceLabel" class="sub cczj-truncate cczj-text-13 cczj-text-accent">{{ sourceLabel }}</div>
      </slot>
    </div>
  </div>
</template>

<style scoped>
.video-card {
  transition: transform 0.25s cubic-bezier(0.4, 0, 0.2, 1),
              box-shadow 0.25s cubic-bezier(0.4, 0, 0.2, 1),
              border-color var(--cczj-motion-fast);
  contain: layout style;
}

.video-card.visible {
  @apply cczj-opacity-100;
}

@media (hover:hover) and (pointer:fine) {
.video-card:hover {
  transform: translateY(-6px) scale(1.02);
  @apply cczj-shadow cczj-border-primary;
}
}

/* 键盘可达：卡片是点进去详情页的入口，聚焦必须看得见。
   只写 :focus-visible，鼠标点卡片时不会闪出描边。 */
.video-card:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.poster-wrap {
  aspect-ratio: 2/3;
  /* The fixed poster geometry survives when offscreen media layout is skipped. */
  content-visibility: auto;
}

.poster-wrap > img {
  @apply cczj-object-cover;
  transition: transform 0.4s cubic-bezier(0.4, 0, 0.2, 1);
}

@media (hover:hover) and (pointer:fine) {
.video-card:hover .poster-wrap > img {
  transform: scale(1.08);
}
}

.poster-badge {
  top: 10px;
  right: 10px;
  z-index: 2;
  background: var(--accent) !important;
  border-color: var(--accent) !important;
  color: var(--accent-contrast) !important;
  box-shadow: 0 2px 10px var(--accent-alpha-35);
}

.overlay {
  background: linear-gradient(to top, rgba(0, 0, 0, 0.7) 0%, transparent 50%);
  z-index: 1;
}

/* 目录命中态：放在海报左下角，避开右上角的更新状态角标 */
.catalog-badge {
  @apply cczj-left-2;
  bottom: 8px;
  z-index: 3;
  padding: 2px 7px;
  border-radius: var(--radius-sm);
  background: var(--success);
  color: var(--success-contrast);
  @apply cczj-text-11 cczj-font-semibold cczj-flex cczj-items-center;
  gap: 3px;
  box-shadow: 0 2px 8px var(--success-alpha-10);
}

@media (hover:hover) and (pointer:fine) {
.video-card:hover .overlay {
  @apply cczj-opacity-100;
}
}

.play-btn {
  width: 52px;
  height: 52px;
  color: var(--accent-contrast);
  box-shadow: 0 6px 20px var(--accent-alpha-35);
  transform: scale(0.9);
  transition: transform 0.25s cubic-bezier(0.4, 0, 0.2, 1);
}

@media (hover:hover) and (pointer:fine) {
.video-card:hover .play-btn {
  transform: scale(1);
}
}

.info {
  padding: 12px 14px 14px;
}

.title {
  font-size: calc(15rem / 14);
  line-height: 1.4;
  margin: 0;
  transition: color 0.15s ease;
}

@media (hover:hover) and (pointer:fine) {
.video-card:hover .title {
  @apply cczj-text-accent-readable;
}
}

.sub {
  margin: 0;
}
</style>
