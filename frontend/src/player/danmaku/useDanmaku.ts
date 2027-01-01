import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { GetSetting, normalizeApiError } from '../../api/app'
import { danmakuAPI, type DanmakuBindingValue, type DanmakuCandidate, type DanmakuEpisode, type DanmakuWindowValue, type DanmakuMatchAttempt } from '../../api/danmaku'
import { useViewActivity } from '../../composables/useViewActivity'
import { storeToRefs } from 'pinia'
import { useDanmakuPreferencesStore } from './preferenceStore'
import { DANMAKU_SOURCE_SETTINGS_KEY, decodeSourceSettings, sourceEnabled } from './sources'

import { NETWORK_POLICY_KEY, decodeNetworkPolicy, networkRetryDelay } from '../../network/requestPolicy'
import { matchEpisode, normalizeWorkTitle } from './matching'

type Pending = { cancel?: () => unknown }
export function useDanmaku(deps: { introMs?: () => number; key: () => string; current: () => number; title?: () => string; episode?: () => string; duration?: () => number; year?:()=>string; kind?:()=>string }) {
  const preferenceStore = useDanmakuPreferencesStore()
  const { preferences, ready: preferencesReady } = storeToRefs(preferenceStore)
  const sources = ref(decodeSourceSettings('')), sourcesReady = ref(false)
  const networkPolicy = ref(decodeNetworkPolicy(''))
  const binding = shallowRef<DanmakuBindingValue | null>(null)
  const window = shallowRef<DanmakuWindowValue | null>(null)
  const candidates = shallowRef<DanmakuCandidate[]>([])
  const episodes = shallowRef<DanmakuEpisode[]>([])
  const provider = ref('bilibili'), error = ref(''), discoveryBusy = ref(false), bindingBusy = ref(false), loading = ref(false), bindingReady = ref(false)
  const discoveryResult = ref<'idle' | 'searchEmpty' | 'episodesEmpty'>('idle')
  const windowError = ref('')
  const cooldownUntil = ref(0)
  const retryScheduled = ref(false)
  const matching = ref(false), matchState = ref<'idle' | 'noMatch' | 'error'>('idle')
  const attempts=shallowRef<DanmakuMatchAttempt[]>([])
  const traceId=ref('')
  const matchIdentity = computed(() => JSON.stringify([
    deps.key(), sources.value.defaultProvider, normalizeWorkTitle(deps.title?.() || ''),
    deps.episode?.() || '', deps.year?.() || '', deps.kind?.() || '',
  ]))
  const active = useViewActivity(undefined, 'committed')
  let autoAttempted = ''
  let retriedIdentity = ''
  let retryIdentity = ''
  let retryProviders: string[] = []
  function retryFirstMatch() {
    if (!retryIdentity || disposed || !active.value || busy.value || !preferences.value.enabled ||
        retryIdentity !== matchIdentity.value || retryAt > Date.now() || binding.value) return
    retriedIdentity = retryIdentity
    retryIdentity = ''
    retryScheduled.value = false
    autoAttempted = ''
    const eligible = retryProviders
    retryProviders = []
    void autoMatch(false, eligible)
  }
  function scheduleFirstRetry(identity: string, at: number, providers: string[] = []) {
    if (retriedIdentity === identity || binding.value || !active.value || !preferences.value.enabled) return
    retryProviders = providers
    retryIdentity = identity
    retryScheduled.value = true
    setRetry(Math.max(Date.now() + 1200, at))
  }
  let generation = 0, windowGeneration = 0, discoveryGeneration = 0, disposed = false, retryAt = 0
  let windowRequest: Pending | null = null, lastRequested = -Infinity
  const pending = new Set<Pending>()
  const discoveries = new Set<Pending>()
  const busy = computed(() => discoveryBusy.value || bindingBusy.value || matching.value)
  const boundSourceEnabled = computed(() => !!binding.value && sourceEnabled(sources.value, binding.value.episode.provider))
  const status = computed(() => {
    if (!preferences.value.enabled) return 'disabled'
    if (matching.value) return 'matching'
    if (windowError.value || matchState.value === 'error') return 'error'
    if (!preferencesReady.value || !sourcesReady.value || !bindingReady.value) return 'loading'
    if (!binding.value) return !sources.value.defaultProvider ? 'sourceDisabled' : matchState.value === 'noMatch' ? 'noMatch' : 'unbound'
    if (!boundSourceEnabled.value) return 'sourceDisabled'
    if (loading.value) return 'loading'
    if (!window.value) return 'waiting'
    if (window.value.warnings.includes('segment_not_found')) return window.value.items.length ? 'partialWindow' : 'missingSegment'
    if (window.value.stale) return 'stale'
    return window.value.items.length ? 'ready' : 'empty'
  })
  function cancel(request: Pending | null) { try { void Promise.resolve(request?.cancel?.()).catch(() => { }) } catch { } }
  async function own<T>(request: Promise<T> & Pending): Promise<T> { pending.add(request); try { return await request } finally { pending.delete(request) } }
  function message(value: unknown) { const normalized = normalizeApiError(value); if (normalized.code !== 'CANCELLED') error.value = normalized.message }
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let providerLimited = false
  function setRetry(until = 0, limited = false) {
    providerLimited = limited
    clearTimeout(retryTimer)
    retryAt = until
    cooldownUntil.value = until
    if (until) retryTimer = setTimeout(() => {
      retryAt = 0
      cooldownUntil.value = 0
      retryFirstMatch()
    }, Math.max(0, until - Date.now()))
    else { retryIdentity = ''; retryScheduled.value = false; retryProviders = [] }
  }
  function resetWindow() { windowGeneration++; cancel(windowRequest); windowRequest = null; window.value = null; loading.value = false; setRetry(); lastRequested = -Infinity }
  async function fetchWindow(force = false) {
    if (disposed || !active.value || matching.value || !preferencesReady.value || !sourcesReady.value || !preferences.value.enabled || !boundSourceEnabled.value || !binding.value || !bindingReady.value || discoveryBusy.value || bindingBusy.value) return
    if (Date.now() < retryAt && (providerLimited || Math.abs(deps.current() * 1000 - lastRequested) < 15000)) return
    const sourceTime = deps.current() * 1000 - binding.value.offsetMs
    if (sourceTime < -75000) return
    const current = window.value
    const position = Math.max(0, sourceTime)
    const hasLookback = current && (current.startMs === 0 || position - current.startMs >= 9999)
    if (!force && current && hasLookback && position < current.endMs - 15000) {
      // A jump back into the existing window supersedes a distant in-flight seek.
      if (windowRequest && Math.abs(deps.current() * 1000 - lastRequested) >= 15000) {
        windowGeneration++
        cancel(windowRequest)
        windowRequest = null
        loading.value = false
      }
      return
    }
    if (windowRequest && deps.current() * 1000 >= lastRequested - 1 &&
        deps.current() * 1000 - lastRequested < 15000) return
    cancel(windowRequest); const token = ++windowGeneration, key = deps.key()
    const request = danmakuAPI.window(key, deps.current() * 1000); windowRequest = request; lastRequested = deps.current() * 1000; loading.value = true
    try {
      const value = await own(request)
      if (disposed || token !== windowGeneration || key !== deps.key()) return
      if (value.provider !== binding.value?.episode.provider || value.episodeId !== binding.value?.episode.episodeId) return
      const now = Math.max(0, deps.current() * 1000 - binding.value.offsetMs)
      if ((now + 1 < value.startMs || now > value.endMs) && Math.abs(deps.current() * 1000 - lastRequested) > 1000) {
        windowRequest = null
        loading.value = false
        void fetchWindow()
        return
      }
      if (deps.title && (value.warnings.includes('pool_empty') ||
          (!value.items.length && value.warnings.includes('segment_not_found')))) {
        void autoMatch(true)
        return
      }
      window.value = value; windowError.value = ''; error.value = ''; setRetry()
    } catch (value) {
      if (disposed || token !== windowGeneration) return
      const failure = normalizeApiError(value)
      if (failure.code === 'CANCELLED') return
      windowError.value = failure.message
      message(value)
      const delay = networkRetryDelay(networkPolicy.value.frequency, failure.retryAfterSeconds)
      setRetry(Date.now() + delay, failure.code === 'RATE_LIMITED')
      if (deps.title && !failure.retryAfterSeconds && failure.code !== 'RATE_LIMITED') void autoMatch(true)
    } finally {
      if (token === windowGeneration) { windowRequest = null; loading.value = false }
    }
  }
  async function loadSources() { try { const [value, policy] = await Promise.all([GetSetting(DANMAKU_SOURCE_SETTINGS_KEY),GetSetting(NETWORK_POLICY_KEY)]); if (!disposed) { sources.value = decodeSourceSettings(value); networkPolicy.value = decodeNetworkPolicy(policy); if (!binding.value || !sourceEnabled(sources.value, provider.value)) provider.value = sources.value.defaultProvider; sourcesReady.value = true } } catch (value) { if (!disposed) message(value) } }
  void preferenceStore.load()
  void loadSources()
  watch(() => preferenceStore.error, (failure, previous) => { if (disposed) return; if (failure) message(failure); else if (previous && error.value === normalizeApiError(previous).message) error.value = '' }, { immediate: true })
  async function loadBinding(key: string) {
    const token = ++generation; cancelDiscovery(); for (const request of pending) cancel(request)
    autoAttempted = ''; retriedIdentity = ''; matchState.value = 'idle'
    attempts.value=[]
    traceId.value=''
    resetWindow(); binding.value = null; candidates.value = []; episodes.value = []; error.value = ''; windowError.value = ''; cooldownUntil.value = 0; bindingReady.value = false; discoveryBusy.value = false; bindingBusy.value = false
    if (!key) return
    // The backend owns multi-provider priority and durable failures. Do not
    // publish a prior binding before it has evaluated the current default.
    if(deps.title){bindingReady.value=true;return}
    try { const value = await own(danmakuAPI.binding(key)); if (!disposed && token === generation) {
      const accepted = value && (!deps.episode || matchEpisode([value.episode], deps.episode(), deps.duration?.() || 0)) ? value : null
      binding.value = accepted; bindingReady.value = true; provider.value = accepted && sourceEnabled(sources.value, accepted.episode.provider) ? accepted.episode.provider : sources.value.defaultProvider; void fetchWindow()
    } }
    catch (value) { if (!disposed && token === generation) { windowError.value = normalizeApiError(value).message; message(value) } }
  }
  watch(deps.key, loadBinding, { immediate: true })
  watch(() => Math.floor(deps.current()), () => void fetchWindow())
  watch(preferencesReady, ready => { if (ready) void fetchWindow() })
  watch(sourcesReady, ready => { if (ready) void fetchWindow() })
  watch(discoveryBusy, async active => { if (!active) { await nextTick(); void fetchWindow() } })
  watch(() => preferences.value.enabled, enabled => { resetWindow(); if (enabled) { autoAttempted = ''; retriedIdentity = ''; if (!deps.title) void fetchWindow() } else cancelDiscovery() })
  function cancelDiscovery() { discoveryGeneration++; for (const request of discoveries) cancel(request); discoveries.clear(); discoveryBusy.value = false; matching.value = false }
  function resetDiscovery() { cancelDiscovery(); candidates.value = []; episodes.value = []; discoveryResult.value = 'idle' }
  watch(provider, () => { if (!deps.title) resetDiscovery() })
  async function discover(kind: 'search' | 'episodes', query: string) {
    if (!sourcesReady.value || !sourceEnabled(sources.value, provider.value) || busy.value) return
    cancelDiscovery(); const token = discoveryGeneration, key = deps.key(), selected = provider.value; discoveryBusy.value = true; error.value = ''
    discoveryResult.value = 'idle'
    // Discovery is explicit user work. Suspend window reads instead of querying
    // a second provider alongside the current binding's content request.
    windowGeneration++; cancel(windowRequest); windowRequest = null; loading.value = false
    if (kind === 'search') { candidates.value = []; episodes.value = [] } else episodes.value = []
    try {
      if (kind === 'search') { const request = danmakuAPI.search(selected, query); discoveries.add(request); try { const values = await own(request); if (!disposed && token === discoveryGeneration && key === deps.key()) { candidates.value = values; if (!values.length) discoveryResult.value = 'searchEmpty' } } finally { discoveries.delete(request) } }
      else { const request = danmakuAPI.episodes(selected, query); discoveries.add(request); try { const values = await own(request); if (!disposed && token === discoveryGeneration && key === deps.key()) { episodes.value = values; if (!values.length) discoveryResult.value = 'episodesEmpty' } } finally { discoveries.delete(request) } }
    } catch (value) { if (!disposed && token === discoveryGeneration) message(value) }
    finally { if (token === discoveryGeneration) discoveryBusy.value = false }
  }
  async function bind(episode: DanmakuEpisode, offsetMs: number, automatic = false) {
    if ((!automatic && busy.value) || bindingBusy.value || !sourcesReady.value || !sourceEnabled(sources.value, episode.provider)) return false
    const key = deps.key(), token = generation, discoveryToken = discoveryGeneration; bindingBusy.value = true; error.value = ''
    windowGeneration++; cancel(windowRequest); windowRequest = null; loading.value = false
    const value: DanmakuBindingValue = { localKey: key, episode, offsetMs, confirmed: true }
    const request = danmakuAPI.bind(value)
    if (automatic) discoveries.add(request)
    try { await own(request); if (disposed || token !== generation || key !== deps.key() || (automatic && discoveryToken !== discoveryGeneration)) return false; binding.value = value; bindingReady.value = true; windowError.value = ''; resetWindow(); return true }
    catch (value) { if (!disposed && token === generation) message(value); return false }
    finally { discoveries.delete(request); if (token === generation) { bindingBusy.value = false; void fetchWindow() } }
  }
  const timingError = ref('')
  watch(binding, () => { timingError.value = '' })
  async function adjustTiming(offsetMs: number | null) {
    const prior = binding.value
    if (!prior || busy.value || !active.value || disposed) return
    const token = generation
    const next: DanmakuBindingValue = {
      ...prior, timingMode: offsetMs === null ? 'auto' : 'manual',
      offsetMs: offsetMs ?? prior.autoOffsetMs ?? 0,
    }
    bindingBusy.value = true
    timingError.value = ''
    windowGeneration++
    cancel(windowRequest)
    windowRequest = null
    loading.value = false
    try {
      // A committed edit belongs to the episode even when the player is closed.
      await danmakuAPI.bind(next)
      if (disposed || generation !== token || binding.value !== prior) return
      binding.value = next
      if (prior.offsetMs !== next.offsetMs) {
        windowError.value = ''
        error.value = ''
        lastRequested = -Infinity
        if (!providerLimited) setRetry()
        const position = Math.max(0, deps.current() * 1000 - next.offsetMs)
        if (window.value && (position < window.value.startMs || position >= window.value.endMs)) window.value = null
      }
    } catch (failure) {
      if (!disposed && token === generation && binding.value === prior) timingError.value = normalizeApiError(failure).message
    } finally {
      if (!disposed && token === generation) {
        bindingBusy.value = false
        void fetchWindow()
      }
    }
  }
  async function autoMatch(force=false, providers: string[] = []) {
    if (disposed || !active.value || (!force && Date.now() < retryAt) || busy.value || !preferencesReady.value || !sourcesReady.value || !bindingReady.value || !preferences.value.enabled) return
    const title = deps.title?.().trim() || '', label = deps.episode?.() || '', selected = sources.value.defaultProvider
    if (!deps.key() || !title || !label || (deps.duration && (!Number.isFinite(deps.duration())||deps.duration() <= 0)) || !sourceEnabled(sources.value, selected)) return
    const identity = matchIdentity.value
    if (!force&&autoAttempted === identity) return
    retryIdentity = ''; retryScheduled.value = false; autoAttempted = identity; cancelDiscovery()
    const token = discoveryGeneration, key = deps.key(); matching.value = true; error.value = ''; matchState.value = 'idle'
    const current = () => !disposed && key === deps.key() && token === discoveryGeneration && identity === matchIdentity.value
    try {
      windowGeneration++;cancel(windowRequest);windowRequest=null;loading.value=false
      const request=danmakuAPI.match({...(deps.introMs?.() ? { introMs: deps.introMs() } : {}),...(providers.length ? { retryProviders: providers } : {}),localKey:key,title,year:deps.year?.()||'',kind:deps.kind?.()||'',episodeLabel:label,durationMs:Math.round((deps.duration?.()||0)*1000),positionMs:Math.round(deps.current()*1000)})
      discoveries.add(request)
      let result
      try{result=await own(request)}finally{discoveries.delete(request)}
      if(!current())return
      if(result.binding&&result.binding.localKey!==key)throw new Error('Mismatched video identity')
      binding.value=result.binding
      window.value=result.window
      if (providers.length) {
        const latest = new Map(result.attempts.map(row => [row.provider, row]))
        attempts.value = attempts.value.map(row => latest.get(row.provider) ?? row)
      } else attempts.value=result.attempts
      windowError.value='';error.value='';setRetry()
      traceId.value=result.traceId||''
      if (!result.binding) {
        matchState.value='noMatch'
        const waits = result.attempts.filter(row => row.status !== 'not_used' && row.status !== 'cancelled').map(row => (row.retryAt || 0) * 1000)
        const timeouts = result.attempts.filter(row => row.code === 'TIMEOUT' && row.status !== 'cancelled')
        if (timeouts.length && retriedIdentity !== identity) {
          const at = Math.max(Date.now() + 1200, Math.min(...timeouts.map(row => (row.retryAt || 0) * 1000)))
          scheduleFirstRetry(identity, at, timeouts.filter(row => row.retryAt * 1000 <= at).map(row => row.provider))
        } else if (waits.length && waits.every(at => at > Date.now())) setRetry(Math.min(...waits))
      }
    } catch (value) {
      if (current() && normalizeApiError(value).code !== 'CANCELLED') {
        const failure = normalizeApiError(value)
        message(value); matchState.value = 'error'
        const at = Date.now() + networkRetryDelay(networkPolicy.value.frequency, failure.retryAfterSeconds)
        if (failure.code === 'TIMEOUT' && retriedIdentity !== identity && !binding.value) scheduleFirstRetry(identity, at)
        else setRetry(at)
      }
    } finally {
      if (current()) {
        matching.value = false
        if (matchState.value === 'idle') void fetchWindow()
      }
    }
  }
  watch(active, visible => {
    if (!visible) {
      if (matching.value) { cancelDiscovery(); autoAttempted = '' }
      return
    }
    retryFirstMatch()
    if (deps.title && !binding.value) void autoMatch()
    else void fetchWindow()
  })
  watch([matchIdentity, preferencesReady, sourcesReady, bindingReady, () => preferences.value.enabled, () => deps.duration?.()], () => {
    if (deps.title && autoAttempted && autoAttempted !== matchIdentity.value) {
      cancelDiscovery(); resetWindow(); binding.value = null; attempts.value = []; matchState.value = 'idle'
    }
    void autoMatch()
  }, { immediate: true })
  async function unbind() {
    if (busy.value) return
    const key = deps.key(), token = generation; bindingBusy.value = true
    try { await own(danmakuAPI.unbind(key)); if (!disposed && token === generation) { binding.value = null; resetWindow() } }
    catch (value) { if (!disposed && token === generation) message(value) } finally { if (token === generation) bindingBusy.value = false }
  }
  function retry() { if (!preferencesReady.value || preferenceStore.unsaved) void preferenceStore.retry(); if(Date.now()<retryAt)return; error.value = ''; windowError.value = ''; if (!sourcesReady.value) void loadSources(); if (!bindingReady.value) void loadBinding(deps.key()); if (!binding.value) { autoAttempted = ''; void autoMatch() } else void fetchWindow(true) }
  onBeforeUnmount(() => { disposed = true; generation++; cancelDiscovery(); resetWindow(); for (const request of pending) cancel(request); pending.clear(); window.value = null })
  return { adjustTiming, timingError, bindingBusy, preferences, preferencesReady, sources, sourcesReady, boundSourceEnabled, binding, window, candidates, episodes, provider, error, busy, loading, status, cooldownUntil, retryScheduled, attempts, traceId, discoveryResult, bind, unbind, cancelDiscovery, search: (query: string) => discover('search', query), resolve: (ref: string) => discover('episodes', ref), retry }
}
