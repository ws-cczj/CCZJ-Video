import { useRoute } from 'vue-router'
import { onScopeDispose } from 'vue'
import { primaryTabs } from './routeMotion'

export function useTabSwipe(enabled: () => boolean, presentation: { preview: (path: string, edge: number, width: number) => void; move: (distance: number) => void; settle: (path?: string) => Promise<void> }) {
  const route = useRoute()
  let lastDistance = 0
  let start: { x: number; y: number; width: number; path: string; target: string; locked: boolean; previewed?: boolean; element: Element; scene: Element | null; group: string[]; index: number } | undefined
  let gestureSurface: EventTarget | null = null
  function releaseMove(): void {
    gestureSurface?.removeEventListener('touchmove', touchMove as EventListener)
    gestureSurface = null
  }
  let suppressUntil = 0
  let sampleX = 0, sampleAt = 0, velocity = 0
  let settling = false
  function cancel(): void {
    const wasDragging = start?.locked
    start = undefined
    releaseMove()
    if (wasDragging && !settling) { settling = true; void presentation.settle().finally(() => { settling = false }) }
  }
  function touchStart(event: TouchEvent): void {
    cancel(); suppressUntil = 0; lastDistance = 0
    if (settling || !enabled() || event.touches.length !== 1 || route.query.group) return
    const group = primaryTabs.find(tabs => tabs.includes(route.path))
    if (!group || !(event.target instanceof Element)) return
    const element = event.target
    const navigation = element.closest('nav')?.querySelector('a[href]')
    const scene = navigation ? null : element.closest('[data-route-active="true"]')
    if (!scene && !navigation) return
    if (scene && element.closest('input,textarea,select,[role="slider"],.select-dropdown,.carousel,[data-cczj-no-tab-swipe]')) return
    const touch = event.touches[0]
    if (touch.clientX < 20) return
    start = { x: touch.clientX, y: touch.clientY, width: 0, path: route.fullPath, target: '', locked: false, element, scene, group, index: group.indexOf(route.path) }
    sampleX = touch.clientX; sampleAt = performance.now(); velocity = 0
    // Only a possible tab gesture needs a cancellable listener. Release it as
    // soon as vertical intent wins, so continued scrolling stays on Chromium's
    // compositor instead of waiting for a main-thread touchmove every frame.
    gestureSurface = event.currentTarget
    gestureSurface?.addEventListener('touchmove', touchMove as EventListener, { passive: false })
  }
  function touchMove(event: TouchEvent): void {
    if (!start) return
    if (event.touches.length !== 1 || start.path !== route.fullPath) { cancel(); return }
    const dx = event.touches[0].clientX-start.x, dy = event.touches[0].clientY-start.y
    if (!start.locked && Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) { cancel(); return }
    if (!start.locked && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)*1.5) {
      // Layout is only needed when horizontal intent wins. Taps and vertical
      // scrolling never measure a dialog or the target's scroll ancestors.
      const { element, scene } = start
      start.width = innerWidth
      if (start.x > start.width - 20 || !element.isConnected ||
          scene?.querySelector('[data-cczj-editing="true"]') ||
          Array.from(document.querySelectorAll('[role="dialog"]')).some(el => el.getBoundingClientRect().width > 0)) {
        cancel(); return
      }
      if (scene) {
        for (let node: Element | null = element; node && node !== scene; node = node.parentElement) {
          if (node.scrollWidth > node.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(node).overflowX) && node.scrollHeight <= node.clientHeight + 2) {
            cancel(); return
          }
        }
      }
      start.locked = true
    }
    if (!start.locked) return
    lastDistance = dx
    const now = performance.now(), elapsed = now - sampleAt
    if (elapsed > 0) velocity = (event.touches[0].clientX - sampleX) / elapsed
    sampleX = event.touches[0].clientX; sampleAt = now
    if (event.cancelable) event.preventDefault()
    const target = start.group[start.index + (dx < 0 ? 1 : -1)] || ''
    if (start.target !== target || !start.previewed) {
      start.target = target
      start.previewed = true
      presentation.preview(target, dx < 0 ? 1 : -1, start.width)
    }
    presentation.move(start.target ? Math.max(-start.width, Math.min(start.width, dx)) : Math.max(-28, Math.min(28, dx*.18)))
  }
  function touchEnd(): void {
    const gesture = start; start = undefined; releaseMove()
    if (!gesture?.locked) return
    suppressUntil = performance.now()+500
    settling = true
    const flick = performance.now()-sampleAt < 100 && Math.abs(velocity) > .45 && Math.abs(lastDistance) > 32 && Math.sign(velocity) === Math.sign(lastDistance)
    void presentation.settle(gesture.target && gesture.path === route.fullPath && (Math.abs(lastDistance) >= gesture.width*.22 || flick) ? gesture.target : undefined).finally(() => { settling = false })
  }
  function click(event: MouseEvent): void {
    if (performance.now() < suppressUntil) { event.preventDefault(); event.stopImmediatePropagation() }
  }
  onScopeDispose(() => { start = undefined; releaseMove() })
  return { touchStart, touchEnd, cancel, click }
}
