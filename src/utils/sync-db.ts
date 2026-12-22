/**
 * 增量同步数据库 - 原生 IndexedDB 存储（无 Dexie 依赖）
 * 保持与既有 EmojiSyncDB schema（对象仓库与索引）完全兼容
 */

import type { DeltaRecord, SyncVersion, ConflictRecord, QueueItem, DeviceInfo } from '@/types/sync'

const DB_NAME = 'EmojiSyncDB'
const DB_VERSION = 1

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'))
  })
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'))
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
  })
}

class SyncTable<T extends Record<string, any>, K extends IDBValidKey = string> {
  constructor(
    private readonly openDb: () => Promise<IDBDatabase>,
    private readonly storeName: string
  ) {}

  async get(key: K): Promise<T | undefined> {
    const db = await this.openDb()
    const tx = db.transaction(this.storeName, 'readonly')
    return await requestToPromise(
      tx.objectStore(this.storeName).get(key) as IDBRequest<T | undefined>
    )
  }

  async add(item: T): Promise<K> {
    const db = await this.openDb()
    const tx = db.transaction(this.storeName, 'readwrite')
    const key = (await requestToPromise(tx.objectStore(this.storeName).add(item))) as K
    await transactionDone(tx)
    return key
  }

  async put(item: T): Promise<K> {
    const db = await this.openDb()
    const tx = db.transaction(this.storeName, 'readwrite')
    const key = (await requestToPromise(tx.objectStore(this.storeName).put(item))) as K
    await transactionDone(tx)
    return key
  }

  async update(key: K, changes: Partial<T>): Promise<number> {
    const db = await this.openDb()
    const tx = db.transaction(this.storeName, 'readwrite')
    const store = tx.objectStore(this.storeName)
    const existing = await requestToPromise(store.get(key) as IDBRequest<T | undefined>)
    if (!existing) {
      await transactionDone(tx)
      return 0
    }
    const updated = { ...existing, ...changes }
    await requestToPromise(store.put(updated))
    await transactionDone(tx)
    return 1
  }

  async delete(key: K): Promise<void> {
    const db = await this.openDb()
    const tx = db.transaction(this.storeName, 'readwrite')
    await requestToPromise(tx.objectStore(this.storeName).delete(key))
    await transactionDone(tx)
  }

  async clear(): Promise<void> {
    const db = await this.openDb()
    const tx = db.transaction(this.storeName, 'readwrite')
    await requestToPromise(tx.objectStore(this.storeName).clear())
    await transactionDone(tx)
  }

  async count(): Promise<number> {
    const db = await this.openDb()
    const tx = db.transaction(this.storeName, 'readonly')
    return await requestToPromise(tx.objectStore(this.storeName).count())
  }

  async toArray(): Promise<T[]> {
    const db = await this.openDb()
    const tx = db.transaction(this.storeName, 'readonly')
    return await requestToPromise(tx.objectStore(this.storeName).getAll() as IDBRequest<T[]>)
  }

  async getAllByIndex(indexName: string, query: IDBValidKey | IDBKeyRange): Promise<T[]> {
    const db = await this.openDb()
    const tx = db.transaction(this.storeName, 'readonly')
    const index = tx.objectStore(this.storeName).index(indexName)
    return await requestToPromise(index.getAll(query) as IDBRequest<T[]>)
  }

  async countByIndex(indexName: string, query: IDBValidKey | IDBKeyRange): Promise<number> {
    const db = await this.openDb()
    const tx = db.transaction(this.storeName, 'readonly')
    const index = tx.objectStore(this.storeName).index(indexName)
    return await requestToPromise(index.count(query))
  }

  async deleteByIndexRange(indexName: string, range: IDBKeyRange): Promise<number> {
    const db = await this.openDb()
    const tx = db.transaction(this.storeName, 'readwrite')
    const index = tx.objectStore(this.storeName).index(indexName)
    let deleted = 0
    await new Promise<void>((resolve, reject) => {
      const request = index.openCursor(range)
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor) {
          resolve()
          return
        }
        cursor.delete()
        deleted++
        cursor.continue()
      }
      request.onerror = () => reject(request.error ?? new Error('Cursor deletion failed'))
    })
    await transactionDone(tx)
    return deleted
  }
}

export class SyncDatabase {
  private dbPromise: Promise<IDBDatabase> | null = null

  readonly deltaRecords: SyncTable<DeltaRecord, string>
  readonly syncVersions: SyncTable<SyncVersion, string>
  readonly conflictHistory: SyncTable<ConflictRecord, string>
  readonly offlineQueue: SyncTable<QueueItem, string>
  readonly devices: SyncTable<DeviceInfo, string>

  constructor() {
    const open = () => this.open()
    this.deltaRecords = new SyncTable<DeltaRecord, string>(open, 'deltaRecords')
    this.syncVersions = new SyncTable<SyncVersion, string>(open, 'syncVersions')
    this.conflictHistory = new SyncTable<ConflictRecord, string>(open, 'conflictHistory')
    this.offlineQueue = new SyncTable<QueueItem, string>(open, 'offlineQueue')
    this.devices = new SyncTable<DeviceInfo, string>(open, 'devices')
  }

  private open(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        if (typeof indexedDB === 'undefined') {
          reject(new Error('IndexedDB is not available'))
          return
        }
        const request = indexedDB.open(DB_NAME, DB_VERSION)
        request.onupgradeneeded = () => {
          const db = request.result
          if (!db.objectStoreNames.contains('deltaRecords')) {
            const store = db.createObjectStore('deltaRecords', { keyPath: 'id' })
            store.createIndex('timestamp', 'timestamp', { unique: false })
            store.createIndex('version', 'version', { unique: false })
            store.createIndex('deviceId', 'deviceId', { unique: false })
            store.createIndex('entityType', 'entityType', { unique: false })
            store.createIndex('entityId', 'entityId', { unique: false })
            store.createIndex('[entityType+entityId]', ['entityType', 'entityId'], {
              unique: false
            })
          }
          if (!db.objectStoreNames.contains('syncVersions')) {
            const store = db.createObjectStore('syncVersions', { keyPath: 'deviceId' })
            store.createIndex('lastSyncTime', 'lastSyncTime', { unique: false })
          }
          if (!db.objectStoreNames.contains('conflictHistory')) {
            const store = db.createObjectStore('conflictHistory', { keyPath: 'id' })
            store.createIndex('timestamp', 'timestamp', { unique: false })
            store.createIndex('resolved', 'resolved', { unique: false })
            store.createIndex('entityId', 'entityId', { unique: false })
            store.createIndex('[resolved+timestamp]', ['resolved', 'timestamp'], { unique: false })
          }
          if (!db.objectStoreNames.contains('offlineQueue')) {
            const store = db.createObjectStore('offlineQueue', { keyPath: 'id' })
            store.createIndex('createdAt', 'createdAt', { unique: false })
            store.createIndex('retryCount', 'retryCount', { unique: false })
          }
          if (!db.objectStoreNames.contains('devices')) {
            const store = db.createObjectStore('devices', { keyPath: 'id' })
            store.createIndex('lastSeen', 'lastSeen', { unique: false })
          }
        }
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error ?? new Error('Failed to open EmojiSyncDB'))
      }).catch(error => {
        this.dbPromise = null
        throw error
      })
    }
    return this.dbPromise
  }

  /**
   * 清理旧的变更记录（保留最近 30 天）
   */
  async cleanupOldRecords(daysToKeep: number = 30): Promise<number> {
    const cutoffTime = Date.now() - daysToKeep * 24 * 60 * 60 * 1000
    return await this.deltaRecords.deleteByIndexRange(
      'timestamp',
      IDBKeyRange.upperBound(cutoffTime, true)
    )
  }

  /**
   * 获取指定版本之后的所有变更
   */
  async getDeltasSince(version: number): Promise<DeltaRecord[]> {
    const records = await this.deltaRecords.getAllByIndex(
      'version',
      IDBKeyRange.lowerBound(version, true)
    )
    return records.sort((a, b) => a.version - b.version)
  }

  /**
   * 获取指定时间之后的所有变更
   */
  async getDeltasSinceTime(timestamp: number): Promise<DeltaRecord[]> {
    const records = await this.deltaRecords.getAllByIndex(
      'timestamp',
      IDBKeyRange.lowerBound(timestamp, true)
    )
    return records.sort((a, b) => a.timestamp - b.timestamp)
  }

  /**
   * 获取未解决的冲突（兼容布尔 false 与历史数值 0）
   */
  async getUnresolvedConflicts(): Promise<ConflictRecord[]> {
    const all = await this.conflictHistory.toArray()
    return all.filter(record => !record.resolved).sort((a, b) => a.timestamp - b.timestamp)
  }

  /**
   * 标记冲突为已解决
   */
  async resolveConflict(
    conflictId: string,
    resolution: ConflictRecord['resolution']
  ): Promise<void> {
    await this.conflictHistory.update(conflictId, {
      resolved: true,
      resolution,
      resolvedAt: Date.now()
    })
  }

  /**
   * 获取离线队列中的所有项
   */
  async getQueuedItems(): Promise<QueueItem[]> {
    const items = await this.offlineQueue.toArray()
    return items.sort((a, b) => a.createdAt - b.createdAt)
  }

  /**
   * 从队列中移除项
   */
  async dequeueItem(itemId: string): Promise<void> {
    await this.offlineQueue.delete(itemId)
  }

  /**
   * 更新队列项的重试次数
   */
  async updateQueueItemRetry(itemId: string): Promise<void> {
    const item = await this.offlineQueue.get(itemId)
    if (item) {
      await this.offlineQueue.update(itemId, {
        retryCount: item.retryCount + 1,
        lastAttempt: Date.now()
      })
    }
  }

  /**
   * 获取数据库统计信息
   */
  async getStats(): Promise<{
    deltaRecords: number
    unresolvedConflicts: number
    queuedItems: number
    devices: number
  }> {
    const [deltaRecords, conflicts, queuedItems, devices] = await Promise.all([
      this.deltaRecords.count(),
      this.conflictHistory.toArray(),
      this.offlineQueue.count(),
      this.devices.count()
    ])

    return {
      deltaRecords,
      unresolvedConflicts: conflicts.filter(c => !c.resolved).length,
      queuedItems,
      devices
    }
  }
}

// 导出单例实例
export const syncDb = new SyncDatabase()
