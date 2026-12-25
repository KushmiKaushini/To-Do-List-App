import test from 'node:test';
import assert from 'node:assert/strict';
import {
    DEFAULT_VOICE_ENDPOINT,
    DEFAULT_TIMEOUT_MS,
    MAX_AUDIO_UPLOAD_BYTES,
    VOICE_CLIENT_HEADER,
    VOICE_CLIENT_HEADER_VALUE,
    AiClientError,
    validateExtractTasksResponse,
    extractTasksFromAudio,
    uploadAudioDraft
} from '../js/services/aiClient.js';
import {
    AUDIO_DRAFT_STATUSES,
    saveAudioDraft,
    getAudioDraft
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
            let pending = 0;
            let aborted = false;
            const tx = {
                oncomplete: null,
                onerror: null,
                onabort: null,
                abort() {
                    aborted = true;
                    queueMicrotask(() => tx.onabort && tx.onabort());
                }
            };
            const schedule = (fn) => {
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
                                if (pending === 0 && !aborted && tx.oncomplete) tx.oncomplete();
                            });
                        }
                    }
                });
                return req;
            };
            const store = {
                put: (record) => schedule(() => { records.set(record.id, record); return record.id; }),
                get: (id) => schedule(() => records.get(id)),
                getAll: () => schedule(() => [...records.values()]),
                delete: (id) => schedule(() => { records.delete(id); }),
                clear: () => schedule(() => { records.clear(); })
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

function makeAudioBlob(type = 'audio/webm;codecs=opus') {
    return new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02])], { type });
}

test('validateExtractTasksResponse accepts valid contract and strips unexpected properties', () => {
    const res = validateExtractTasksResponse({
        transcriptSnippet: 'Buy milk tomorrow and submit expense report.',
        extraTopLevel: 'ignored',
        tasks: [
            {
                title: '  Buy milk  ',
                description: '2% organic',
                dueDate: '2026-12-26',
                confidence: 0.95,
                injectedField: 'should-be-stripped'
            },
            {
                title: 'Submit expense report',
                description: '',
                dueDate: '',
                confidence: 0
            },
            {
                title: 'Confirm meeting',
                description: 'With design team',
                dueDate: '2026-12-27',
                confidence: 1
            }
        ]
    });

    assert.equal(res.valid, true);
    assert.deepEqual(res.data, {
        transcriptSnippet: 'Buy milk tomorrow and submit expense report.',
        tasks: [
            {
                title: 'Buy milk',
                description: '2% organic',
                dueDate: '2026-12-26',
                confidence: 0.95
            },
            {
                title: 'Submit expense report',
                description: '',
                dueDate: '',
                confidence: 0
            },
            {
                title: 'Confirm meeting',
                description: 'With design team',
                dueDate: '2026-12-27',
                confidence: 1
            }
        ]
    });

    // Empty tasks list is valid when no actionable tasks were detected
    const emptyRes = validateExtractTasksResponse({ transcriptSnippet: '', tasks: [] });
    assert.equal(emptyRes.valid, true);
    assert.deepEqual(emptyRes.data, { transcriptSnippet: '', tasks: [] });
});

test('validateExtractTasksResponse rejects malformed payloads and invalid task fields', () => {
    const invalidPayloads = [
        null,
        undefined,
        [],
        'not-an-object',
        { tasks: [] }, // missing transcriptSnippet
        { transcriptSnippet: 123, tasks: [] },
        { transcriptSnippet: 'ok', tasks: 'not-an-array' },
        { transcriptSnippet: 'ok', tasks: [null] },
        { transcriptSnippet: 'ok', tasks: [{ title: '   ', description: '', dueDate: '', confidence: 0.5 }] },
        { transcriptSnippet: 'ok', tasks: [{ title: 'Task', description: 42, dueDate: '', confidence: 0.5 }] },
        { transcriptSnippet: 'ok', tasks: [{ title: 'Task', description: '', dueDate: null, confidence: 0.5 }] },
        { transcriptSnippet: 'ok', tasks: [{ title: 'Task', description: '', dueDate: '', confidence: '0.8' }] },
        { transcriptSnippet: 'ok', tasks: [{ title: 'Task', description: '', dueDate: '', confidence: -0.01 }] },
        { transcriptSnippet: 'ok', tasks: [{ title: 'Task', description: '', dueDate: '', confidence: 1.01 }] },
        { transcriptSnippet: 'ok', tasks: [{ title: 'Task', description: '', dueDate: '', confidence: Number.NaN }] },
        { transcriptSnippet: 'ok', tasks: [{ title: 'Task', description: '', dueDate: '', confidence: Infinity }] }
    ];

    for (const payload of invalidPayloads) {
        const res = validateExtractTasksResponse(payload);
        assert.equal(res.valid, false, `Expected invalid for payload: ${JSON.stringify(payload)}`);
        assert.equal(typeof res.error, 'string');
        assert.ok(res.error.length > 0);
    }
});

test('extractTasksFromAudio sends FormData with audio field and returns validated response', async () => {
    let capturedUrl;
    let capturedInit;
    const expectedPayload = {
        transcriptSnippet: 'Call dentist on Monday.',
        tasks: [
            {
                title: 'Call dentist',
                description: 'Schedule annual checkup',
                dueDate: '2026-12-28',
                confidence: 0.92
            }
        ]
    };

    const fetchImpl = async (url, init) => {
        capturedUrl = url;
        capturedInit = init;
        return new Response(JSON.stringify(expectedPayload), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
        });
    };

    const blob = makeAudioBlob('audio/mp4');
    const result = await extractTasksFromAudio(blob, { fetchImpl });

    assert.equal(DEFAULT_TIMEOUT_MS, 30_000);
    assert.equal(capturedUrl, DEFAULT_VOICE_ENDPOINT);
    assert.equal(capturedInit.method, 'POST');
    assert.equal(capturedInit.headers[VOICE_CLIENT_HEADER], VOICE_CLIENT_HEADER_VALUE);
    assert.ok(capturedInit.body instanceof FormData);
    assert.ok(capturedInit.signal instanceof AbortSignal);

    const uploadedFile = capturedInit.body.get('audio');
    assert.ok(uploadedFile instanceof Blob);
    assert.equal(uploadedFile.name, 'voice-note.m4a');
    assert.equal(uploadedFile.size, blob.size);
    assert.deepEqual(result, expectedPayload);
});

test('extractTasksFromAudio rejects empty or non-Blob input before network call', async () => {
    let fetchCalled = false;
    const fetchImpl = async () => {
        fetchCalled = true;
        return new Response('{}', { status: 200 });
    };

    await assert.rejects(
        () => extractTasksFromAudio(new Blob([], { type: 'audio/webm' }), { fetchImpl }),
        (err) => err instanceof AiClientError && err.code === 'INVALID_INPUT'
    );

    await assert.rejects(
        () => extractTasksFromAudio({ size: 10, type: 'audio/webm' }, { fetchImpl }),
        (err) => err instanceof AiClientError && err.code === 'INVALID_INPUT'
    );

    const oversized = new Blob([new Uint8Array(MAX_AUDIO_UPLOAD_BYTES + 1)], { type: 'audio/webm' });
    await assert.rejects(
        () => extractTasksFromAudio(oversized, { fetchImpl }),
        (err) => err instanceof AiClientError && err.code === 'PAYLOAD_TOO_LARGE'
    );

    assert.equal(fetchCalled, false);
});

test('extractTasksFromAudio surfaces HTTP error responses (413, 415, 500)', async () => {
    const makeFetch = (status, body, contentType = 'application/json') => async () =>
        new Response(body, { status, headers: { 'Content-Type': contentType } });

    await assert.rejects(
        () =>
            extractTasksFromAudio(makeAudioBlob(), {
                fetchImpl: makeFetch(413, JSON.stringify({ error: 'Audio file exceeds maximum allowed size of 10 MB.' }))
            }),
        (err) =>
            err instanceof AiClientError &&
            err.code === 'HTTP_ERROR' &&
            err.status === 413 &&
            /10 MB/i.test(err.message)
    );

    await assert.rejects(
        () =>
            extractTasksFromAudio(makeAudioBlob(), {
                fetchImpl: makeFetch(415, JSON.stringify({ error: 'Only audio/* MIME types are accepted.' }))
            }),
        (err) => err instanceof AiClientError && err.code === 'HTTP_ERROR' && err.status === 415
    );

    await assert.rejects(
        () =>
            extractTasksFromAudio(makeAudioBlob(), {
                fetchImpl: makeFetch(502, 'Bad Gateway', 'text/plain')
            }),
        (err) =>
            err instanceof AiClientError &&
            err.code === 'HTTP_ERROR' &&
            err.status === 502 &&
            /Bad Gateway/i.test(err.message)
    );
});

test('extractTasksFromAudio rejects invalid JSON and schema violations on HTTP 200', async () => {
    await assert.rejects(
        () =>
            extractTasksFromAudio(makeAudioBlob(), {
                fetchImpl: async () => new Response('not-json', { status: 200 })
            }),
        (err) => err instanceof AiClientError && err.code === 'INVALID_JSON'
    );

    await assert.rejects(
        () =>
            extractTasksFromAudio(makeAudioBlob(), {
                fetchImpl: async () =>
                    new Response(
                        JSON.stringify({
                            transcriptSnippet: 'ok',
                            tasks: [{ title: 'Missing confidence', description: '', dueDate: '' }]
                        }),
                        { status: 200 }
                    )
            }),
        (err) => err instanceof AiClientError && err.code === 'INVALID_RESPONSE'
    );
});

test('extractTasksFromAudio aborts via timeoutMs and respects external AbortSignal', async () => {
    const slowFetch = (_url, { signal }) =>
        new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => {
                const abortErr = new Error('Aborted');
                abortErr.name = 'AbortError';
                reject(abortErr);
            });
        });

    await assert.rejects(
        () => extractTasksFromAudio(makeAudioBlob(), { timeoutMs: 30, fetchImpl: slowFetch }),
        (err) => err instanceof AiClientError && err.code === 'TIMEOUT'
    );

    const externalController = new AbortController();
    setTimeout(() => externalController.abort(new Error('User cancelled')), 20);

    await assert.rejects(
        () =>
            extractTasksFromAudio(makeAudioBlob(), {
                timeoutMs: 5000,
                signal: externalController.signal,
                fetchImpl: slowFetch
            }),
        (err) => err instanceof AiClientError && err.code === 'ABORTED'
    );

    // Pre-aborted signal fails immediately without invoking fetch
    const preAborted = new AbortController();
    preAborted.abort();
    let fetchInvoked = false;
    await assert.rejects(
        () =>
            extractTasksFromAudio(makeAudioBlob(), {
                signal: preAborted.signal,
                fetchImpl: async () => {
                    fetchInvoked = true;
                    return new Response('{}', { status: 200 });
                }
            }),
        (err) => err instanceof AiClientError && err.code === 'ABORTED'
    );
    assert.equal(fetchInvoked, false);
});

test('uploadAudioDraft updates IndexedDB lifecycle on failure, retry success, and deleteOnSuccess', async () => {
    const mockIdb = createMockIndexedDB();
    const saved = await saveAudioDraft(
        { blob: makeAudioBlob(), mimeType: 'audio/webm;codecs=opus', durationMs: 3200 },
        mockIdb
    );

    // First attempt fails with HTTP 500 -> draft marked failed with attempts=1
    await assert.rejects(
        () =>
            uploadAudioDraft(saved.id, {
                indexedDBImpl: mockIdb,
                fetchImpl: async () =>
                    new Response(JSON.stringify({ error: 'Upstream timeout' }), { status: 500 })
            }),
        (err) => err instanceof AiClientError && err.code === 'HTTP_ERROR' && err.status === 500
    );

    const afterFail = await getAudioDraft(saved.id, mockIdb);
    assert.equal(afterFail.status, AUDIO_DRAFT_STATUSES.FAILED);
    assert.equal(afterFail.attempts, 1);
    assert.match(afterFail.lastError, /Upstream timeout/);

    // Retry succeeds -> draft marked processed with attempts=2 and lastError cleared
    const okPayload = {
        transcriptSnippet: 'Pay utility bill',
        tasks: [{ title: 'Pay utility bill', description: '', dueDate: '2026-12-30', confidence: 0.88 }]
    };
    const uploadResult = await uploadAudioDraft(saved.id, {
        indexedDBImpl: mockIdb,
        fetchImpl: async () => new Response(JSON.stringify(okPayload), { status: 200 })
    });

    assert.equal(uploadResult.draftId, saved.id);
    assert.equal(uploadResult.deleted, false);
    assert.deepEqual(uploadResult.tasks, okPayload.tasks);

    const afterSuccess = await getAudioDraft(saved.id, mockIdb);
    assert.equal(afterSuccess.status, AUDIO_DRAFT_STATUSES.PROCESSED);
    assert.equal(afterSuccess.attempts, 2);
    assert.equal(afterSuccess.lastError, null);

    // Optional deleteOnSuccess removes draft from IndexedDB after upload
    const saved2 = await saveAudioDraft({ blob: makeAudioBlob(), durationMs: 1500 }, mockIdb);
    const deletedResult = await uploadAudioDraft(saved2.id, {
        indexedDBImpl: mockIdb,
        deleteOnSuccess: true,
        fetchImpl: async () => new Response(JSON.stringify(okPayload), { status: 200 })
    });
    assert.equal(deletedResult.deleted, true);
    assert.equal(await getAudioDraft(saved2.id, mockIdb), null);

    // Missing draft throws DRAFT_NOT_FOUND
    await assert.rejects(
        () => uploadAudioDraft('non-existent-id', { indexedDBImpl: mockIdb }),
        (err) => err instanceof AiClientError && err.code === 'DRAFT_NOT_FOUND'
    );
});
