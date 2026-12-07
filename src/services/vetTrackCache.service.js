// @ts-check
/**
 * @fileoverview VetTrack Cache & Offline Outbox Service (AiAppFactory Standard)
 *
 * Almacenamiento local aislado para trabajo de campo en corrales y mangas:
 * - Persistencia Offline-First en localStorage con fallback en memoria.
 * - Invariante anti-siembras fantasma (vettrack_demo_purged).
 * - Cola Outbox FIFO para actas sanitarias firmadas sin señal de telefonía.
 */

import { CloudFirstFirestoreSyncEngine } from './cloudSync.engine.js';

export class VetTrackCache {
  /**
   * @param {string} [storagePrefix='vettrack_']
   */
  constructor(storagePrefix = 'vettrack_') {
    this.prefix = storagePrefix;
    this.memoryStore = new Map();
    this.tombstones = new Set();
    this.remote = { adapter: null, uid: null, collectionName: 'vettrack_records' };
  }

  configureRemote({ adapter, uid, collectionName = 'vettrack_records' } = {}) {
    this.remote = { adapter: adapter || null, uid: uid || null, collectionName };
  }

  /**
   * @private
   */
  _isLocalStorageAvailable() {
    try {
      return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
    } catch (_) {
      return false;
    }
  }

  /**
   * Guarda un valor serializado.
   * @param {string} key
   * @param {any} value
   */
  set(key, value) {
    const serialized = JSON.stringify(value);
    const fullKey = this.prefix + key;
    this.memoryStore.set(fullKey, serialized);
    if (this._isLocalStorageAvailable()) {
      try {
        window.localStorage.setItem(fullKey, serialized);
      } catch (_) {}
    }
    if (this.remote.adapter && this.remote.uid) {
      void CloudFirstFirestoreSyncEngine.upsertDedicated({
        adapter: this.remote.adapter,
        uid: this.remote.uid,
        collectionName: this.remote.collectionName,
        ownerField: 'ownerId',
        item: { id: key, payload: value, updatedAt: new Date().toISOString() },
        schemaVersion: 1
      });
    }
    return true;
  }

  async syncWithCloud() {
    const localItems = [];
    for (const [fullKey, raw] of this.memoryStore.entries()) {
      const key = fullKey.startsWith(this.prefix) ? fullKey.slice(this.prefix.length) : fullKey;
      try {
        localItems.push({ id: key, payload: JSON.parse(raw) });
      } catch (_) {}
    }
    const res = await CloudFirstFirestoreSyncEngine.syncDedicatedCollection({
      adapter: this.remote.adapter,
      uid: this.remote.uid,
      collectionName: this.remote.collectionName,
      ownerField: 'ownerId',
      localItems,
      tombstones: this.tombstones,
      schemaVersion: 1
    });
    if (res.source === 'cloud') {
      for (const item of res.items) {
        if (item?.id && item.payload !== undefined) {
          this.memoryStore.set(this.prefix + item.id, JSON.stringify(item.payload));
        }
      }
    }
    return res;
  }

  /**
   * Obtiene un valor parseado.
   * @param {string} key
   * @param {any} [defaultValue=null]
   */
  get(key, defaultValue = null) {
    const fullKey = this.prefix + key;
    let data = null;
    if (this._isLocalStorageAvailable()) {
      try {
        data = window.localStorage.getItem(fullKey);
      } catch (_) {}
    }
    if (!data && this.memoryStore.has(fullKey)) {
      data = this.memoryStore.get(fullKey);
    }
    if (!data) return defaultValue;
    try {
      return JSON.parse(data);
    } catch (_) {
      return defaultValue;
    }
  }

  /**
   * Verifica si los datos demo fueron purgados por el usuario.
   * @returns {boolean}
   */
  isDemoPurged() {
    return this.get('demo_purged', false) === true;
  }

  /**
   * Purga completamente los datos de prueba y marca la bandera persistente anti-siembra.
   */
  purgeDemoData() {
    this.set('demo_purged', true);
    this.set('animals', []);
    this.set('acts', []);
    this.set('outbox', []);
    this.set('ledgers', []);
  }

  /**
   * Encola un acta o registro en la Outbox FIFO para sincronización diferida.
   * @param {Object} item
   */
  enqueueOutbox(item) {
    const outbox = this.get('outbox', []);
    outbox.push({
      ...item,
      enqueuedAtIso: new Date().toISOString()
    });
    this.set('outbox', outbox);
    return outbox.length;
  }

  /**
   * Vacía y devuelve los elementos pendientes de sincronizar.
   * @returns {Array<Object>}
   */
  flushOutbox() {
    const outbox = this.get('outbox', []);
    this.set('outbox', []);
    return outbox;
  }
}
