/**
 * IndexedDB draft store skeleton for offline voice recording Blobs.
 * Keeps binary audio out of localStorage's ~5 MB synchronous quota.
 */

export const AUDIO_DB_NAME = 'todo_voice_drafts_v1';
export const AUDIO_DB_VERSION = 1;
export const AUDIO_STORE_NAME = 'drafts';

export function isAudioDbSupported(indexedDBImpl = globalThis.indexedDB) {
    return Boolean(indexedDBImpl && typeof indexedDBImpl.open === 'function');
}

export function openAudioDb(indexedDBImpl = globalThis.indexedDB) {
    return new Promise((resolve, reject) => {
        if (!isAudioDbSupported(indexedDBImpl)) {
            reject(new Error('IndexedDB is not available in this environment.'));
            return;
        }

        const request = indexedDBImpl.open(AUDIO_DB_NAME, AUDIO_DB_VERSION);

        request.onupgradeneeded = (event) => {
            const db = event.target.result;
            if (!db.objectStoreNames.contains(AUDIO_STORE_NAME)) {
                const store = db.createObjectStore(AUDIO_STORE_NAME, { keyPath: 'id' });
                store.createIndex('createdAt', 'createdAt', { unique: false });
                store.createIndex('status', 'status', { unique: false });
            }
        };

        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error('Failed to open Audio Drafts DB.'));
    });
}

function generateDraftId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return `draft-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function runTransaction(mode, executor, indexedDBImpl = globalThis.indexedDB) {
    const db = await openAudioDb(indexedDBImpl);
    return new Promise((resolve, reject) => {
        const tx = db.transaction(AUDIO_STORE_NAME, mode);
        const store = tx.objectStore(AUDIO_STORE_NAME);
        let resultValue;

        try {
            const req = executor(store);
            if (req && typeof req === 'object') {
                req.onsuccess = () => {
                    resultValue = req.result;
                };
                req.onerror = () => reject(req.error || new Error('IndexedDB request failed.'));
            }
        } catch (err) {
            db.close();
            reject(err);
            return;
        }

        tx.oncomplete = () => {
            db.close();
            resolve(resultValue);
        };
        tx.onerror = () => {
            db.close();
            reject(tx.error || new Error('IndexedDB transaction failed.'));
        };
        tx.onabort = () => {
            db.close();
            reject(tx.error || new Error('IndexedDB transaction aborted.'));
        };
    });
}

export async function saveAudioDraft(draft, indexedDBImpl = globalThis.indexedDB) {
    if (!draft || typeof draft !== 'object' || !draft.blob) {
        throw new Error('Audio draft must include a binary blob.');
    }

    const record = {
        id: draft.id || generateDraftId(),
        blob: draft.blob,
        mimeType: draft.mimeType || draft.blob.type || 'audio/webm',
        durationMs: typeof draft.durationMs === 'number' ? draft.durationMs : 0,
        createdAt: typeof draft.createdAt === 'number' ? draft.createdAt : Date.now(),
        status: draft.status || 'pending'
    };

    await runTransaction('readwrite', (store) => store.put(record), indexedDBImpl);
    return record;
}

export async function getAudioDraft(id, indexedDBImpl = globalThis.indexedDB) {
    if (!id) return null;
    const record = await runTransaction('readonly', (store) => store.get(id), indexedDBImpl);
    return record || null;
}

export async function listAudioDrafts(indexedDBImpl = globalThis.indexedDB) {
    const records = await runTransaction('readonly', (store) => store.getAll(), indexedDBImpl);
    return Array.isArray(records)
        ? records.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
        : [];
}

export async function deleteAudioDraft(id, indexedDBImpl = globalThis.indexedDB) {
    if (!id) return;
    await runTransaction('readwrite', (store) => store.delete(id), indexedDBImpl);
}

export async function clearAudioDrafts(indexedDBImpl = globalThis.indexedDB) {
    if (!isAudioDbSupported(indexedDBImpl)) return;
    await runTransaction('readwrite', (store) => store.clear(), indexedDBImpl);
}
