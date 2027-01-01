import { CCZJ } from '../constants/cczj'
import * as AppMod from '../api/app'
import { decodeDetail } from '../api/video'
import { readStorageRecord, trimStorageRecord } from '../platform/storage'
import { createDebouncedWriter } from '../platform/debouncedWrite'
import { normalizePlayLines } from '../utils/playLines'
import type { PlayLine, VideoDetailResponse } from '../types'

/**
 * The detail cache is intentionally separate from the Pinia video store:
 * navigating between routes must not accidentally turn a stale store value
 * into a network request or overwrite another video's entry.
 */
interface StoredDetailEntry {
  accessedAt: number
  cachedAt: number
  format: 'json' | 'br'
  chunks: string[]
}

// v3: 详情新增了 $$$ 多线路拆分后的 lines，且 v2 条目里的集表是旧解析器把整条多线路
// 串当一集存下来的脏地址，必须整体失效而不是继续复用。
const STORAGE_KEY = CCZJ.Storage.detailCache
// 多线路影片包含每条线路的完整集表，需同时限制单条和总容量。
const MAX_ENTRIES = 12
const MAX_ENTRY_BYTES = 1024 * 1024
const MAX_TOTAL_BYTES = 2 * 1024 * 1024
const CHUNK_SIZE = 16 * 1024
const LARGE_JSON_SIZE = 64 * 1024
const LARGE_M3U8_URL = 2048
const LARGE_M3U8_TOTAL = 8 * 1024

function makeKey(sourceKey: string, vodId: string, globalId = 0): string {
  const id = vodId || (globalId > 0 ? `global:${globalId}` : '')
  return `${sourceKey}:${id}`
}

function splitIntoChunks(value: string): string[] {
  const chunks: string[] = []
  for (let i = 0; i < value.length; i += CHUNK_SIZE) {
    chunks.push(value.slice(i, i + CHUNK_SIZE))
  }
  return chunks.length > 0 ? chunks : ['']
}

async function yieldToUi(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

async function joinChunks(chunks: string[]): Promise<string> {
  let value = ''
  for (let i = 0; i < chunks.length; i++) {
    value += chunks[i]
    // Joining in slices prevents a large compressed m3u8 payload from
    // monopolising the WebView event loop while the detail page is mounting.
    if ((i + 1) % 8 === 0) await yieldToUi()
  }
  return value
}

// map 常驻内存，只在第一次用到时解析一次；落盘合并成防抖一次。见 createDebouncedWriter：
// 这张 map 装的是最多 12 条多线路详情 payload，以前每次命中都要整张 parse + stringify，
// 而那正好落在详情页/播放页挂载的主线程上。代价是这些 payload 会占着内存到关窗为止，
// 条数与序列化字节预算同时限制驻留和持久副本。
let memEntries: Record<string, StoredDetailEntry> | null = null
let generation = 0

function detailEntries(): Record<string, StoredDetailEntry> {
  if (!memEntries) {
    memEntries = readStorageRecord(STORAGE_KEY, (value): value is StoredDetailEntry => {
      if (!value || typeof value !== 'object') return false
      const row = value as StoredDetailEntry
      return Number.isFinite(row.accessedAt) && Number.isFinite(row.cachedAt)
        && (row.format === 'json' || row.format === 'br')
        && Array.isArray(row.chunks) && row.chunks.length <= MAX_ENTRY_BYTES / CHUNK_SIZE
        && row.chunks.every(chunk => typeof chunk === 'string')
        && row.chunks.reduce((bytes, chunk) => bytes + chunk.length * 2, 0) <= MAX_ENTRY_BYTES
    })
    trim(memEntries)
    persistDetails.schedule()
  }
  return memEntries
}

const persistDetails = createDebouncedWriter(STORAGE_KEY, detailEntries)

function hasLargeM3u8(lines: PlayLine[]): boolean {
  let total = 0
  for (const line of lines) {
    for (const ep of line.episodes) {
      const url = ep.ep_url || ''
      if (url.length >= LARGE_M3U8_URL) return true
      if (/\.m3u8(?:\?|$)/i.test(url)) total += url.length
      if (total >= LARGE_M3U8_TOTAL) return true
    }
  }
  return false
}

async function encode(response: VideoDetailResponse): Promise<StoredDetailEntry> {
  // 只存 lines：episodes 本来就是首条线路的集表，两份都写会让多线路影片的缓存翻倍。
  const lines = normalizePlayLines(response)
  const payload = JSON.stringify({ video: response.video || null, lines })
  const now = Date.now()

  if (payload.length >= LARGE_JSON_SIZE || hasLargeM3u8(lines)) {
    try {
      const compress = (AppMod as any).CompressDetailJSONBrotli
      if (typeof compress === 'function') {
        const compressed = await compress(payload)
        if (compressed && String(compressed).length < payload.length) {
          return { accessedAt: now, cachedAt: now, format: 'br', chunks: splitIntoChunks(String(compressed)) }
        }
      }
    } catch {
      // A cache must never make detail loading fail. Store plain JSON below.
    }
  }

  return { accessedAt: now, cachedAt: now, format: 'json', chunks: splitIntoChunks(payload) }
}

async function decode(entry: StoredDetailEntry): Promise<VideoDetailResponse | null> {
  const joined = await joinChunks(entry.chunks || [])
  let json = joined
  if (entry.format === 'br') {
    try {
      const decompress = (AppMod as any).DecompressDetailJSONBrotli
      if (typeof decompress !== 'function') return null
      json = String(await decompress(joined))
    } catch {
      return null
    }
  }

  try {
    const parsed = decodeDetail(JSON.parse(json))
    const lines = normalizePlayLines(parsed)
    return {
      video: parsed?.video || null,
      episodes: lines[0]?.episodes ?? [],
      lines,
    }
  } catch {
    return null
  }
}

// Chunks never change on a hit. Measure escaping once and reserve room for
// timestamps and metadata instead of serialising every title on each insert.
const chunkBytes = new WeakMap<StoredDetailEntry, number>()
function detailBytes(key: string, entry: StoredDetailEntry): number {
  let bytes = chunkBytes.get(entry)
  if (bytes === undefined) {
    bytes = JSON.stringify(entry.chunks).length * 2
    chunkBytes.set(entry, bytes)
  }
  return bytes + (JSON.stringify(key).length + 112) * 2
}

function trim(entries: Record<string, StoredDetailEntry>): void {
  trimStorageRecord(entries, { count: MAX_ENTRIES, entryBytes: MAX_ENTRY_BYTES, bytes: MAX_TOTAL_BYTES },
    detailBytes, (a, b) => b.accessedAt - a.accessedAt)
}

// Decode and validate stored identity independently of the live catalog policy.
export async function readDetailCache(
  sourceKey: string,
  vodId: string,
  globalId = 0,
): Promise<VideoDetailResponse | null> {
  if (!sourceKey || (!vodId && !globalId)) return null
  const entries = detailEntries()
  const key = makeKey(sourceKey, vodId, globalId)
  const entry = entries[key]
  if (!entry) return null

  const epoch = generation
  const detail = await decode(entry)
  if (epoch !== generation || entries[key] !== entry) return null
  if (!detail?.video || (vodId && String(detail.video.vod_id) !== vodId) ||
    (!vodId && globalId > 0 && Number(detail.video.global_id) !== globalId)) {
    delete entries[key]
    persistDetails.schedule()
    return null
  }

  // A hit refreshes recency and is therefore the LRU signal.
  entry.accessedAt = Date.now()
  persistDetails.schedule()
  return detail
}

// Only policy-approved details may be displayed or used for poster backfill.
export async function readVisibleDetailCache(sourceKey: string, vodId: string, globalId = 0): Promise<VideoDetailResponse | null> {
  const epoch = generation
  const detail = await readDetailCache(sourceKey, vodId, globalId)
  if (!detail?.video || epoch !== generation) return null
  const entries = detailEntries()
  const key = makeKey(sourceKey, vodId, globalId)
  const entry = entries[key]
  if (!entry) return null
  const video = detail.video
  try {
    const allowed = await AppMod.CanReadCachedVideo({
      source: sourceKey, id: String(video.vod_id || vodId), name: video.vod_name || '',
      category: video.type_name || '', class_name: video.vod_class || '', tags: video.vod_tag || '',
    })
    if (!allowed || epoch !== generation || entries[key] !== entry) return null
  } catch {
    // A failed policy read must fall back to the guarded detail request.
    return null
  }

  return detail
}

export async function writeDetailCache(
  sourceKey: string,
  vodId: string,
  response: VideoDetailResponse,
  globalId = 0,
  current: () => boolean = () => true,
): Promise<void> {
  if (!sourceKey || (!vodId && !globalId) || !response.video) return
  if ((vodId && String(response.video.vod_id) !== vodId) ||
    (!vodId && globalId > 0 && Number(response.video.global_id) !== globalId)) return
  const entries = detailEntries()
  const epoch = generation
  const entry = await encode(response)
  if (epoch !== generation || !current()) return
  entries[makeKey(sourceKey, vodId, globalId)] = entry
  trim(entries)
  persistDetails.schedule()
}

/**
 * 让某个源的详情缓存作废：vodIds 给定时只删这些条目，不给定时删掉该源全部条目。
 *
 * 键是 `source_key:vod_id`（vod_id 缺失时才是 `source_key:global:<id>`），所以按前缀
 * 切能干净地把一个源摘掉。返回值用于日志，调用方不依赖它。
 */
export function dropDetailCache(sourceKey: string, vodIds?: string[]): number {
  if (!sourceKey) return 0
  generation++
  const entries = detailEntries()
  // Legacy global-only keys contain no vod_id. A scoped deletion cannot
  // reliably identify their title without decompressing the entire snapshot.
  const wanted = vodIds?.length ? new Set(vodIds.map(id => makeKey(sourceKey, id))) : null
  let removed = 0
  for (const key of Object.keys(entries)) {
    if (!key.startsWith(`${sourceKey}:`)) continue
    if (wanted && !wanted.has(key) && !key.startsWith(`${sourceKey}:global:`)) continue
    delete entries[key]
    removed++
  }
  if (removed > 0) persistDetails.schedule()
  return removed
}

