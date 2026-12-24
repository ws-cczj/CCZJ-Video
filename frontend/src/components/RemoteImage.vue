<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { ComponentPublicInstance } from 'vue'
import { resolveProxiedImageUrl } from '../utils/imageProxy'
import imageNotFound from '../assets/images/image_notfound.png'
import { useMotionStore } from '../stores/motion'
import { useViewActivity, windowForeground, routeVisualMotionKey } from '../composables/useViewActivity'
import { isAndroidRuntime } from '../api/runtime'
import { observeViewportVisibility, whenImageNearViewport } from '../utils/imageVisibility'
import { deferImageRelease } from '../utils/imageRelease'

// Keep an unloaded slot a decoded transparent image. Removing src creates
// Chromium's broken-image/alt-text shadow layout for every offscreen poster.
const emptyImage = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

defineOptions({ inheritAttrs: false })

interface Props {
  src?: string | null
  alt?: string
  fallback?: string
  loading?: 'lazy' | 'eager'
  animate?: boolean
  posterThumbnail?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  src: '',
  alt: '',
  fallback: imageNotFound,
  loading: 'eager',
  animate: false,
})

const motion = useMotionStore()

const resolvedSrc = ref('')
const imageEl = shallowRef<HTMLImageElement | null>(null)
const active = useViewActivity()
const routeMoving = inject(routeVisualMotionKey, undefined)
const android = isAndroidRuntime()
let imageRequest: AbortController | undefined
let stopObserving: (() => void) | null = null
let disposed = false
let resolving = false
let cancelRelease: (() => void) | null = null
let lastResolvedInput = ''
let lastShownInput: string | null = null
let usingPosterThumbnail = false
const animateImage = ref(props.animate && !routeMoving?.value)
watch(() => routeMoving?.value, moving => {
  if (moving) animateImage.value = false
}, {flush:'sync'})
/**
 * 这一格处在哪个阶段。'hidden' 是「还没有图亮着」，'dip' 是「旧图正在淡出」，
 * 'shown' 是「有图并且淡进过了」。用它而不是一个布尔，是因为第一张图不该淡出——
 * 那时淡的是空气，只会白等一次时长。
 */
const phase = ref<'hidden' | 'dip' | 'shown'>('hidden')
/**
 * src 已经换了、但手上这张还是上一张：resolveImage 在等代理回话，或者正卡在淡出里。
 * 这一段 phase 仍是 'shown'（旧图还亮着），所以只看 phase / 只看 opacity 都认不出来——
 * 轮播交棒的闸门要的正是"新图落好了没"，光看屏幕看不出来。
 *
 * 代理请求未返回时，旧图的 load 不能把闸门提前放开。隐藏或卸载会递增请求号，
 * 取消淡出与观察，晚返回的结果也不能重新填入已经释放的图片节点。
 */
const settling = ref(false)
const requestToken = ref(0)
let dipTimer: number | null = null

/** 交棒闸门问的就是这一格：新图解完码并且淡进来了，才算可以往台前滑。 */
defineExpose({
  ready: computed(() => phase.value === 'shown' && !settling.value),
})

// 淡入淡出走 animation 而不是 transition：transition 是一条整体属性，写进 style 会把
// 调用方给图片自己的过渡（比如 VideoCard 的悬停放大）整条顶掉。animation 没人占用，
// 时长取自令牌，所以「关闭动画」时它自己就退成 1ms 的直切。
// An empty fallback reveals the parent's cover artwork. Keep the lazy-image
// node for observation, but do not paint its native broken-image indicator.
const imageClass = computed(() => (resolvedSrc.value && phase.value === 'shown' && animateImage.value ? 'cczj-image-in' : phase.value === 'dip' ? 'cczj-image-out' : ''))
const imageStyle = computed(() => ({ opacity: resolvedSrc.value && phase.value === 'shown' ? '1' : '0' }))

function clearDip(): void {
  if (dipTimer !== null) {
    clearTimeout(dipTimer)
    dipTimer = null
  }
}

/**
 * 换一张图。旧图先淡出，等它真到了全透明才把 src 换掉，新图解完码（@load）再淡进来——
 * 中间那一帧空档由格子自己的底色接着，所以看到的是溶解而不是一跳。
 * 动画关掉、或手上没有亮着的旧图时，跳过淡出直接换源，淡进来那一段照旧。
 */
function show(next: string): void {
  clearDip()
  if (!next) {
    releaseSource()
    settling.value = false
    return
  }
  if (next === resolvedSrc.value) {
    if (phase.value === 'dip') phase.value = 'hidden'
    onImageLoad()
    return
  }
  const dip = animateImage.value ? motion.dipMs() : 0
  if (dip <= 0 || phase.value !== 'shown') {
    phase.value = 'hidden'
    resolvedSrc.value = next
    return
  }
  phase.value = 'dip'
  dipTimer = window.setTimeout(() => {
    dipTimer = null
    resolvedSrc.value = next
    phase.value = 'hidden'
  }, dip)
}

function resolveImage(rawSrc: string | null | undefined, original = false): void {
  imageRequest?.abort()
  imageRequest = undefined
  const token = ++requestToken.value
  const source = String(rawSrc || '').trim()
  settling.value = true
  resolving = true
  function commit(nextSrc: string, thumbnail = false): void {
    if (token !== requestToken.value || !active.value || disposed) return
    resolving = false
    lastResolvedInput = source
    usingPosterThumbnail = thumbnail
    animateImage.value = props.animate && !routeMoving?.value && lastShownInput !== source
    show(nextSrc || props.fallback)
  }

  const remote = /^https?:\/\//i.test(source)
  if (remote && props.posterThumbnail && !original) {
    commit(`/__cczj/poster-card?${new URLSearchParams({u:source})}`, true)
    return
  }
  const owner = remote ? new AbortController() : undefined
  imageRequest = owner
  const next = remote ? resolveProxiedImageUrl(source, owner?.signal) : source
  if (typeof next === 'string') {
    imageRequest = undefined
    commit(next)
  } else void next.then(url => {
    if (imageRequest === owner) imageRequest = undefined
    commit(url)
  })
}

function onImageLoad(): void {
  if (!active.value || disposed || resolving || !resolvedSrc.value || phase.value === 'dip' || lastResolvedInput !== String(props.src || '').trim()) return
  const el = imageEl.value
  const expected = resolvedSrc.value.startsWith('data:') ? resolvedSrc.value : new URL(resolvedSrc.value, document.baseURI).href
  if (!el || el.currentSrc !== expected || !el.complete || el.naturalWidth === 0) return
  lastShownInput = lastResolvedInput
  phase.value = 'shown'
  settling.value = false
}

function onImageAnimationEnd(event: AnimationEvent): void {
  // Final opacity already lives in imageStyle. Remove the completed animation
  // so forwards fill does not retain an opacity-animation layer on every poster.
  // Vue appends the scoped-style ID to keyframe names in production.
  if ((event.animationName === 'cczj-image-fade-in' || event.animationName.startsWith('cczj-image-fade-in-')) && phase.value === 'shown' && !settling.value) animateImage.value = false
}

function onImageError(): void {
  if (!active.value || disposed || resolving || !resolvedSrc.value) return
  if (usingPosterThumbnail && lastResolvedInput === String(props.src || '').trim()) {
    resolveImage(props.src, true)
    return
  }
  if (resolvedSrc.value !== props.fallback) {
    show(props.fallback)
    return
  }
  // 连兜底图都上不了屏也得把这一格亮起来，否则它永远停在透明状态。
  phase.value = 'shown'
  settling.value = false
}

/**
 * 这一格靠 @load 才亮起来，所以「load 早就跑完了」必须能自己发现：图片已经解码完成
 * （complete + 有实际宽度）就直接当它亮着，否则它会永远停在透明状态等一次不会来的事件。
 */
function onImgEl(el: Element | ComponentPublicInstance | null): void {
  imageEl.value = el instanceof HTMLImageElement ? el : null
  onImageLoad()
}

function releaseSource(): void {
  resolvedSrc.value = ''
  usingPosterThumbnail = false
  phase.value = 'hidden'
}
function stopImageRead(): void {
  requestToken.value++
  imageRequest?.abort()
  imageRequest = undefined
  resolving = false
  clearDip()
}

function scheduleImage(): void {
  stopObserving?.()
  stopObserving = null
  stopImageRead()
  settling.value = true
  if (!active.value || disposed) {
    resolving = false
    if (!windowForeground.value || disposed || !resolvedSrc.value || phase.value !== 'shown') {
      cancelRelease?.()
      cancelRelease = null
      releaseSource()
    } else if (!cancelRelease) {
      cancelRelease = deferImageRelease(() => {
        cancelRelease = null
        if (!active.value) releaseSource()
      })
    }
    return
  }
  cancelRelease?.()
  cancelRelease = null
  const matches = () => resolvedSrc.value && phase.value === 'shown' && lastResolvedInput === String(props.src || '').trim()
  if (android && props.loading === 'lazy' && props.posterThumbnail && imageEl.value) {
    stopObserving = observeViewportVisibility(imageEl.value, near => {
      if (disposed || !active.value) return
      if (!near) { stopImageRead(); releaseSource(); return }
      if (matches()) { settling.value = false; return }
      resolveImage(props.src)
    }, imageEl.value.closest('.cczj-mobile-shared-backdrop .cczj-mobile-route-scene .main-content'), '320px')
    return
  }
  if (matches()) {
    animateImage.value = false
    settling.value = false
    return
  }
  if (props.loading === 'lazy') {
    // A tab preview is translated outside the window and clipped by the route
    // viewport. Observe its own scroll host so its first screen can prepare
    // before the finger reveals it. Hidden scenes still unsubscribe above.
    if (imageEl.value) stopObserving = whenImageNearViewport(imageEl.value, () => {
      stopObserving = null
      if (active.value && !disposed) resolveImage(props.src)
    }, imageEl.value.closest('.cczj-mobile-shared-backdrop .cczj-mobile-route-scene .main-content'))
  } else resolveImage(props.src)
}
watch([active, () => props.src, () => props.loading, () => props.posterThumbnail], scheduleImage, { immediate: true })
watch(windowForeground, visible => {
  if (!visible && cancelRelease) { cancelRelease(); cancelRelease = null; releaseSource() }
})
onMounted(() => { if (props.loading === 'lazy') scheduleImage() })
onBeforeUnmount(() => { disposed = true; scheduleImage() })
</script>

<template>
  <img
    v-bind="$attrs"
    :ref="onImgEl"
    :src="resolvedSrc || emptyImage"
    decoding="async"
    :alt="alt"
    :class="imageClass"
    :style="imageStyle"
    @load="onImageLoad"
    @error="onImageError"
    @animationend="onImageAnimationEnd"
  />
</template>

<style scoped>
@keyframes cczj-image-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes cczj-image-fade-out {
  from { opacity: 1; }
  to { opacity: 0; }
}

/* forwards 让动画停在末值：淡出之后新图还没解完码，这一格得一直是灭的。 */
img.cczj-image-in {
  animation: cczj-image-fade-in var(--cczj-motion-normal) var(--cczj-motion-ease-enter) forwards;
}
img.cczj-image-out {
  animation: cczj-image-fade-out var(--cczj-motion-fast) var(--cczj-motion-ease-exit) forwards;
}
</style>
