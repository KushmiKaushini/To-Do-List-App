import test from 'node:test';
import assert from 'node:assert/strict';
import {
    isAudioDbSupported,
    saveAudioDraft,
    getAudioDraft,
    listAudioDrafts,
    deleteAudioDraft,
    clearAudioDrafts
} from '../js/storage/audioDb.js';

function createMockIndexedDB() {
    const records = new Map();

    const makeRequest = (fn) => {
        const req = { result: undefined, error: null, onsuccess: null, onerror: null };
        queueMicrotask(() => {
            try {
                req.result = fn();
                if (req.onsuccess) req.onsuccess({ target: req });
            } catch (err) {
                req.error = err;
                if (req.onerror) req.onerror({ target: req });
            }
        });
        return req;
    };

    const db = {
        objectStoreNames: { contains: () => true },
        close() {},
        transaction() {
            const tx = { oncomplete: null, onerror: null, onabort: null };
            const finish = () => queueMicrotask(() => tx.oncomplete && tx.oncomplete());
            const store = {
                put(record) {
                    const req = makeRequest(() => {
                        records.set(record.id, record);
                        finish();
                        return record.id;
                    });
                    return req;
                },
                get(id) {
                    return makeRequest(() => {
                        const val = records.get(id);
                        finish();
                        return val;
                    });
                },
                getAll() {
                    return makeRequest(() => {
                        const all = [...records.values()];
                        finish();
                        return all;
                    });
                },
                delete(id) {
                    return makeRequest(() => {
                        records.delete(id);
                        finish();
                    });
                },
                clear() {
                    return makeRequest(() => {
                        records.clear();
                        finish();
                    });
                }
            };
            tx.objectStore = () => store;
            return tx;
        }
    };

    return {
        open() {
            const req = { result: db, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
            queueMicrotask(() => {
                if (req.onupgradeneeded) req.onupgradeneeded({ target: req });
                if (req.onsuccess) req.onsuccess({ target: req });
            });
            return req;
        }
    };
}

test('isAudioDbSupported detects availability safely', () => {
    assert.equal(isAudioDbSupported(null), false);
    assert.equal(isAudioDbSupported({}), false);
    assert.equal(isAudioDbSupported(createMockIndexedDB()), true);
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

test('saveAudioDraft rejects missing blob', async () => {
    const mockIdb = createMockIndexedDB();
    await assert.rejects(() => saveAudioDraft({ mimeType: 'audio/webm' }, mockIdb), /blob/i);
});
