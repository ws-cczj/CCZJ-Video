<script setup lang="ts">
import { onScopeDispose, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { isMobileRuntime } from '../api/runtime'
import { GetHistoryTitles } from '../api/app'
import { createRequestScope } from '../api/requestScope'
import { useGeneration } from '../composables/useGeneration'
import { useViewActivity } from '../composables/useViewActivity'
import { useMotionStore } from '../stores/motion'
import { Button } from '../components/ui'
import Icon from '../components/Icon.vue'
import { createSky } from './newYearSky'

const { t } = useI18n()
const motion = useMotionStore()
const active = useViewActivity(undefined, 'committed')
const canvas = ref<HTMLCanvasElement>()
const animated = ref(false)
// The undrawn prefix is shuffled in place, keeping a single copy of the pool.
let names: string[] = []
let remaining = 0
const failed = ref(false)
const requests = createRequestScope()
const generation = useGeneration()
function cancel() {
  generation.invalidate()
  requests.cancel()
  names = []
  remaining = 0
}
async function load() {
  cancel()
  failed.value = false
  const id = generation.begin()
  try {
    const titles = await requests.run(() => GetHistoryTitles())
    if (!generation.isCurrent(id)) return
    const greeting = t('theme.presetHappyNewYear')
    names = [...new Set([greeting, ...titles.map(title => title.trim()).filter(Boolean)])]
    remaining = names.length
  } catch {
    if (generation.isCurrent(id)) failed.value = true
  }
}
watch(active, shown => shown ? void load() : cancel(), { immediate: true })
onScopeDispose(cancel)

let sky: ReturnType<typeof createSky>
let serial = 0
const message = shallowRef<{ text: string, x: number, y: number, id: number }>()
function reveal(x = .5, y = .4) {
  let text = t('theme.presetHappyNewYear')
  if (names.length) {
    if (!remaining) remaining = names.length
    let index = Math.floor(Math.random() * remaining)
    if (remaining > 1 && names[index] === message.value?.text) {
      index = (index + 1 + Math.floor(Math.random() * (remaining - 1))) % remaining
    }
    text = names[index]
    names[index] = names[--remaining]
    names[remaining] = text
  }
  message.value = { id: ++serial, text,
    x: isMobileRuntime() ? .5 : Math.min(.75, Math.max(.25, x)), y: Math.min(.72, Math.max(.15, y)) }
}
watch([active, canvas, () => motion.allows('feedback')], ([shown, el, animate], _, cleanup) => {
  if (!shown || !el) return
  if (animate) sky = createSky(el, reveal)
  animated.value = !!sky
  if (!sky) reveal()
  cleanup(() => {
    sky?.stop()
    sky = undefined
    animated.value = false
    message.value = undefined
  })
}, { flush: 'post' })

function launch(event?: MouseEvent) {
  if (!active.value) return
  if (!sky) return reveal()
  if (!event || !canvas.value) return sky.launch()
  const box = canvas.value.getBoundingClientRect()
  if (!box.width || !box.height) return
  sky.launch(event.offsetX / box.width, Math.min(.82, event.offsetY / box.height))
}
</script>

<template>
  <section class="square cczj-h-full cczj-relative cczj-overflow-hidden" :aria-label="t('newYear.square')">
    <svg class="skyline cczj-absolute cczj-bottom-0 cczj-w-full cczj-pointer-events-none" viewBox="0 0 1200 200" preserveAspectRatio="none" aria-hidden="true">
      <path fill="#35213b" d="M0 66Q100 14 220 92T460 94Q550 35 680 86T950 78Q1100 22 1200 62V200H0Z"/>
      <path fill="#251931" d="M0 110Q80 60 270 118T600 125Q730 70 900 112T1200 70V200H0Z"/>
      <g v-for="i in 26" :key="i" :transform="`translate(${i*50-65} ${119+17*Math.sin(i*4)})`">
        <path fill="#100f20" d="M0 0H54V90H0Z M-10 0Q14 1 27-16Q40 1 64 0L54 6H0Z"/>
        <path stroke="#fcb764" stroke-width="4" opacity=".7" d="M10 12v7m7-7v7m18-7v7"/>
      </g>
      <g v-for="x in [135,1060]" :key="x" :transform="`translate(${x} 0)`">
        <path stroke="#0c0b18" stroke-width="3" d="M0 12V50"/>
        <g v-for="i in 4" :key="i" :transform="`translate(0 ${i*28}) scale(${.6+i*.18} 1)`">
          <path fill="#100d20" d="M-36 13H36V52H-36Z M-60 7Q-26 16 0-5Q26 16 60 7L40 18H-40Z"/>
          <path stroke="#ffba60" stroke-width="5" d="M-24 21v8m10-8v8m28-8v8m10-8v8"/>
        </g>
      </g>
    </svg>
    <canvas ref="canvas" class="cczj-absolute cczj-inset-0 cczj-w-full cczj-h-full" aria-hidden="true" @click="launch" />
    <div v-if="message" :key="message.id" class="wish cczj-absolute cczj-pointer-events-none cczj-text-center cczj-wrap-anywhere"
      :class="{ bloom: animated }" :style="{ left: message.x*100+'%', top: message.y*100+'%' }">{{ message.text }}</div>
    <div class="controls cczj-absolute cczj-flex cczj-flex-col cczj-items-center cczj-gap-4">
      <div v-if="failed" role="status">{{ t('history.loadFailed') }} <Button variant="overlay" @click="load">{{ t('common.retry') }}</Button></div>
      <Button variant="primary" size="lg" @click="launch()"><Icon name="sparkle" :size="20" />{{ t('newYear.launch') }}</Button>
    </div>
  </section>
</template>

<style scoped>
.square {
  background: radial-gradient(ellipse at 50% 110%, #bd5944 0%, #502441 24%, transparent 54%),
    linear-gradient(#07091d, #191835 64%, #46233d);
}
.square::before {
  content: '';
  @apply cczj-absolute cczj-inset-0;
  background: radial-gradient(circle at 11% 25%,#ffedbf 0.8px,transparent 1.4px) 0 0/137px 113px,
    radial-gradient(circle at 73% 61%,#e6d9ff 0.6px,transparent 1.2px) 0 0/83px 97px;
  opacity: .45;
}
.skyline { height: 25%; }
canvas { cursor: crosshair; }
.wish {
  width: 48%;
  transform: translate(-50%,-50%);
  font: 700 clamp(22px,3vw,48px)/1.4 KaiTi,STKaiti,serif;
  letter-spacing: .1em;
  color: #fff3c6;
  text-shadow: 0 2px 5px #100b1e, 0 0 20px #ff9b41;
  @apply cczj-overflow-hidden;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
}
.bloom { animation: wish-rise 1.9s ease-out both; }
@keyframes wish-rise {
  from { opacity: 0; transform: translate(-50%,-30%) scale(.84); }
  20%, 74% { opacity: 1; }
  to { opacity: 0; transform: translate(-50%,-70%); }
}
.controls {
  bottom: 6%;
  left: 50%;
  transform: translateX(-50%);
  color: #fff2d0;
  --btn-solid: #ffce86;
  --btn-solid-text: #30152a;
}
.controls .ui-btn--primary {
  background: linear-gradient(#ffe4aa,#ffba66);
  color: #361831;
  border-radius: 2em;
  box-shadow: 0 0 24px #ef804635;
}
.cczj-mobile-shell .controls {
  width: 94%;
  bottom: max(5%, env(safe-area-inset-bottom, 0px));
}
.cczj-mobile-shell .controls .ui-btn { min-height: 44px; }
.cczj-mobile-shell .wish {
  width: 84%;
}
</style>
