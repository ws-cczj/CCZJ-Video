import { CCZJ } from '../constants/cczj'
import { defineStore } from 'pinia'
import { tr } from '../locales'
import { ref, computed, onScopeDispose } from 'vue'
import {
  CancelDownload,
  GetDownloadDir,
  GetDownloadProgress,
  GetSetting,
  ListDownloads,
  OpenFileInExplorer,
  PauseDownload,
  RemoveDownload,
  ResumeDownload,
  SetDownloadDir,
  StartVideoDownload,
  downloadErrorCode,
} from '../api/download'
import { useErrorStore } from './error'
import { normalizeApiError } from '../api/app'
import { onBackendEvent } from '../api/events'

export interface ChunkProgress {
  id: number
  start: number
  end: number
  done: number
}

export interface DownloadTask {
  task_id: string
  url: string
  filename: string
  save_path: string
  total: number
  downloaded: number
  speed_bps: number
  eta_sec: number
  status: 'queued' | 'downloading' | 'paused' | 'done' | 'error' | 'cancelled'
  error?: string
  start_time: number
  end_time?: number
  vod_name?: string
  ep_name?: string
  source_key?: string
  vod_id?: string
  ep_num?: number
  chunks?: ChunkProgress[]
}

// Go 侧 VideoDownloadStatus 序列化出来的形状：字段名只有 snake_case 一套，
// 早先那种 raw.task_id ?? raw.TaskId 里的大写分支从来没命中过。
type DownloadStatusWire = Omit<Partial<DownloadTask>, 'status'> & { status?: string }

export const useDownloadStore = defineStore('download', () => {
  const tasks = ref<DownloadTask[]>([])
  const dir = ref<string>('')
  let _off: (() => void) | null = null
  let initializing: Promise<void> | undefined
  let initialized = false
  let lifecycle = 0
  let directoryRevision = 0
  const removedTasks = new Set<string>()

  function upsert(raw: DownloadStatusWire | null | undefined): void {
    if (!raw || removedTasks.has(raw.task_id ?? '')) return
    const t: DownloadTask = {
      task_id: raw.task_id ?? '',
      url: raw.url ?? '',
      filename: raw.filename ?? '',
      save_path: raw.save_path ?? '',
      total: Number(raw.total ?? 0),
      downloaded: Number(raw.downloaded ?? 0),
      speed_bps: Number(raw.speed_bps ?? 0),
      eta_sec: Number(raw.eta_sec ?? 0),
      status: (raw.status ?? 'queued') as DownloadTask['status'],
      error: raw.error,
      start_time: Number(raw.start_time ?? 0),
      end_time: raw.end_time,
      chunks: raw.chunks,
    }
    // ⭐ O(n) 优化：使用 findIndex + splice 代替 filter 重建数组
    const idx = tasks.value.findIndex((x) => x.task_id === t.task_id)
    if (idx >= 0) {
      t.vod_name = tasks.value[idx].vod_name
      t.ep_name = tasks.value[idx].ep_name
      t.source_key = tasks.value[idx].source_key
      t.vod_id = tasks.value[idx].vod_id
      t.ep_num = tasks.value[idx].ep_num
      tasks.value.splice(idx, 1)
    }
    tasks.value.unshift(t)
  }

  function init(): Promise<void> {
    if (initializing) return initializing
    const token = lifecycle
    const revision = directoryRevision
    const observed = new Set<string>()
    let snapshotPending = true
    const current = () => token === lifecycle
    initializing = Promise.resolve().then(async () => {
      if (!current()) return
      _off = onBackendEvent<DownloadStatusWire>('download:progress', row => {
        if (!current()) return
        if (snapshotPending && row.task_id) observed.add(row.task_id)
        upsert(row)
      })
      const saved = await GetSetting(CCZJ.Settings.downloadDirectory)
      if (!current()) return
      if (saved && revision === directoryRevision) {
        try {
          const restored = await SetDownloadDir(saved)
          if (current() && revision === directoryRevision) dir.value = restored
        } catch (e) {
          if (current()) useErrorStore().fromError(tr('downloads.setDirFailed'), e, 'Downloads.restoreDir')
        }
      }
      if (!current()) return
      if (!dir.value) {
        const directory = await GetDownloadDir()
        if (current() && revision === directoryRevision) dir.value = directory
      }
      if (!current()) return
      const all = await ListDownloads()
      if (!current()) return
      const present = new Set((all ?? []).map(item => item?.task_id))
      tasks.value = tasks.value.filter(row => !row.save_path || observed.has(row.task_id) || present.has(row.task_id))
      for (const item of all ?? []) if (item && !observed.has(item.task_id)) upsert(item)
      initialized = true
    }).catch(error => {
      if (!current()) return
      cleanup()
      useErrorStore().fromError(tr('errors.loadDownloadsFailed'), error)
    }).finally(() => { snapshotPending = false; observed.clear() })
    return initializing
  }

  function cleanup(): void {
    lifecycle++
    initializing = undefined
    initialized = false
    _off?.()
    _off = null
  }
  onScopeDispose(cleanup)

  const hasActive = computed(() =>
    tasks.value.some((t) => t.status === 'queued' || t.status === 'downloading' || t.status === 'paused'),
  )
  const activeCount = computed(
    () =>
      tasks.value.filter((t) => t.status === 'queued' || t.status === 'downloading' || t.status === 'paused')
        .length,
  )

  async function setDir(newDir: string): Promise<void> {
    newDir = (newDir || '').trim()
    // Publish only the directory acknowledged by the durable backend write.
    const revision = ++directoryRevision
    const saved = await SetDownloadDir(newDir)
    if (revision === directoryRevision) dir.value = saved
  }

  async function startDownload(opts: {
    url: string
    filename: string
    vod_name?: string
    ep_name?: string
    source_key?: string
    vod_id?: string
    ep_num?: number
    force?: boolean
  }): Promise<string> {
    if (!initialized) await init()
    if (!initialized) throw new Error(tr('errors.loadDownloadsFailed'))
    const id = 'dl_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8)
    const initTask: DownloadTask = {
      task_id: id,
      url: opts.url,
      filename: opts.filename,
      save_path: '',
      total: 0,
      downloaded: 0,
      speed_bps: 0,
      eta_sec: 0,
      status: 'queued',
      start_time: Math.floor(Date.now() / 1000),
      vod_name: opts.vod_name,
      ep_name: opts.ep_name,
      source_key: opts.source_key,
      vod_id: opts.vod_id,
      ep_num: opts.ep_num,
    }
    tasks.value = [initTask, ...tasks.value.filter((x) => x.task_id !== id)]
    try {
      const res = await StartVideoDownload({
        task_id: id,
        url: opts.url,
        filename: opts.filename,
        save_dir: dir.value || '',
        force: opts.force || false,
      })
      if (res) {
        if (opts.force) tasks.value = tasks.value.filter(row => row.task_id === id || !res.save_path || row.save_path !== res.save_path)
        upsert(res)
      }
    } catch (e: any) {
      const msg: string = normalizeApiError(e).message
      const isDuplicate = downloadErrorCode(e) === 'DOWNLOAD_DUPLICATE'
      // 重复下载：移除临时任务并抛出错误让调用方决定
      tasks.value = tasks.value.filter((x) => x.task_id !== id)
      if (isDuplicate) {
        throw e
      }
      // 其他错误：保留任务记录错误
      tasks.value = [
        { ...initTask, status: 'error', error: msg },
        ...tasks.value.filter((x) => x.task_id !== id),
      ]
      throw e
    }
    return id
  }

  async function refresh(taskId: string): Promise<void> {
    try {
      const res = await GetDownloadProgress(taskId)
      if (res) upsert(res)
    } catch {
      // 忽略
    }
  }

  async function cancel(taskId: string): Promise<boolean> {
    try {
      const ok = await CancelDownload(taskId)
      if (ok) {
        await refresh(taskId)
      }
      return !!ok
    } catch (e: unknown) {
      useErrorStore().fromError(tr('errors.cancelTaskFailed'), e)
      return false
    }
  }

  async function pause(taskId: string): Promise<boolean> {
    try {
      const ok = await PauseDownload(taskId)
      if (ok) {
        await refresh(taskId)
      }
      return !!ok
    } catch (e: any) {
      useErrorStore().fromError(tr('errors.pauseTaskFailed'), e)
      return false
    }
  }

  async function resume(taskId: string): Promise<boolean> {
    try {
      const ok = await ResumeDownload(taskId)
      if (ok) {
        await refresh(taskId)
      }
      return !!ok
    } catch (e: any) {
      useErrorStore().fromError(tr('errors.resumeTaskFailed'), e)
      return false
    }
  }

  async function remove(taskId: string): Promise<boolean> {
    try {
      const removed = await RemoveDownload(taskId)
      if (!removed) return false
      removedTasks.add(taskId)
      // Suppress late IPC events while keeping session bookkeeping bounded.
      if (removedTasks.size > 256) removedTasks.delete(removedTasks.values().next().value!)
      tasks.value = tasks.value.filter((x) => x.task_id !== taskId)
      return true
    } catch (e: unknown) {
      useErrorStore().fromError(tr('errors.removeTaskFailed'), e)
      return false
    }
  }

  async function openFile(path: string): Promise<boolean> {
    try {
      return !!(await OpenFileInExplorer(path))
    } catch {
      return false
    }
  }

  /**
   * 批量下载：顺序启动多个下载任务
   * 返回成功启动的任务 ID 列表
   */
  async function startDownloadBatch(
    items: Array<{
      url: string
      filename: string
      vod_name?: string
      ep_name?: string
      source_key?: string
      vod_id?: string
      ep_num?: number
    }>,
    onError?: (item: any, err: Error) => void,
  ): Promise<string[]> {
    const started: string[] = []
    for (const item of items) {
      try {
        const id = await startDownload(item)
        started.push(id)
      } catch (e: any) {
        const msg: string = normalizeApiError(e).message
        // 重复下载：静默跳过（不报错也不阻塞后续）
        if (downloadErrorCode(e) === 'DOWNLOAD_DUPLICATE') {
          continue
        }
        if (onError) {
          onError(item, e)
        } else {
          console.warn('batch download item failed:', item.filename, msg)
        }
      }
    }
    return started
  }

  return {
    tasks,
    dir,
    hasActive,
    activeCount,
    init,
    cleanup,
    setDir,
    startDownload,
    startDownloadBatch,
    refresh,
    cancel,
    pause,
    resume,
    remove,
    openFile,
  }
})

export function formatBytes(b: number): string {
  if (!isFinite(b) || b <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  let n = b
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024
    i++
  }
  return n.toFixed(i === 0 ? 0 : 2) + ' ' + units[i]
}

export function formatSpeed(bps: number): string {
  return formatBytes(bps) + '/s'
}

export function formatEta(sec: number): string {
  if (!isFinite(sec) || sec <= 0) return '--'
  if (sec < 60) return Math.ceil(sec) + ' ' + tr('common.unitSecond')
  if (sec < 3600) return Math.ceil(sec / 60) + ' ' + tr('common.unitMinute')
  return (sec / 3600).toFixed(1) + ' ' + tr('common.unitHour')
}

export function percent(t: DownloadTask): number {
  if (t.total <= 0) return 0
  return Math.min(100, Math.round((t.downloaded / t.total) * 100))
}
