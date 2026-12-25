import test from 'node:test';
import assert from 'node:assert/strict';
import {
    AUDIO_DRAFT_STATUSES,
    isValidDraftStatus,
    isAudioDbSupported,
    openAudioDb,
    saveAudioDraft,
    getAudioDraft,
    listAudioDrafts,
    listPendingAudioDrafts,
    listRecoverableAudioDrafts,
    recoverStaleAudioDrafts,
    updateAudioDraftStatus,
    markAudioDraftUploading,
    markAudioDraftProcessed,
    markAudioDraftFailed,
    completeAudioDraft,
    discardAudioDraft,
    deleteAudioDraft,
    clearAudioDrafts
} from '../js/storage/audioDb.js';

function createMockIndexedDB({ onOpen } = {}) {
    const records = new Map();
    const stats = { openCount: 0, closeCount: 0, transactionCount: 0 };

    const db = {
        objectStoreNames: { contains: () => true },
        close() {
            stats.closeCount += 1;
        },
        transaction() {
            stats.transactionCount += 1;
            let pending = 0;
            let aborted = false;
            const tx = {
                oncomplete: null,
                onerror: null,
                onabort: null,
                error: null,
                abort() {
                    aborted = true;
                    queueMicrotask(() => tx.onabort && tx.onabort());
                }
            };

            const scheduleRequest = (fn) => {
                pending += 1;
                const req = { result: undefined, error: null, onsuccess: null, onerror: null };
                queueMicrotask(() => {
                    if (aborted) return;
                    try {
                        req.result = fn();
                        if (req.onsuccess) req.onsuccess({ target: req });
                    } catch (err) {
                        req.error = err;
                        if (req.onerror) req.onerror({ target: req });
                    } finally {
                        pending -= 1;
                        if (pending === 0 && !aborted) {
                            queueMicrotask(() => {
                                if (pending === 0 && !aborted && tx.oncomplete) {
                                    tx.oncomplete();
                                }
                            });
                        }
                    }
                });
                return req;
            };

            const store = {
                put(record) {
                    return scheduleRequest(() => {
                        records.set(record.id, record);
                        return record.id;
                    });
                },
                get(id) {
                    return scheduleRequest(() => records.get(id));
                },
                getAll() {
                    return scheduleRequest(() => [...records.values()]);
                },
                delete(id) {
                    return scheduleRequest(() => {
                        records.delete(id);
                    });
                },
                clear() {
                    return scheduleRequest(() => {
                        records.clear();
                    });
                }
            };
            tx.objectStore = () => store;
            return tx;
        }
    };

    return {
        stats,
        open() {
            stats.openCount += 1;
            const req = {
                result: db,
                error: null,
                onupgradeneeded: null,
                onblocked: null,
                onsuccess: null,
                onerror: null
            };
            queueMicrotask(() => {
                if (onOpen) {
                    onOpen(req);
                    return;
                }
                if (req.onupgradeneeded) req.onupgradeneeded({ target: req });
                if (req.onsuccess) req.onsuccess({ target: req });
            });
            return req;
        }
    };
}

test('isAudioDbSupported detects availability safely and openAudioDb handles onblocked', async () => {
    assert.equal(isAudioDbSupported(null), false);
    assert.equal(isAudioDbSupported({}), false);
    assert.equal(isAudioDbSupported(createMockIndexedDB()), true);

    const blockedDb = createMockIndexedDB({
        onOpen: (req) => req.onblocked && req.onblocked()
    });
    await assert.rejects(() => openAudioDb(blockedDb), /blocked/i);
});

test('audioDb saves, lists, retrieves, deletes, and clears drafts', async () => {
    const mockIdb = createMockIndexedDB();
    const fakeBlob1 = { type: 'audio/webm', size: 1024 };
    const fakeBlob2 = { type: 'audio/webm', size: 2048 };

    const d2 = await saveAudioDraft({ blob: fakeBlob2, durationMs: 4200, createdAt: 2000 }, mockIdb);
    const d1 = await saveAudioDraft({ blob: fakeBlob1, durationMs: 1800, createdAt: 1000 }, mockIdb);

    const fetched = await getAudioDraft(d1.id, mockIdb);
    assert.equal(fetched.id, d1.id);
    assert.equal(fetched.mimeType, 'audio/webm');
    assert.equal(fetched.status, 'pending');

    const listed = await listAudioDrafts(mockIdb);
    assert.deepEqual(listed.map((d) => d.id), [d1.id, d2.id]);

    await deleteAudioDraft(d1.id, mockIdb);
    assert.equal(await getAudioDraft(d1.id, mockIdb), null);

    await clearAudioDrafts(mockIdb);
    assert.deepEqual(await listAudioDrafts(mockIdb), []);
});

test('saveAudioDraft rejects missing blob and invalid status', async () => {
    const mockIdb = createMockIndexedDB();
    await assert.rejects(() => saveAudioDraft({ mimeType: 'audio/webm' }, mockIdb), /blob/i);
    await assert.rejects(
        () => saveAudioDraft({ blob: { type: 'audio/webm', size: 10 }, status: 'unknown' }, mockIdb),
        /Invalid audio draft status/i
    );
});

test('updateAudioDraftStatus executes atomically inside a single readwrite transaction and closes db', async () => {
    const mockIdb = createMockIndexedDB();
    const draft = await saveAudioDraft(
        { blob: { type: 'audio/webm', size: 512 }, durationMs: 2100, createdAt: 1000 },
        mockIdb
    );

    const txBefore = mockIdb.stats.transactionCount;
    const updated = await markAudioDraftUploading(draft.id, mockIdb);

    assert.equal(updated.status, AUDIO_DRAFT_STATUSES.UPLOADING);
    assert.equal(updated.attempts, 1);
    assert.equal(mockIdb.stats.transactionCount - txBefore, 1);
    assert.equal(mockIdb.stats.openCount, mockIdb.stats.closeCount);
});

test('recoverStaleAudioDrafts transitions stuck uploading drafts to failed and listRecoverableAudioDrafts prevents orphans', async () => {
    const mockIdb = createMockIndexedDB();
    const dUploading = await saveAudioDraft(
        { blob: { type: 'audio/webm', size: 300 }, status: AUDIO_DRAFT_STATUSES.UPLOADING, createdAt: 1000, updatedAt: 1000 },
        mockIdb
    );
    const dProcessed = await saveAudioDraft(
        { blob: { type: 'audio/webm', size: 400 }, status: AUDIO_DRAFT_STATUSES.PROCESSED, createdAt: 2000 },
        mockIdb
    );
    const dPending = await saveAudioDraft(
        { blob: { type: 'audio/webm', size: 500 }, status: AUDIO_DRAFT_STATUSES.PENDING, createdAt: 3000 },
        mockIdb
    );

    const recovered = await recoverStaleAudioDrafts({ now: 5000 }, mockIdb);
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].id, dUploading.id);
    assert.equal(recovered[0].status, AUDIO_DRAFT_STATUSES.FAILED);
    assert.match(recovered[0].lastError, /interrupted/i);

    const refetched = await getAudioDraft(dUploading.id, mockIdb);
    assert.equal(refetched.status, AUDIO_DRAFT_STATUSES.FAILED);

    // listRecoverableAudioDrafts surfaces failed, processed, and pending drafts alike
    const recoverable = await listRecoverableAudioDrafts(mockIdb);
    assert.deepEqual(
        recoverable.map((d) => d.id),
        [dUploading.id, dProcessed.id, dPending.id]
    );
});

test('audioDb draft lifecycle helpers transition status, track attempts/errors, filter pending, and complete/discard', async () => {
    const mockIdb = createMockIndexedDB();
    assert.equal(isValidDraftStatus(AUDIO_DRAFT_STATUSES.PENDING), true);
    assert.equal(isValidDraftStatus('bogus'), false);

    const d1 = await saveAudioDraft(
        { blob: { type: 'audio/webm', size: 512 }, durationMs: 2100, createdAt: 1000 },
        mockIdb
    );
    const d2 = await saveAudioDraft(
        { blob: { type: 'audio/mp4', size: 1024 }, durationMs: 3300, createdAt: 2000 },
        mockIdb
    );

    assert.equal(d1.status, AUDIO_DRAFT_STATUSES.PENDING);
    assert.equal(d1.attempts, 0);
    assert.equal(d1.lastError, null);

    const uploading = await markAudioDraftUploading(d1.id, mockIdb);
    assert.equal(uploading.status, AUDIO_DRAFT_STATUSES.UPLOADING);
    assert.equal(uploading.attempts, 1);
    assert.equal(uploading.lastError, null);
    assert.deepEqual(uploading.blob, d1.blob);

    assert.deepEqual((await listPendingAudioDrafts(mockIdb)).map((d) => d.id), [d2.id]);

    const failed = await markAudioDraftFailed(d1.id, new Error('Network offline'), mockIdb);
    assert.equal(failed.status, AUDIO_DRAFT_STATUSES.FAILED);
    assert.equal(failed.lastError, 'Network offline');
    assert.equal(failed.attempts, 1);
    assert.deepEqual((await listPendingAudioDrafts(mockIdb)).map((d) => d.id), [d1.id, d2.id]);

    const retrying = await markAudioDraftUploading(d1.id, mockIdb);
    assert.equal(retrying.attempts, 2);
    assert.equal(retrying.lastError, null);

    const processed = await markAudioDraftProcessed(d1.id, mockIdb);
    assert.equal(processed.status, AUDIO_DRAFT_STATUSES.PROCESSED);
    assert.equal(processed.lastError, null);
    assert.deepEqual((await listPendingAudioDrafts(mockIdb)).map((d) => d.id), [d2.id]);

    const completedKeep = await completeAudioDraft(d2.id, { deleteAfterComplete: false }, mockIdb);
    assert.equal(completedKeep.status, AUDIO_DRAFT_STATUSES.PROCESSED);
    assert.ok(await getAudioDraft(d2.id, mockIdb));

    const completedDelete = await completeAudioDraft(d1.id, undefined, mockIdb);
    assert.deepEqual(completedDelete, { id: d1.id, deleted: true });
    assert.equal(await getAudioDraft(d1.id, mockIdb), null);

    await discardAudioDraft(d2.id, mockIdb);
    assert.equal(await getAudioDraft(d2.id, mockIdb), null);

    assert.equal(await updateAudioDraftStatus('missing-id', AUDIO_DRAFT_STATUSES.FAILED, {}, mockIdb), null);
    await assert.rejects(
        () => updateAudioDraftStatus(d1.id, 'not-a-status', {}, mockIdb),
        /Invalid audio draft status/i
    );
});
