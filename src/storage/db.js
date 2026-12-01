const DB_NAME = 'GaitAnalyzerDB';
const DB_VERSION = 2;
const KEY_NAME = 'encryptionKey';
const GENERATION_NAME = 'storageGeneration';

function defaultCreateError(code, message, cause = null) {
  const error = new Error(message);
  error.code = code;
  error.cause = cause;
  return error;
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionComplete(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error || new Error('IndexedDB transaction aborted'));
  });
}

function bytesEqual(left, right) {
  if (left === undefined || right === undefined) return false;
  const a = new Uint8Array(left);
  const b = new Uint8Array(right);
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

export function createSessionStorage({
  indexedDBRef = globalThis.indexedDB,
  cryptoRef = globalThis.crypto,
  navigatorRef = globalThis.navigator,
  createError = defaultCreateError,
  now = () => Date.now(),
  logger = console
} = {}) {
  let databasePromise = null;

  async function initDatabase() {
    if (!indexedDBRef?.open) {
      throw createError('INDEXEDDB_UNAVAILABLE', 'IndexedDB is not available in this environment');
    }
    if (databasePromise) return databasePromise;

    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDBRef.open(DB_NAME, DB_VERSION);
      let failed = false;
      request.onerror = () => reject(request.error);
      request.onblocked = () => {
        failed = true;
        reject(createError('INDEXEDDB_BLOCKED', '同じアプリを開いている他のタブを閉じてください'));
      };
      request.onsuccess = () => {
        const database = request.result;
        if (failed) {
          database.close();
          return;
        }
        database.onclose = () => {
          databasePromise = null;
        };
        database.onversionchange = () => {
          database.close();
          databasePromise = null;
        };
        resolve(database);
      };
      request.onupgradeneeded = (event) => {
        const database = event.target.result;
        const sessions = database.objectStoreNames.contains('sessions')
          ? request.transaction.objectStore('sessions')
          : database.createObjectStore('sessions', { keyPath: 'id', autoIncrement: true });
        // Existing records keep their auto-increment keys and encrypted payloads.
        if (!sessions.indexNames.contains('sessionKey')) {
          sessions.createIndex('sessionKey', 'sessionKey', { unique: true });
        }
        if (!database.objectStoreNames.contains('meta')) {
          database.createObjectStore('meta', { keyPath: 'key' });
        }
      };
    }).catch((error) => {
      databasePromise = null;
      throw error;
    });

    return databasePromise;
  }

  function requireCrypto() {
    if (!cryptoRef?.subtle) {
      throw createError('CRYPTO_UNAVAILABLE', 'Web Crypto API is not available in this environment');
    }
  }

  async function readKeyState(database) {
    const tx = database.transaction('meta', 'readonly');
    const store = tx.objectStore('meta');
    const [key, generation] = await Promise.all([
      requestToPromise(store.get(KEY_NAME)),
      requestToPromise(store.get(GENERATION_NAME)),
      transactionComplete(tx)
    ]);
    return { raw: key?.value, generation: generation?.value ?? 0 };
  }

  function storageResetError() {
    return createError('SESSION_STORAGE_RESET', '保存中に端末内データが消去されました');
  }

  async function getOrCreateKeyMaterial(database, { raw, generation }) {
    if (raw !== undefined) return raw;

    // Web Crypto can yield to another task, so finish key generation before opening the write transaction.
    const generated = await cryptoRef.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
    const candidate = await cryptoRef.subtle.exportKey('raw', generated);
    const tx = database.transaction('meta', 'readwrite');
    const committed = transactionComplete(tx);
    const store = tx.objectStore('meta');

    // Recheck while holding the write transaction, since a second tab may have changed the key.
    const keyChoice = new Promise((resolve, reject) => {
      const generationCheck = store.get(GENERATION_NAME);
      generationCheck.onsuccess = () => {
        if ((generationCheck.result?.value ?? 0) !== generation) {
          reject(storageResetError());
          tx.abort();
          return;
        }
        const request = store.get(KEY_NAME);
        request.onsuccess = () => {
          const current = request.result?.value;
          if (current !== undefined) {
            resolve(current);
          } else {
            store.add({ key: KEY_NAME, value: candidate });
            resolve(candidate);
          }
        };
      };
    });
    const [material] = await Promise.all([keyChoice, committed]);
    return material;
  }

  function importEncryptionKey(raw) {
    return cryptoRef.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  }

  async function getOrCreateEncryptionKey() {
    requireCrypto();
    const database = await initDatabase();
    const state = await readKeyState(database);
    return importEncryptionKey(await getOrCreateKeyMaterial(database, state));
  }

  async function getSessionKey(sessionId, raw) {
    if (!sessionId) return undefined;
    // Use an opaque, keyed index so a subject ID from a legacy-format session ID isn't exposed.
    const baseKey = await cryptoRef.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey']);
    const encoder = new globalThis.TextEncoder();
    const lookupKey = await cryptoRef.subtle.deriveKey({
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(0),
      info: encoder.encode('GaitAnalyzerDB/session-index/v1')
    }, baseKey, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']);
    const signature = await cryptoRef.subtle.sign('HMAC', lookupKey, encoder.encode(sessionId));
    return Array.from(new Uint8Array(signature), (value) => value.toString(16).padStart(2, '0')).join('');
  }

  async function warnIfStorageIsNearlyFull(onStorageWarning) {
    if (!onStorageWarning) return;
    // This estimate is advisory. Unsupported or denied storage estimates should not block a save.
    let estimate;
    try {
      estimate = await navigatorRef?.storage?.estimate?.();
    } catch {
      return;
    }
    const usage = Number(estimate?.usage);
    const quota = Number(estimate?.quota);
    if (Number.isFinite(usage) && Number.isFinite(quota) && quota > 0 && usage / quota > 0.8) {
      onStorageWarning(usage / quota * 100);
    }
  }

  async function encryptSession(record, key) {
    const iv = cryptoRef.getRandomValues(new Uint8Array(12));
    const encoded = new globalThis.TextEncoder().encode(JSON.stringify(record));
    const data = await cryptoRef.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
    return { iv, data };
  }

  async function decryptSession(row, key) {
    const iv = new Uint8Array(row.encrypted.iv);
    const payload = row.encrypted.data || row.encrypted.ciphertext;
    if (!payload) throw new Error('Encrypted payload missing');
    const bytes = await cryptoRef.subtle.decrypt({ name: 'AES-GCM', iv }, key, new Uint8Array(payload));
    return JSON.parse(new globalThis.TextDecoder().decode(bytes));
  }

  function sessionDisappearedError() {
    return createError('SESSION_NOT_FOUND', '保存済みセッションが見つかりません');
  }

  async function commitSession(database, row, raw, expectedRow = null) {
    const tx = database.transaction(['meta', 'sessions'], 'readwrite');
    const committed = transactionComplete(tx);
    const stored = new Promise((resolve, reject) => {
      const check = tx.objectStore('meta').get(KEY_NAME);
      check.onsuccess = () => {
        if (!bytesEqual(check.result?.value, raw)) {
          reject(storageResetError());
          tx.abort();
          return;
        }

        const sessions = tx.objectStore('sessions');
        const add = () => {
          const request = sessions.add(row);
          request.onsuccess = () => resolve(request.result);
        };
        if (row.sessionKey === undefined) {
          add();
          return;
        }

        const query = sessions.index('sessionKey').get(row.sessionKey);
        query.onsuccess = () => {
          const current = query.result;
          if (!expectedRow) {
            if (current) resolve(current.id);
            else add();
            return;
          }

          if (!current || current.id !== expectedRow.id) {
            reject(sessionDisappearedError());
            tx.abort();
            return;
          }
          if ((current.revision ?? 0) !== (expectedRow.revision ?? 0)) {
            reject(createError('SESSION_EDIT_CONFLICT', '他の画面で結果が更新されました。履歴を開き直してください'));
            tx.abort();
            return;
          }
          const request = sessions.put({ ...row, id: current.id, revision: (current.revision ?? 0) + 1 });
          request.onsuccess = () => resolve(request.result);
        };
      };
    });
    const [storageId] = await Promise.all([stored, committed]);
    return storageId;
  }

  async function saveSession(sessionData, { onStorageWarning } = {}) {
    requireCrypto();
    // Capture immediately. A callback or source switch while waiting for IndexedDB must not change the record.
    const record = structuredClone(sessionData);
    try {
      const database = await initDatabase();
      const state = await readKeyState(database);
      await warnIfStorageIsNearlyFull(onStorageWarning);
      const raw = await getOrCreateKeyMaterial(database, state);
      const [key, sessionKey] = await Promise.all([importEncryptionKey(raw), getSessionKey(record.sessionId, raw)]);
      const encrypted = await encryptSession(record, key);
      const row = { savedAt: now(), encrypted };
      if (sessionKey !== undefined) row.sessionKey = sessionKey;
      return await commitSession(database, row, raw);
    } catch (error) {
      logger.error('Save session error:', error);
      throw error;
    }
  }

  async function updateSession(sessionData, { onStorageWarning } = {}) {
    requireCrypto();
    const incoming = structuredClone(sessionData);
    if (!incoming.sessionId) throw sessionDisappearedError();

    const database = await initDatabase();
    const state = await readKeyState(database);
    if (state.raw === undefined) throw sessionDisappearedError();
    const raw = state.raw;
    const [key, sessionKey] = await Promise.all([importEncryptionKey(raw), getSessionKey(incoming.sessionId, raw)]);
    const tx = database.transaction('sessions', 'readonly');
    const [row] = await Promise.all([
      requestToPromise(tx.objectStore('sessions').index('sessionKey').get(sessionKey)),
      transactionComplete(tx)
    ]);
    if (!row) throw sessionDisappearedError();

    const existing = await decryptSession(row, key);
    if (existing.sessionId !== incoming.sessionId || existing.patientId !== incoming.patientId) {
      throw createError('SESSION_IDENTITY_MISMATCH', '対象者が異なる解析結果は上書きできません');
    }

    const record = {
      ...existing,
      stepCount: incoming.stepCount,
      data: incoming.data,
      gaitEvents: incoming.gaitEvents,
      eventDetectionAvailable: incoming.eventDetectionAvailable,
      summary: incoming.summary && {
        ...incoming.summary,
        patientId: existing.patientId,
        sessionId: existing.sessionId,
        reportPlane: existing.plane,
        captureMode: existing.captureMode,
        sessionTimestamp: existing.timestamp
      }
    };

    await warnIfStorageIsNearlyFull(onStorageWarning);
    const encrypted = await encryptSession(record, key);
    return commitSession(database, { ...row, encrypted }, raw, row);
  }

  async function clearAllData() {
    const database = await initDatabase();
    const tx = database.transaction(['sessions', 'meta'], 'readwrite');
    const committed = transactionComplete(tx);
    tx.objectStore('sessions').clear();
    const meta = tx.objectStore('meta');
    meta.delete(KEY_NAME);
    const generation = meta.get(GENERATION_NAME);
    generation.onsuccess = () => {
      meta.put({ key: GENERATION_NAME, value: (generation.result?.value ?? 0) + 1 });
    };
    await committed;
  }

  async function deleteSession(storageId) {
    const database = await initDatabase();
    const tx = database.transaction('sessions', 'readwrite');
    const committed = transactionComplete(tx);
    tx.objectStore('sessions').delete(storageId);
    await committed;
  }

  async function exportSessions({ patientId, analysisPlane } = {}) {
    const database = await initDatabase();
    const tx = database.transaction(['sessions', 'meta'], 'readonly');
    const [rows, keyRecord] = await Promise.all([
      requestToPromise(tx.objectStore('sessions').getAll()),
      requestToPromise(tx.objectStore('meta').get(KEY_NAME)),
      transactionComplete(tx)
    ]);
    if (rows.length === 0) return { storedCount: 0, decryptedSessions: [] };

    requireCrypto();
    if (keyRecord?.value === undefined) {
      throw createError('SESSION_KEY_MISSING', '保存済みセッションの復号鍵が見つかりません');
    }
    const key = await importEncryptionKey(keyRecord.value);
    const decryptedSessions = [];

    for (const row of rows) {
      try {
        const parsed = await decryptSession(row, key);
        const savedAt = row.savedAt ?? row.timestamp;
        const record = {
          id: row.id,
          patientId: row.patientId,
          timestamp: savedAt,
          savedDate: Number.isFinite(savedAt) ? new Date(savedAt).toISOString() : null,
          ...parsed,
          storageId: row.id
        };
        if (patientId !== undefined && record.patientId !== patientId) continue;
        if (analysisPlane !== undefined && (record.plane ?? record.analysisPlane) !== analysisPlane) continue;
        decryptedSessions.push(record);
      } catch (error) {
        logger.error('Decrypt error for session:', row.id, error);
      }
    }

    decryptedSessions.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0) || b.storageId - a.storageId);
    return { storedCount: rows.length, decryptedSessions };
  }

  async function listSessions(options) {
    return (await exportSessions(options)).decryptedSessions;
  }

  return {
    initDatabase,
    getOrCreateEncryptionKey,
    saveSession,
    updateSession,
    clearAllData,
    deleteSession,
    exportSessions,
    listSessions
  };
}
