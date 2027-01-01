import { nextTick, onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue'
import { translateDramaOutput } from './nativeSurface'
import { useMotionStore } from '../../stores/motion'
import type { ShortDramaNeighbor } from './useShortDramaFeed'

type Direction = 'previous' | 'next'
const pullThreshold = 96
const easing = 'cubic-bezier(.2,.8,.2,1)'
const translate = (y: number) => `translate3d(0,${y}px,0)`

export function useShortDramaPaging(options: {
  surface: Ref<HTMLElement | undefined>
  layer: Ref<HTMLElement | undefined>
  neighbor: (direction: Direction) => ShortDramaNeighbor | null
  active: () => boolean
  visible: () => boolean
  canMove: (direction: Direction) => boolean
  prepare?: (direction: Direction) => void
  step: (direction: Direction) => void
  canRefresh?: () => boolean
  refresh?: () => void
  timeout?: () => void
}) {
  const motion = useMotionStore()
  const preview = shallowRef<ShortDramaNeighbor | null>(null)
  const pullProgress = ref(0)
  let pending = false, distance = 0
  let previewWaiting = false, returning = false, previewSide = 0
  let queued: Direction | undefined
  let landed = false
  function releaseCover() {
    const next = queued
    reset()
    if (next && options.active()) step(next)
  }
  let frame: number | undefined, timeout: ReturnType<typeof setTimeout> | undefined
  let animations: Animation[] = [], revision = 0
  let height = 0
  let pulled = 0
  const duration = () => motion.allows('pages') ? motion.tokenMs('--cczj-motion-slow') : 0

  function reset(): void {
    queued = undefined; landed = false
    if (pending || returning || previewWaiting || distance) translateDramaOutput(0)
    revision++; pending = false; distance = 0
    height = 0; pulled = 0
    previewWaiting = false; returning = false; previewSide = 0
    preview.value = null; pullProgress.value = 0
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined; clearTimeout(timeout); timeout = undefined
    animations.forEach(animation => animation.cancel()); animations = []
    options.layer.value?.style.removeProperty('transform')
    options.surface.value?.style.removeProperty('transform')
  }
  function drag(value: number): void {
    if (!options.active() || pending || previewWaiting) return
    pulled = value
    const target = value < 0 ? 'next' : 'previous'
    const pulling = value > 0 && !options.canMove('previous') && options.canRefresh?.()
    pullProgress.value = pulling ? Math.min(value / pullThreshold, 1) : 0
    if (!motion.allows('pages')) return
    height ||= options.surface.value?.clientHeight || 0
    const neighbor = value ? options.neighbor(target) ?? null : null
    const allowed = !!neighbor
    if (preview.value?.key !== neighbor?.key) preview.value = neighbor
    previewSide = value < 0 ? 1 : -1
    const offset = value * (allowed ? 1 : pulling ? .42 : .15)
    distance = Math.max(-height * .9, Math.min(height * .9, offset))
    if (frame !== undefined) return
    frame = requestAnimationFrame(() => {
      frame = undefined
      if (pending) return
      const surface = options.surface.value, layer = options.layer.value
      if (surface) surface.style.transform = translate(distance)
      if (height) translateDramaOutput(distance / height)
      if (layer) layer.style.transform = translate(distance + previewSide * height)
    })
  }
  function contact(): void {
    // A committed target can accept input even while waiting for its first frame.
    if (returning) reset()
    if (previewWaiting && landed) reset()
  }
  function cancelDrag(): void {
    if (pending || previewWaiting || returning) return
    const surface = options.surface.value, offset = distance
    const layer = preview.value ? options.layer.value : undefined
    const edge = previewSide * height
    const ms = offset ? duration() : 0
    if (surface && layer && ms) {
      translateDramaOutput(0,ms)
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = undefined; pulled = 0; pullProgress.value = 0; returning = true
      const token = revision
      animations = [
        surface.animate([{ transform: translate(offset) }, { transform: translate(0) }], { duration: ms, easing, fill: 'both' }),
        layer.animate([{ transform: translate(edge + offset) }, { transform: translate(edge) }], { duration: ms, easing, fill: 'both' }),
      ]
      void Promise.allSettled(animations.map(animation => animation.finished)).then(() => { if (token === revision) reset() })
      return
    }
    if (surface && ms) {
      returning=true
      if(frame!==undefined)cancelAnimationFrame(frame)
      frame=undefined
      const token=revision
      translateDramaOutput(0,ms)
      const animation=surface.animate([{ transform: translate(offset) }, { transform: translate(0) }], { duration: ms,easing,fill:'both' })
      animations=[animation]
      void Promise.allSettled([animation.finished]).then(()=>{if(token===revision)reset()})
      return
    }
    reset()
  }
  async function slide(target: Direction): Promise<void> {
    const surface = options.surface.value, layer = options.layer.value
    const neighbor = options.neighbor(target)
    const ms = duration()
    if (!surface || !layer || !neighbor) { reset(); options.step(target); return }
    if (!ms) {
      reset()
      preview.value = neighbor
      layer.style.transform = translate(0)
      previewWaiting = true
      timeout = setTimeout(() => {reset(); options.timeout?.()},15000)
      options.step(target)
      return
    }

    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
    pending = true; pulled = 0; pullProgress.value = 0
    preview.value = neighbor
    const edge = (target === 'next' ? 1 : -1) * (height || surface.clientHeight)
    const offset = distance * edge < 0 ? distance : 0
    const token = revision
    surface.style.transform = translate(offset)
    layer.style.transform = translate(edge + offset)
    await nextTick()
    if (token !== revision) return

    const timing = { duration: ms * (1 - Math.min(.7, Math.abs(offset / (edge || 1)))), easing, fill: 'both' as const }
    translateDramaOutput(-Math.sign(edge),timing.duration)
    animations = [
      surface.animate([{ transform: translate(offset) }, { transform: translate(-edge) }], timing),
      layer.animate([{ transform: translate(edge + offset) }, { transform: translate(0) }], timing),
    ]
    await Promise.allSettled(animations.map(animation => animation.finished))
    if (token !== revision || !options.active()) return
    if (options.neighbor(target)?.key !== neighbor.key) { reset(); return }

    layer.style.transform = translate(0)
    translateDramaOutput(0)
    surface.style.removeProperty('transform')
    animations.forEach(animation => animation.cancel()); animations = []
    pending = false; previewWaiting = true
    // Keep the landed cover over the same decoder until its new media is usable.
    timeout = setTimeout(() => { reset(); options.timeout?.() }, 15000)
    options.step(target)
  }
  function step(value: Direction): void {
    if (!options.active()) return
    if (previewWaiting && landed && options.canMove(value)) reset()
    if (previewWaiting && !landed && options.canMove(value)) {
      const neighbor=options.neighbor(value)
      if(neighbor){
        queued = undefined
        options.prepare?.(value)
        preview.value=neighbor
        clearTimeout(timeout)
        timeout=setTimeout(()=>{reset();options.timeout?.()},15000)
        options.step(value)
        return
      }
    }
    if (pending) { queued = value; return }
    if (returning || previewWaiting) return
    if (value === 'previous' && pullProgress.value === 1 && pulled >= pullThreshold && !options.canMove(value) && options.canRefresh?.()) {
      cancelDrag(); options.refresh?.(); return
    }
    if (!options.canMove(value)) {
      cancelDrag()
      return
    }
    options.prepare?.(value)
    void slide(value)
  }
  function ready() {
    if (previewWaiting && landed) releaseCover()
  }
  watch([options.active,options.visible],([active,visible])=>{
    if(!visible || !active)reset()
  })
  onBeforeUnmount(reset)
  function committed() {
    if (!previewWaiting) return
    landed = true
    if (queued) releaseCover()
  }
  return { committed, preview, pullProgress, drag, cancelDrag, step, ready, reset, contact }
}
