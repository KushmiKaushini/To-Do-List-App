/**
 * IndexedDB draft store for offline voice recording Blobs.
 * Keeps binary audio out of localStorage's ~5 MB synchronous quota.
 */

export const AUDIO_DB_NAME = 'todo_voice_drafts_v1';
export const AUDIO_DB_VERSION = 2;
export const AUDIO_STORE_NAME = 'drafts';

export const AUDIO_DRAFT_STATUSES = Object.freeze({
    PENDING: 'pending',
    UPLOADING: 'uploading',
    PROCESSED: 'processed',
    FAILED: 'failed'
});

const VALID_DRAFT_STATUSES = new Set(Object.values(AUDIO_DRAFT_STATUSES));

export function isValidDraftStatus(status) {
    return typeof status === 'string' && VALID_DRAFT_STATUSES.has(status);
}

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
            let store;
            if (!db.objectStoreNames.contains(AUDIO_STORE_NAME)) {
                store = db.createObjectStore(AUDIO_STORE_NAME, { keyPath: 'id' });
                store.createIndex('createdAt', 'createdAt', { unique: false });
                store.createIndex('status', 'status', { unique: false });
                store.createIndex('accountId', 'accountId', { unique: false });
            } else if (event.target.transaction) {
                store = event.target.transaction.objectStore(AUDIO_STORE_NAME);
                if (store && store.indexNames && !store.indexNames.contains('accountId')) {
                    store.createIndex('accountId', 'accountId', { unique: false });
                }
            }
        };

        request.onblocked = () => {
            reject(new Error('Audio Drafts DB upgrade is blocked by another open tab.'));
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
        let settled = false;
        let resultValue;

        const closeDbSafely = () => {
            try {
                db.close();
            } catch {
                // Ignore double-close errors
            }
        };

        const finishResolve = () => {
            if (settled) return;
            settled = true;
            closeDbSafely();
            resolve(resultValue);
        };

        const finishReject = (err) => {
            if (settled) return;
            settled = true;
            closeDbSafely();
            reject(err);
        };

        let tx;
        try {
            tx = db.transaction(AUDIO_STORE_NAME, mode);
        } catch (err) {
            finishReject(err);
            return;
        }

        const store = tx.objectStore(AUDIO_STORE_NAME);
        const context = {
            setResult(val) {
                resultValue = val;
            },
            fail(err) {
                try {
                    if (typeof tx.abort === 'function') tx.abort();
                } catch {
                    // Ignore abort error if transaction already finished
                }
                finishReject(err || new Error('IndexedDB request failed.'));
            }
        };

        tx.oncomplete = () => finishResolve();
        tx.onerror = () => finishReject(tx.error || new Error('IndexedDB transaction failed.'));
        tx.onabort = () => finishReject(tx.error || new Error('IndexedDB transaction aborted.'));

        try {
            const req = executor(store, context);
            if (req && typeof req === 'object') {
                req.onsuccess = () => {
                    resultValue = req.result;
                };
                req.onerror = () => {
                    context.fail(req.error || new Error('IndexedDB request failed.'));
                };
            }
        } catch (err) {
            context.fail(err);
        }
    });
}

export async function saveAudioDraft(draft, indexedDBImpl = globalThis.indexedDB) {
    if (!draft || typeof draft !== 'object' || !draft.blob) {
        throw new Error('Audio draft must include a binary blob.');
    }

    const status = draft.status || AUDIO_DRAFT_STATUSES.PENDING;
    if (!isValidDraftStatus(status)) {
        throw new Error(`Invalid audio draft status: "${status}".`);
    }

    const createdAt = typeof draft.createdAt === 'number' ? draft.createdAt : Date.now();
    const accountId =
        typeof draft.accountId === 'string' && draft.accountId.trim()
            ? draft.accountId.trim()
            : null;
    const record = {
        id: draft.id || generateDraftId(),
        accountId,
        blob: draft.blob,
        mimeType: draft.mimeType || draft.blob.type || 'audio/webm',
        durationMs: typeof draft.durationMs === 'number' ? draft.durationMs : 0,
        createdAt,
        updatedAt: typeof draft.updatedAt === 'number' ? draft.updatedAt : createdAt,
        status,
        attempts: typeof draft.attempts === 'number' && draft.attempts >= 0 ? draft.attempts : 0,
        lastError: typeof draft.lastError === 'string' && draft.lastError.length > 0 ? draft.lastError : null
    };

    await runTransaction('readwrite', (store) => store.put(record), indexedDBImpl);
    return record;
}

function matchesAccountScope(record, accountId) {
    if (accountId === undefined) return true;
    const normalized = typeof accountId === 'string' && accountId.trim() ? accountId.trim() : null;
    return (record.accountId || null) === normalized;
}

export async function getAudioDraft(id, indexedDBImpl = globalThis.indexedDB, { accountId } = {}) {
    if (!id) return null;
    const record = await runTransaction('readonly', (store) => store.get(id), indexedDBImpl);
    if (!record) return null;
    if (!matchesAccountScope(record, accountId)) return null;
    return record;
}

export async function listAudioDrafts(indexedDBImpl = globalThis.indexedDB, { accountId } = {}) {
    const records = await runTransaction('readonly', (store) => store.getAll(), indexedDBImpl);
    return Array.isArray(records)
        ? records
            .filter((r) => Boolean(r) && matchesAccountScope(r, accountId))
            .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
        : [];
}

/**
 * Atomically read and update a draft's status inside a single readwrite IDB transaction
 * so concurrent deletes cannot be resurrected by a stale read-then-put.
 */
export async function updateAudioDraftStatus(
    id,
    status,
    { lastError = null, incrementAttempts = false, updatedAt = Date.now() } = {},
    indexedDBImpl = globalThis.indexedDB
) {
    if (!isValidDraftStatus(status)) {
        throw new Error(`Invalid audio draft status: "${status}".`);
    }
    if (!id) return null;

    return runTransaction(
        'readwrite',
        (store, ctx) => {
            const getReq = store.get(id);
            getReq.onsuccess = () => {
                const existing = getReq.result;
                if (!existing) {
                    ctx.setResult(null);
                    return;
                }

                const updated = {
                    ...existing,
                    status,
                    updatedAt: typeof updatedAt === 'number' ? updatedAt : Date.now(),
                    attempts:
                        (typeof existing.attempts === 'number' ? existing.attempts : 0) +
                        (incrementAttempts ? 1 : 0),
                    lastError: lastError ? String(lastError) : null
                };

                const putReq = store.put(updated);
                putReq.onsuccess = () => {
                    ctx.setResult(updated);
                };
                putReq.onerror = () => {
                    ctx.fail(putReq.error || new Error('Failed to update audio draft status.'));
                };
            };
            getReq.onerror = () => {
                ctx.fail(getReq.error || new Error('Failed to load audio draft for update.'));
            };
        },
        indexedDBImpl
    );
}

export async function markAudioDraftUploading(id, indexedDBImpl = globalThis.indexedDB) {
    return updateAudioDraftStatus(
        id,
        AUDIO_DRAFT_STATUSES.UPLOADING,
        { lastError: null, incrementAttempts: true },
        indexedDBImpl
    );
}

export async function markAudioDraftProcessed(id, indexedDBImpl = globalThis.indexedDB) {
    return updateAudioDraftStatus(
        id,
        AUDIO_DRAFT_STATUSES.PROCESSED,
        { lastError: null },
        indexedDBImpl
    );
}

export async function markAudioDraftFailed(id, error, indexedDBImpl = globalThis.indexedDB) {
    const message =
        error instanceof Error
            ? error.message
            : typeof error === 'string' && error.trim()
                ? error.trim()
                : 'Audio draft upload failed.';
    return updateAudioDraftStatus(
        id,
        AUDIO_DRAFT_STATUSES.FAILED,
        { lastError: message },
        indexedDBImpl
    );
}

/**
 * Recover any drafts left stuck in 'uploading' (e.g., after a tab crash or reload)
 * back to 'failed' inside a single readwrite transaction so they are never orphaned.
 */
export async function recoverStaleAudioDrafts(
    {
        maxUploadingAgeMs = 0,
        reason = 'Previous upload was interrupted. You can retry or discard this draft.',
        now = Date.now(),
        accountId
    } = {},
    indexedDBImpl = globalThis.indexedDB
) {
    if (!isAudioDbSupported(indexedDBImpl)) return [];

    return runTransaction(
        'readwrite',
        (store, ctx) => {
            const recovered = [];
            ctx.setResult(recovered);

            const getAllReq = store.getAll();
            getAllReq.onsuccess = () => {
                const records = Array.isArray(getAllReq.result) ? getAllReq.result : [];
                for (const record of records) {
                    if (!record || record.status !== AUDIO_DRAFT_STATUSES.UPLOADING) continue;
                    if (!matchesAccountScope(record, accountId)) continue;
                    const lastTouch = typeof record.updatedAt === 'number'
                        ? record.updatedAt
                        : typeof record.createdAt === 'number'
                            ? record.createdAt
                            : 0;
                    if (maxUploadingAgeMs > 0 && now - lastTouch < maxUploadingAgeMs) {
                        continue;
                    }

                    const updated = {
                        ...record,
                        status: AUDIO_DRAFT_STATUSES.FAILED,
                        updatedAt: now,
                        lastError: reason
                    };
                    const putReq = store.put(updated);
                    putReq.onsuccess = () => {
                        recovered.push(updated);
                    };
                    putReq.onerror = () => {
                        ctx.fail(putReq.error || new Error('Failed to recover stale audio draft.'));
                    };
                }
            };
            getAllReq.onerror = () => {
                ctx.fail(getAllReq.error || new Error('Failed to scan drafts for recovery.'));
            };
        },
        indexedDBImpl
    );
}

export async function listPendingAudioDrafts(
    indexedDBImpl = globalThis.indexedDB,
    { accountId } = {}
) {
    const drafts = await listAudioDrafts(indexedDBImpl, { accountId });
    return drafts.filter(
        (d) =>
            d.status === AUDIO_DRAFT_STATUSES.PENDING ||
            d.status === AUDIO_DRAFT_STATUSES.FAILED
    );
}

/**
 * List all drafts still stored in IndexedDB that have not been approved or discarded
 * (pending, failed, uploading, or unapproved processed drafts) scoped by accountId.
 */
export async function listRecoverableAudioDrafts(
    indexedDBImpl = globalThis.indexedDB,
    { accountId } = {}
) {
    const drafts = await listAudioDrafts(indexedDBImpl, { accountId });
    return drafts.filter((d) => Boolean(d && d.id && d.blob));
}

export async function completeAudioDraft(
    id,
    { deleteAfterComplete = true } = {},
    indexedDBImpl = globalThis.indexedDB
) {
    if (!id) return null;
    if (deleteAfterComplete) {
        await deleteAudioDraft(id, indexedDBImpl);
        return { id, deleted: true };
    }
    return markAudioDraftProcessed(id, indexedDBImpl);
}

export async function discardAudioDraft(id, indexedDBImpl = globalThis.indexedDB) {
    await deleteAudioDraft(id, indexedDBImpl);
}

export async function deleteAudioDraft(id, indexedDBImpl = globalThis.indexedDB) {
    if (!id) return;
    await runTransaction('readwrite', (store) => store.delete(id), indexedDBImpl);
}

export async function clearAudioDrafts(
    indexedDBImpl = globalThis.indexedDB,
    { accountId } = {}
) {
    if (!isAudioDbSupported(indexedDBImpl)) return;
    if (accountId === undefined) {
        await runTransaction('readwrite', (store) => store.clear(), indexedDBImpl);
        return;
    }

    await runTransaction(
        'readwrite',
        (store, ctx) => {
            const getAllReq = store.getAll();
            getAllReq.onsuccess = () => {
                const records = Array.isArray(getAllReq.result) ? getAllReq.result : [];
                for (const record of records) {
                    if (record && matchesAccountScope(record, accountId)) {
                        const delReq = store.delete(record.id);
                        delReq.onerror = () => {
                            ctx.fail(delReq.error || new Error('Failed to clear account draft.'));
                        };
                    }
                }
            };
            getAllReq.onerror = () => {
                ctx.fail(getAllReq.error || new Error('Failed to list drafts for cleanup.'));
            };
        },
        indexedDBImpl
    );
}
