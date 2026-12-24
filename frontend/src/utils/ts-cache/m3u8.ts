import { stripAdFromM3u8Text } from './ad-filter'
import { MAX_PLAYLIST_BYTES } from './constants'
import { cacheWriteGuard, diskCache, diskHasSegment, diskLoadPlaylist, diskSavePlaylist, invalidatePlaylistDisk } from './disk-cache'
import { cacheHas } from './memory-cache'

export type PlaylistScope = readonly [episodeKey: string, rootURL: string]

function localPlaylistPath(url: string): string | undefined {
  if (url.startsWith('/__cczj/hls?')) return url
  if (typeof location !== 'undefined' && url.startsWith(location.origin + '/__cczj/hls?')) {
    return url.slice(location.origin.length)
  }
}

function fixedPlaylist(text: string): boolean {
  return /^#EXT-X-STREAM-INF:/m.test(text) ||
    (/^#EXTINF:/m.test(text) && /^#EXT-X-ENDLIST\s*$/m.test(text))
}

export function playlistScope(episodeKey: string, rootURL: string): PlaylistScope | undefined {
  const root = localPlaylistPath(rootURL)
  if (episodeKey && root) return [episodeKey, root]
}

export async function loadDiskM3u8(scope: PlaylistScope, url: string, resumeAt?: number): Promise<{ text: string; retained: boolean } | null> {
  const path = localPlaylistPath(url)
  if (!path) return null
  const current = cacheWriteGuard()
  const entry = await diskLoadPlaylist([...scope, path])
  if (!current() || !entry || !entry.text.replace(/^\uFEFF/, '').trimStart().startsWith('#EXTM3U') || !fixedPlaylist(entry.text)) return null
  if ((entry.freshUntil ?? entry.expiresAt) > Date.now()) return { text: entry.text, retained: false }
  if (!entry.localResume || resumeAt === undefined || !await hasLocalResume(entry.text, url, resumeAt)) return null
  return current() ? { text: entry.text, retained: true } : null
}

export function invalidateMediaPlaylists(scope?: PlaylistScope): void {
  clearM3u8TextCache()
  if (scope) void invalidatePlaylistDisk(() => diskCache.dropPlaylistsForMedia(...scope)).catch(() => {})
}

// ====== m3u8 文本级缓存（避免重复请求同一个 m3u8）
// 最多保留 16 条，字符串占用估算总量不超过 8 MiB。
// 用 Map 的插入有序特性做简易 LRU：命中时 delete+set 重新插入到末尾，超限时删头部最旧。
const M3U8_CACHE_MAX = 16
const M3U8_CACHE_BYTES = 8 * 1024 * 1024
const M3U8_TTL_MS = 60_000
const m3u8TextCache = new Map<string, { text: string; expiresAt: number }>()
let cacheBytes = 0
export function getM3u8FromCache(url: string): string | null {
  const v = m3u8TextCache.get(url)
  if (v == null) return null
  if (Date.now() >= v.expiresAt) { cacheBytes -= v.text.length * 2; m3u8TextCache.delete(url); return null }
  // LRU：命中则移到末尾（最近使用）
  m3u8TextCache.delete(url)
  m3u8TextCache.set(url, v)
  return v.text
}
export function setM3u8Cache(url: string, text: string, headers?: Headers,
  scope?: PlaylistScope, current = cacheWriteGuard()): 'stored' | 'cache_control' | 'expired' | 'invalid' | 'live' | 'invalidated' {
  if (!current()) return 'invalidated'
  const previous = m3u8TextCache.get(url)
  if (previous !== undefined) { cacheBytes -= previous.text.length * 2; m3u8TextCache.delete(url) }
  const path = localPlaylistPath(url)
  const upstreamControl = path ? headers?.get('X-CCZJ-Playlist-Cache-Control') : null
  const control = upstreamControl ?? headers?.get('Cache-Control') ?? ''
  if (/\b(?:no-store|no-cache)\b/i.test(control)) return 'cache_control'
  const maxAge = control.match(/(?:^|,)\s*max-age\s*=\s*"?(\d+)/i)
  const age = Math.max(0, Number(headers?.get('Age')) || 0)
  const now = Date.now()
  const expires = Date.parse(headers?.get('Expires') ?? '')
  const freshness = maxAge ? (Number(maxAge[1]) - age) * 1000
    : Number.isFinite(expires) ? expires - now : Infinity
  if (!text.replace(/^\uFEFF/, '').trimStart().startsWith('#EXTM3U') || text.length * 2 > M3U8_CACHE_BYTES) return 'invalid'
  // Live media playlists change at the same URL; replaying a cached version
  // prevents HLS from discovering the next segment after the first window.
  if (/#EXT(?:INF:|-X-(?:TARGETDURATION|MEDIA-SEQUENCE|PART):)/.test(text) && !/#EXT-X-ENDLIST\s*(?:$|\n)/.test(text)) return 'live'
  if (scope && path && upstreamControl != null && fixedPlaylist(text)) {
    diskSavePlaylist([...scope, path], {
      text,
      freshUntil: Number.isFinite(freshness) ? now + freshness : undefined,
      localResume: !/\bmust-revalidate\b/i.test(control),
    }, current)
  }
  if (freshness <= 0) return 'expired'
  m3u8TextCache.set(url, { text, expiresAt: now + Math.min(M3U8_TTL_MS, freshness) })
  cacheBytes += text.length * 2
  // 超限淘汰最旧（Map 迭代顺序 = 插入顺序，第一个即最久未用）
  while (m3u8TextCache.size > M3U8_CACHE_MAX || cacheBytes > M3U8_CACHE_BYTES) {
    const oldest = m3u8TextCache.keys().next().value
    if (oldest === undefined) break
    cacheBytes -= m3u8TextCache.get(oldest)!.text.length * 2
    m3u8TextCache.delete(oldest)
  }
  return 'stored'
}

/** 缓存/失效入口要的是一次清空，而不是让调用方自己去摸这张 Map。 */
export function clearM3u8TextCache(): void { m3u8TextCache.clear(); cacheBytes = 0 }

/** Reject direct media at the first chunk; never decode an entire movie as text. */
export async function readPlaylistResponse(response: Response): Promise<string> {
  const type = response.headers.get('Content-Type') ?? ''
  const size = Number(response.headers.get('Content-Length'))
  if (size > MAX_PLAYLIST_BYTES || (!/mpegurl/i.test(type) && /^(video\/|audio\/|image\/|text\/html)/i.test(type))) {
    await response.body?.cancel().catch(() => { })
    throw new Error('not a bounded HLS playlist')
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('empty HLS playlist')
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ''
  let valid = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > MAX_PLAYLIST_BYTES) throw new Error('HLS playlist exceeds 16 MiB')
      text += decoder.decode(value, { stream: true })
      if (!valid) {
        const prefix = text.replace(/^\uFEFF/, '').trimStart()
        if (prefix.startsWith('#EXTM3U')) valid = true
        else if ((prefix && !'#EXTM3U'.startsWith(prefix)) || bytes > 4096) throw new Error('not an HLS playlist')
      }
    }
    text += decoder.decode()
    if (!valid) throw new Error('not an HLS playlist')
    return text
  } catch (error) {
    await reader.cancel().catch(() => { })
    throw error
  } finally { reader.releaseLock() }
}

// ====== 解析 m3u8 -> 片段 URL 列表 + targetduration
// 关键区分：
//   master playlist → 含 #EXT-X-STREAM-INF，列出的是 variant m3u8 URL（多码率）
//   media playlist → 含 #EXTINF，列出的是真正的 TS 片段 URL
export interface M3u8ParseResult {
  durations: number[]
  urls: string[];          // media playlist: TS 片段 URL；master playlist: 空数组
  targetduration: number;
  text: string;
  isMaster: boolean;       // 是否为 master playlist（多码率）
  variantUrls: string[];   // master playlist 时的 variant m3u8 URL
  streamInfo: StreamVariantInfo[];  // master playlist 时每个 variant 的元数据
}

/** master playlist 中 #EXT-X-STREAM-INF 提取的 variant 元数据 */
export interface StreamVariantInfo {
  bandwidth: number;       // 码率 (bps)
  resolution: string;      // 分辨率 e.g. "1920x1080"
  codecs: string;          // 编解码器 e.g. "avc1.640028,mp4a.40.2"
  url: string;             // variant URL
}

function _parseM3u8Text(text: string, url: string): M3u8ParseResult {
  let base = url
  try { base = new URL(url, typeof location === 'undefined' ? undefined : location.href).href } catch { /* keep the caller's base */ }
  const urls: string[] = []
  const durations: number[] = []
  let duration = NaN
  const variantUrls: string[] = []
  const streamInfo: StreamVariantInfo[] = []
  let nextLineIsVariant = false
  let currentVariantMeta: { bandwidth: number; resolution: string; codecs: string } | null = null
  const hasStreamInf = /#EXT-X-STREAM-INF/.test(text)
  const hasExtInf = /#EXTINF/.test(text)
  const isMaster = hasStreamInf && !hasExtInf

  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    if (trimmed.startsWith('#EXT-X-STREAM-INF')) {
      // 提取 BANDWIDTH, RESOLUTION, CODECS
      const bw = trimmed.match(/BANDWIDTH=(\d+)/)
      const res = trimmed.match(/RESOLUTION=([\dx]+)/i)
      const cod = trimmed.match(/CODECS="([^"]+)"/)
      currentVariantMeta = {
        bandwidth: bw ? parseInt(bw[1]) : 0,
        resolution: res ? res[1] : '',
        codecs: cod ? cod[1] : '',
      }
      nextLineIsVariant = true
      continue
    }
    if (trimmed.startsWith('#EXTINF:')) duration = Number(trimmed.slice(8).split(',', 1)[0])
    if (trimmed.startsWith('#')) continue
    let absUrl: string
    try { absUrl = new URL(trimmed, base).href }
    catch { absUrl = trimmed.startsWith('/') ? trimmed : base.substring(0, base.lastIndexOf('/') + 1) + trimmed }
    if (isMaster || nextLineIsVariant) {
      variantUrls.push(absUrl)
      if (currentVariantMeta) {
        streamInfo.push({ ...currentVariantMeta, url: absUrl })
      }
    } else {
      urls.push(absUrl)
      durations.push(duration)
      duration = NaN
    }
    nextLineIsVariant = false
    currentVariantMeta = null
  }

  const m = text.match(/#EXT-X-TARGETDURATION:(\d+)/)
  return { urls, durations, variantUrls, targetduration: m ? parseInt(m[1]) : 6, text, isMaster, streamInfo }
}

async function hasLocalResume(raw: string, url: string, resumeAt: number): Promise<boolean> {
  // Check dependencies without opening media blobs or requesting stale URLs.
  if (!Number.isFinite(resumeAt) || /^#EXT-X-(?:KEY:|SESSION-KEY:|DISCONTINUITY(?:-SEQUENCE:|\s*$)|BYTERANGE:|START:|DEFINE:|GAP\s*$)/m.test(raw)) return false
  const clean = stripAdFromM3u8Text(raw, url)
  const { urls, durations, isMaster } = _parseM3u8Text(clean, url)
  if (isMaster || durations.some(duration => !Number.isFinite(duration) || duration <= 0)) return false
  let remaining = Math.max(0, resumeAt)
  const index = durations.findIndex(duration => {
    remaining -= duration
    return remaining < 0
  })
  const segment = urls[index]
  if (!segment) return false
  const maps = clean.match(/^#EXT-X-MAP:.*$/gm) ?? []
  if (maps.length > 1 || maps.some(map => /BYTERANGE=/.test(map))) return false
  const init = maps[0]?.match(/URI="([^"]+)"/)?.[1]
  if (maps.length && !init) return false
  const resources = [segment]
  if (init) {
    if (!URL.canParse(init, url)) return false
    resources.push(new URL(init, url).href)
  }
  const available = await Promise.all(resources.map(resource => cacheHas(resource) || diskHasSegment(resource)))
  return available.every(Boolean)
}

export async function fetchAndParseM3u8(url: string, signal?: AbortSignal, scope?: PlaylistScope): Promise<M3u8ParseResult> {
  const current = cacheWriteGuard()
  signal?.throwIfAborted()
  // 1) 文本缓存命中
  const cachedText = getM3u8FromCache(url) ?? (scope ? (await loadDiskM3u8(scope, url))?.text : null)
  signal?.throwIfAborted()
  if (cachedText && current()) {
    const clean = stripAdFromM3u8Text(cachedText, url)
    return _parseM3u8Text(clean, url)
  }

  // 2) 真正 fetch
  const resp = await fetch(url, { signal })
  if (!resp.ok) throw new Error('m3u8 fetch failed: ' + resp.status)
  const rawText = await readPlaylistResponse(resp)
  if (signal?.aborted) throw new Error('playlist load cancelled')
  setM3u8Cache(url, rawText, resp.headers, scope, current)
  const clean = stripAdFromM3u8Text(rawText, url)
  return _parseM3u8Text(clean, url)
}
