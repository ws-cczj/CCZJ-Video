<script setup lang="ts">
import { onBeforeUnmount, onMounted, shallowRef } from 'vue'

interface Burst { id: number, x: number, y: number }
const bursts = shallowRef<Burst[]>([])
let serial = 0

function flash(event: MouseEvent) {
  if (!(event.target instanceof Element) || event.button !== 0) return
  const button = event.target.closest('button,a[href],[role="button"],input[type="button"],input[type="submit"]')
  if (!button || button.closest(':disabled,[aria-disabled="true"],[inert],.titlebar-controls')) return
  let x = event.clientX, y = event.clientY
  if (!event.detail) {
    const rect = button.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    x = rect.left + rect.width / 2
    y = rect.top + rect.height / 2
  }
  bursts.value = [...bursts.value.slice(-5), { id: ++serial, x, y }]
}
function remove(id: number) {
  bursts.value = bursts.value.filter(item => item.id !== id)
}
// Capture also covers teleported dialogs and controls that stop propagation.
onMounted(() => document.addEventListener('click', flash, true))
onBeforeUnmount(() => document.removeEventListener('click', flash, true))
</script>

<template>
  <Teleport to="body">
    <div v-for="burst in bursts" :key="burst.id" aria-hidden="true"
      class="burst cczj-fixed cczj-pointer-events-none cczj-z-max"
      :style="{ left: burst.x + 'px', top: burst.y + 'px' }"
      @animationend.self="remove(burst.id)" @animationcancel.self="remove(burst.id)">
      <i v-for="i in 18" :key="i" class="cczj-absolute" :style="{ '--angle': i * 20 + 'deg' }" />
    </div>
  </Teleport>
</template>

<style scoped>
.burst { animation: burst-fade .62s ease-out both; }
.burst i {
  --reach: 35px;
  width: 3px;
  height: 10px;
  border-radius: 50%;
  background: #ef3927;
  box-shadow: 0 0 4px #ffa12b, 0 -6px 2px #ffe69c;
  animation: spark .59s cubic-bezier(.12,.62,.18,1) both;
}
.burst i:nth-child(even) { --reach: 24px; background: #ffbf24; }
.burst i:nth-child(3n) { --reach: 43px; background: #ff8552; }
@keyframes spark {
  from { transform: rotate(var(--angle)) translateY(3px) scale(.4); }
  42% { transform: rotate(var(--angle)) translateY(calc(var(--reach) * .78)); }
  to { transform: rotate(var(--angle)) translateY(var(--reach)) scale(.3); }
}
@keyframes burst-fade {
  0%, 40% { opacity: 1; transform: translateY(0); }
  100% { opacity: 0; transform: translateY(7px); }
}
</style>
