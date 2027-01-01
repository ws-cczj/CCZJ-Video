<script setup lang="ts">
import { inject, ref, watch, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMotionStore } from '../stores/motion'
import { useViewActivity } from '../composables/useViewActivity'

const ready = inject<Ref<boolean>>('splashClosed')!
const { t, locale } = useI18n()
const motion = useMotionStore()
const layer = ref<HTMLElement>()
const visible = ref(false)
const faded = ref('')
const active = useViewActivity(() => ready.value, 'committed')

watch([active, layer], ([show, el], _, cleanup) => {
  const main = el?.previousElementSibling
  if (!show || !(main instanceof HTMLElement) || !el) return
  const scroll = () => {
    visible.value = main.scrollTop < 8
    if (!visible.value) faded.value = ''
  }
  // Pointer events stay on the cards beneath each ribbon.
  const move = (event: PointerEvent) => {
    if (!visible.value) return
    const box = el.getBoundingClientRect()
    faded.value = event.clientY > box.bottom ? '' :
      event.clientX - box.left < 60 ? 'second' : box.right - event.clientX < 60 ? 'first' : ''
  }
  const leave = () => { faded.value = '' }
  // The home chunk can mount after the splash has already left.
  let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(scroll) })
  main.addEventListener('scroll', scroll, { passive: true })
  main.addEventListener('pointermove', move)
  main.addEventListener('pointerleave', leave)
  cleanup(() => {
    cancelAnimationFrame(frame)
    main.removeEventListener('scroll', scroll)
    main.removeEventListener('pointermove', move)
    main.removeEventListener('pointerleave', leave)
    visible.value = false
    leave()
  })
}, { flush: 'post' })
</script>

<template>
  <div ref="layer" aria-hidden="true" class="couplets cczj-absolute cczj-top-0 cczj-left-0 cczj-right-0 cczj-flex cczj-justify-between cczj-pointer-events-none cczj-select-none"
    :class="{ visible, animated: motion.allows('pages'), english: locale === 'en' }">
    <span v-for="key in ['second','first']" :key="key" class="ribbon cczj-relative cczj-text-center" :class="{ faded: faded === key }">
      {{ t('newYear.' + key) }}
      <svg class="pendant cczj-absolute" viewBox="0 0 40 58" fill="none">
        <path d="M20 0v30" stroke="#ad291b" stroke-width="3"/>
        <path d="M20 6 31 17 20 28 9 17Z" fill="#b31b17" stroke="#ffcc72" stroke-width="1.5"/>
        <path d="m20 11 6 6-6 6-6-6Z" stroke="#ffd879" stroke-width="2"/>
        <path d="M17 32Q17 45 13 54Q20 57 27 54Q23 45 23 32Z" fill="#c41d1a"/>
        <path d="M19 33 17 54m5-21 1 21" stroke="#fa7943"/>
        <rect x="16" y="28" width="8" height="6" rx="2" fill="#f0ad40"/>
      </svg>
    </span>
  </div>
</template>

<style scoped>
.couplets {
  z-index: 4;
  padding: 0 8px 55px;
  transform: translateY(-105%);
}
.couplets.animated { transition: transform .52s ease-in; }
.couplets.visible { transform: translateY(0); }
.couplets.visible.animated { transition: transform 1.85s cubic-bezier(.18,.72,.25,1); }
.ribbon {
  writing-mode: vertical-rl;
  font: 700 clamp(16px,2.85vh,25px)/1.15 KaiTi, STKaiti, serif;
  letter-spacing: .35em;
  color: #ffe299;
  text-shadow: 0 1px 2px #730e11;
  padding: 1.3em .32em 1em;
  background:
    radial-gradient(ellipse at 50% 0%, #ffad481c, transparent 60%),
    repeating-linear-gradient(45deg, #ffd89309 0 1px, transparent 1px 5px),
    linear-gradient(90deg,#87101c,#bd1820 17%,#d12a22 52%,#ad111d 88%,#840d16);
  outline: 1px solid #f1bd67;
  outline-offset: -4px;
  box-shadow: inset 0 0 0 1px #8c1017, 0 4px 9px #52180035;
  transform-origin: 50% 0;
}
.english .ribbon { font-size: clamp(12px,2vh,18px); letter-spacing: .06em; }
.ribbon::before, .ribbon::after {
  content: '';
  @apply cczj-absolute;
  left: -4px;
  right: -4px;
  height: 8px;
  border-radius: 3px;
  background: linear-gradient(90deg,#8b491c 5%,#ffda83 6% 9%,transparent 10% 90%,#ffda83 91% 94%,#8b491c 95%),
    linear-gradient(#9a531e,#ffe5a1 37%,#b57730 84%,#713913);
  box-shadow: 0 2px 4px #57161348;
}
.ribbon::before { top: 1px; }
.ribbon::after { bottom: -3px; }
.pendant {
  top: 100%;
  left: calc(50% - 17px);
  width: 34px;
  transform-origin: 50% 0;
  filter: drop-shadow(0 2px 2px #5b170e44);
}
.animated .ribbon { transition: opacity .24s; }
.ribbon.faded { opacity: .56; }
.animated.visible .ribbon { animation: sway 4.8s ease-in-out infinite alternate; }
.animated.visible .ribbon:last-child { animation-duration: 5.4s; animation-direction: alternate-reverse; }
.animated.visible .pendant { animation: swing 2.4s ease-in-out infinite alternate; }
@keyframes sway {
  from { transform: rotate(-1.15deg); }
  to { transform: rotate(1.15deg); }
}
@keyframes swing {
  from { transform: rotate(7deg); }
  to { transform: rotate(-7deg); }
}
.cczj-mobile-shell .couplets { padding: 0 2px 36px; }
.cczj-mobile-shell .ribbon {
  font-size: clamp(11px, 3.2vw, 15px);
  padding: 1em .22em .7em;
  outline-offset: -2px;
  opacity: .82;
}
.cczj-mobile-shell .english .ribbon { font-size: 10px; }
.cczj-mobile-shell .ribbon::before, .cczj-mobile-shell .ribbon::after {
  height: 5px;
  left: -2px;
  right: -2px;
}
.cczj-mobile-shell .pendant { width: 22px; left: calc(50% - 11px); }
.cczj-mobile-shell .ribbon.faded { opacity: .56; }
</style>
