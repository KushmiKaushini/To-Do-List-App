import test from 'node:test';
import assert from 'node:assert/strict';
import {
    PREFERRED_AUDIO_MIME_TYPES,
    RECORDER_STATES,
    negotiateAudioMimeType,
    isVoiceRecordingSupported,
    stopMediaStream,
    createVoiceRecorder
} from '../js/services/recorder.js';
import {
    AUDIO_DRAFT_STATUSES,
    getAudioDraft,
    listAudioDrafts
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
                    return makeRequest(() => {
                        records.set(record.id, record);
                        finish();
                        return record.id;
                    });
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

function createFakeStream() {
    const tracks = [
        { stopped: false, stop() { this.stopped = true; } },
        { stopped: false, stop() { this.stopped = true; } }
    ];
    return {
        tracks,
        getTracks: () => tracks
    };
}

function createFakeMediaRecorderClass({ supportedTypes = ['audio/webm;codecs=opus'], onInstance } = {}) {
    const supportedSet = new Set(supportedTypes);
    return class FakeMediaRecorder {
        static isTypeSupported(type) {
            return supportedSet.has(type);
        }

        constructor(stream, options = {}) {
            this.stream = stream;
            this.mimeType = options.mimeType || 'audio/webm';
            this.state = 'inactive';
            this.ondataavailable = null;
            this.onstop = null;
            this.onerror = null;
            if (onInstance) onInstance(this);
        }

        start() {
            this.state = 'recording';
        }

        stop() {
            if (this.state === 'inactive') return;
            this.state = 'inactive';
            queueMicrotask(() => {
                if (this.ondataavailable) {
                    this.ondataavailable({
                        data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: this.mimeType })
                    });
                }
                if (this.onstop) {
                    this.onstop();
                }
            });
        }

        emitError(error) {
            if (this.onerror) {
                this.onerror({ error });
            }
        }
    };
}

test('negotiateAudioMimeType selects preferred MIME types in priority order', () => {
    assert.deepEqual(PREFERRED_AUDIO_MIME_TYPES, [
        'audio/webm;codecs=opus',
        'audio/mp4',
        'audio/webm'
    ]);

    assert.equal(
        negotiateAudioMimeType({ isTypeSupported: (t) => t === 'audio/webm;codecs=opus' || t === 'audio/mp4' }),
        'audio/webm;codecs=opus'
    );
    assert.equal(
        negotiateAudioMimeType({ isTypeSupported: (t) => t === 'audio/mp4' || t === 'audio/webm' }),
        'audio/mp4'
    );
    assert.equal(
        negotiateAudioMimeType({ isTypeSupported: (t) => t === 'audio/webm' }),
        'audio/webm'
    );
    assert.equal(
        negotiateAudioMimeType({ isTypeSupported: () => false }),
        ''
    );
    assert.equal(negotiateAudioMimeType(null), '');
});

test('isVoiceRecordingSupported and stopMediaStream handle edge cases safely', () => {
    assert.equal(isVoiceRecordingSupported({ mediaDevices: null, MediaRecorderCtor: null }), false);
    assert.equal(
        isVoiceRecordingSupported({
            mediaDevices: { getUserMedia: () => {} },
            MediaRecorderCtor: class {}
        }),
        true
    );

    const stopped = [];
    const faultyStream = {
        getTracks: () => [
            { stop() { throw new Error('track 1 failed'); } },
            { stop() { stopped.push('track2'); } }
        ]
    };
    assert.doesNotThrow(() => stopMediaStream(faultyStream));
    assert.deepEqual(stopped, ['track2']);
});

test('createVoiceRecorder records audio, emits timer/state callbacks, cleans tracks, and saves IndexedDB draft', async () => {
    const mockIdb = createMockIndexedDB();
    const fakeStream = createFakeStream();
    const states = [];
    const elapsedTicks = [];
    const savedCallbacks = [];
    let currentTime = 1000;

    const FakeMediaRecorder = createFakeMediaRecorderClass({
        supportedTypes: ['audio/mp4', 'audio/webm']
    });

    const recorder = createVoiceRecorder({
        maxDurationMs: 5000,
        timerIntervalMs: 25,
        mediaDevices: { getUserMedia: async () => fakeStream },
        MediaRecorderCtor: FakeMediaRecorder,
        indexedDBImpl: mockIdb,
        now: () => currentTime,
        onStateChange: (s) => states.push(s),
        onElapsed: (ms, info) => elapsedTicks.push({ ms, remainingMs: info.remainingMs }),
        onDraftSaved: (res) => savedCallbacks.push(res)
    });

    const started = await recorder.start();
    assert.equal(started.mimeType, 'audio/mp4');
    assert.equal(recorder.isRecording(), true);

    currentTime = 2400;
    const capture = await recorder.stop();

    assert.equal(typeof capture.draftId, 'string');
    assert.ok(capture.draftId.length > 0);
    assert.equal(capture.mimeType, 'audio/mp4');
    assert.equal(capture.durationMs, 1400);
    assert.equal(capture.maxDurationReached, false);
    assert.equal(recorder.getState(), RECORDER_STATES.IDLE);

    // Every track on the media stream must be stopped
    assert.equal(fakeStream.tracks.every((t) => t.stopped), true);

    // Draft is saved in IndexedDB with pending status and binary blob
    const persisted = await getAudioDraft(capture.draftId, mockIdb);
    assert.ok(persisted);
    assert.equal(persisted.id, capture.draftId);
    assert.equal(persisted.status, AUDIO_DRAFT_STATUSES.PENDING);
    assert.equal(persisted.mimeType, 'audio/mp4');
    assert.equal(persisted.blob.size, 4);

    assert.deepEqual(states, [
        RECORDER_STATES.REQUESTING,
        RECORDER_STATES.RECORDING,
        RECORDER_STATES.STOPPING,
        RECORDER_STATES.SAVING,
        RECORDER_STATES.IDLE
    ]);
    assert.equal(elapsedTicks[0].ms, 0);
    assert.equal(elapsedTicks[elapsedTicks.length - 1].ms, 1400);
    assert.equal(savedCallbacks.length, 1);
    assert.equal(savedCallbacks[0].draftId, capture.draftId);
});

test('createVoiceRecorder enforces maxDurationMs guard and auto-saves draft', async () => {
    const mockIdb = createMockIndexedDB();
    const fakeStream = createFakeStream();
    let maxReachedPayload = null;
    let savedResult = null;
    let currentTime = 5000;

    const FakeMediaRecorder = createFakeMediaRecorderClass({
        supportedTypes: ['audio/webm;codecs=opus']
    });

    const recorder = createVoiceRecorder({
        maxDurationMs: 40,
        timerIntervalMs: 15,
        mediaDevices: { getUserMedia: async () => fakeStream },
        MediaRecorderCtor: FakeMediaRecorder,
        indexedDBImpl: mockIdb,
        now: () => currentTime,
        onMaxDurationReached: (info) => {
            maxReachedPayload = info;
        },
        onDraftSaved: (res) => {
            savedResult = res;
        }
    });

    await recorder.start();
    currentTime = 5040;

    await new Promise((resolve) => setTimeout(resolve, 90));

    assert.ok(maxReachedPayload);
    assert.equal(maxReachedPayload.maxDurationMs, 40);
    const completion = await maxReachedPayload.completionPromise;
    assert.equal(completion.maxDurationReached, true);
    assert.ok(savedResult);
    assert.equal(savedResult.draftId, completion.draftId);
    assert.equal(fakeStream.tracks.every((t) => t.stopped), true);
    assert.equal(recorder.getState(), RECORDER_STATES.IDLE);

    const persisted = await getAudioDraft(completion.draftId, mockIdb);
    assert.ok(persisted);
    assert.equal(persisted.status, AUDIO_DRAFT_STATUSES.PENDING);
});

test('createVoiceRecorder cleans up tracks and skips IndexedDB draft on cancel and error', async () => {
    const mockIdb = createMockIndexedDB();
    const cancelStream = createFakeStream();
    let activeInstance = null;

    const FakeMediaRecorder = createFakeMediaRecorderClass({
        onInstance: (inst) => {
            activeInstance = inst;
        }
    });

    // 1. Cancel during active recording
    const recorder = createVoiceRecorder({
        maxDurationMs: 5000,
        timerIntervalMs: 25,
        mediaDevices: { getUserMedia: async () => cancelStream },
        MediaRecorderCtor: FakeMediaRecorder,
        indexedDBImpl: mockIdb
    });

    await recorder.start();
    recorder.cancel();

    // Give microtasks a turn to ensure no late onstop saves anything
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(cancelStream.tracks.every((t) => t.stopped), true);
    assert.equal(recorder.getState(), RECORDER_STATES.IDLE);
    assert.deepEqual(await listAudioDrafts(mockIdb), []);

    // 2. Error during recording cleans up tracks, emits onError, and does not save draft
    const errorStream = createFakeStream();
    const errors = [];
    const errorRecorder = createVoiceRecorder({
        maxDurationMs: 5000,
        timerIntervalMs: 25,
        mediaDevices: { getUserMedia: async () => errorStream },
        MediaRecorderCtor: FakeMediaRecorder,
        indexedDBImpl: mockIdb,
        onError: (err) => errors.push(err)
    });

    await errorRecorder.start();
    activeInstance.emitError(new Error('Hardware encoder failure'));

    assert.equal(errorStream.tracks.every((t) => t.stopped), true);
    assert.equal(errorRecorder.getState(), RECORDER_STATES.ERROR);
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /Hardware encoder failure/);
    assert.deepEqual(await listAudioDrafts(mockIdb), []);

    // 3. Cancel while getUserMedia permission is pending stops stream immediately upon resolution
    let resolveGum;
    const lateStream = createFakeStream();
    const pendingRecorder = createVoiceRecorder({
        mediaDevices: {
            getUserMedia: () => new Promise((res) => { resolveGum = res; })
        },
        MediaRecorderCtor: FakeMediaRecorder,
        indexedDBImpl: mockIdb
    });

    const startPromise = pendingRecorder.start();
    pendingRecorder.cancel();
    resolveGum(lateStream);

    await assert.rejects(() => startPromise, /cancelled/i);
    assert.equal(lateStream.tracks.every((t) => t.stopped), true);
    assert.equal(pendingRecorder.getState(), RECORDER_STATES.IDLE);
});
