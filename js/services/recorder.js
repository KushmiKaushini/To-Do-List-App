import { AUDIO_DRAFT_STATUSES, saveAudioDraft } from '../storage/audioDb.js';

export const PREFERRED_AUDIO_MIME_TYPES = Object.freeze([
    'audio/webm;codecs=opus',
    'audio/mp4',
    'audio/webm'
]);

export const DEFAULT_MAX_DURATION_MS = 120_000;
export const DEFAULT_TIMER_INTERVAL_MS = 250;

export const RECORDER_STATES = Object.freeze({
    IDLE: 'idle',
    REQUESTING: 'requesting',
    RECORDING: 'recording',
    STOPPING: 'stopping',
    SAVING: 'saving',
    ERROR: 'error'
});

/**
 * Negotiate the best supported audio MIME type for MediaRecorder.
 * Returns empty string if none of the preferred candidates are explicitly supported,
 * allowing MediaRecorder to choose its platform default.
 */
export function negotiateAudioMimeType(
    MediaRecorderCtor = globalThis.MediaRecorder,
    candidates = PREFERRED_AUDIO_MIME_TYPES
) {
    if (!MediaRecorderCtor || typeof MediaRecorderCtor.isTypeSupported !== 'function') {
        return '';
    }

    for (const mimeType of candidates) {
        if (typeof mimeType !== 'string' || !mimeType) continue;
        try {
            if (MediaRecorderCtor.isTypeSupported(mimeType)) {
                return mimeType;
            }
        } catch {
            // Ignore platform quirks and try next candidate
        }
    }

    return '';
}

export function isVoiceRecordingSupported({
    mediaDevices = globalThis.navigator?.mediaDevices,
    MediaRecorderCtor = globalThis.MediaRecorder
} = {}) {
    return Boolean(
        mediaDevices &&
        typeof mediaDevices.getUserMedia === 'function' &&
        typeof MediaRecorderCtor === 'function'
    );
}

/**
 * Guaranteed track/stream cleanup helper.
 */
export function stopMediaStream(stream) {
    if (!stream || typeof stream.getTracks !== 'function') return;
    const tracks = stream.getTracks();
    if (!Array.isArray(tracks)) return;

    for (const track of tracks) {
        try {
            if (track && typeof track.stop === 'function') {
                track.stop();
            }
        } catch {
            // Never let one failing track prevent stopping remaining tracks
        }
    }
}

function safeInvoke(fn, ...args) {
    if (typeof fn !== 'function') return;
    try {
        fn(...args);
    } catch (err) {
        console.error('Recorder callback error:', err);
    }
}

function createRecorderError(message, code, cause) {
    const err = new Error(message);
    err.name = 'VoiceRecorderError';
    err.code = code;
    if (cause !== undefined) {
        err.cause = cause;
    }
    return err;
}

/**
 * Create a client-side voice recorder wrapping getUserMedia + MediaRecorder.
 * Every completed capture is persisted as an IndexedDB draft via audioDb.js
 * (returning draftId) before upload, keeping binary audio out of localStorage.
 */
export function createVoiceRecorder({
    maxDurationMs = DEFAULT_MAX_DURATION_MS,
    timerIntervalMs = DEFAULT_TIMER_INTERVAL_MS,
    timesliceMs = 0,
    audioConstraints = true,
    preferredMimeTypes = PREFERRED_AUDIO_MIME_TYPES,
    onStateChange = null,
    onElapsed = null,
    onMaxDurationReached = null,
    onDraftSaved = null,
    onError = null,
    mediaDevices = globalThis.navigator?.mediaDevices,
    MediaRecorderCtor = globalThis.MediaRecorder,
    BlobCtor = globalThis.Blob,
    indexedDBImpl = globalThis.indexedDB,
    saveDraft = saveAudioDraft,
    getAccountId = null,
    now = () => Date.now(),
    setIntervalFn = globalThis.setInterval,
    clearIntervalFn = globalThis.clearInterval,
    setTimeoutFn = globalThis.setTimeout,
    clearTimeoutFn = globalThis.clearTimeout
} = {}) {
    if (typeof maxDurationMs !== 'number' || !Number.isFinite(maxDurationMs) || maxDurationMs <= 0) {
        throw new RangeError('maxDurationMs must be a positive finite number.');
    }
    if (typeof timerIntervalMs !== 'number' || !Number.isFinite(timerIntervalMs) || timerIntervalMs <= 0) {
        throw new RangeError('timerIntervalMs must be a positive finite number.');
    }

    let state = RECORDER_STATES.IDLE;
    let sessionId = 0;
    let activeStream = null;
    let mediaRecorder = null;
    let negotiatedMimeType = '';
    let chunks = [];
    let startedAt = 0;
    let elapsedIntervalId = null;
    let maxDurationTimeoutId = null;
    let maxDurationReached = false;
    let pendingStop = null;

    function setState(nextState, detail = {}) {
        state = nextState;
        safeInvoke(onStateChange, nextState, detail);
    }

    function clearTimers() {
        if (elapsedIntervalId !== null) {
            clearIntervalFn(elapsedIntervalId);
            elapsedIntervalId = null;
        }
        if (maxDurationTimeoutId !== null) {
            clearTimeoutFn(maxDurationTimeoutId);
            maxDurationTimeoutId = null;
        }
    }

    function cleanupResources() {
        clearTimers();
        if (activeStream) {
            const streamToStop = activeStream;
            activeStream = null;
            stopMediaStream(streamToStop);
        }
        if (mediaRecorder) {
            mediaRecorder.ondataavailable = null;
            mediaRecorder.onstop = null;
            mediaRecorder.onerror = null;
            mediaRecorder = null;
        }
        chunks = [];
    }

    function getElapsedMs() {
        if (
            state !== RECORDER_STATES.RECORDING &&
            state !== RECORDER_STATES.STOPPING &&
            state !== RECORDER_STATES.SAVING
        ) {
            return 0;
        }
        return Math.max(0, now() - startedAt);
    }

    function emitElapsed(elapsedMs) {
        const clamped = Math.max(0, elapsedMs);
        safeInvoke(onElapsed, clamped, {
            remainingMs: Math.max(0, maxDurationMs - clamped),
            maxDurationMs
        });
    }

    function ensurePendingStop() {
        if (!pendingStop) {
            let resolve;
            let reject;
            const promise = new Promise((res, rej) => {
                resolve = res;
                reject = rej;
            });
            pendingStop = { promise, resolve, reject };
        }
        return pendingStop;
    }

    function settlePendingStop(type, value) {
        if (!pendingStop) return;
        const current = pendingStop;
        pendingStop = null;
        if (type === 'resolve') {
            current.resolve(value);
        } else {
            current.reject(value);
        }
    }

    async function start() {
        if (state !== RECORDER_STATES.IDLE && state !== RECORDER_STATES.ERROR) {
            throw createRecorderError(`Cannot start recording while recorder is "${state}".`, 'INVALID_STATE');
        }

        if (!isVoiceRecordingSupported({ mediaDevices, MediaRecorderCtor })) {
            const err = createRecorderError(
                'Voice recording is not supported in this browser or environment.',
                'UNSUPPORTED'
            );
            setState(RECORDER_STATES.ERROR, { error: err });
            safeInvoke(onError, err);
            throw err;
        }

        const currentSession = ++sessionId;
        maxDurationReached = false;
        chunks = [];
        setState(RECORDER_STATES.REQUESTING);

        let stream;
        try {
            stream = await mediaDevices.getUserMedia({ audio: audioConstraints });
        } catch (cause) {
            if (currentSession !== sessionId) {
                throw createRecorderError('Recording was cancelled while requesting microphone permission.', 'CANCELLED');
            }
            const err = createRecorderError(
                cause?.message || 'Microphone access denied or unavailable.',
                'PERMISSION_ERROR',
                cause
            );
            setState(RECORDER_STATES.ERROR, { error: err });
            safeInvoke(onError, err);
            throw err;
        }

        // Handle cancel() called while getUserMedia was pending
        if (currentSession !== sessionId) {
            stopMediaStream(stream);
            throw createRecorderError('Recording was cancelled while requesting microphone permission.', 'CANCELLED');
        }

        activeStream = stream;
        negotiatedMimeType = negotiateAudioMimeType(MediaRecorderCtor, preferredMimeTypes);

        let recorder;
        try {
            const recorderOptions = negotiatedMimeType ? { mimeType: negotiatedMimeType } : undefined;
            recorder = new MediaRecorderCtor(stream, recorderOptions);
        } catch (cause) {
            cleanupResources();
            const err = createRecorderError(
                cause?.message || 'Failed to initialize MediaRecorder.',
                'INIT_ERROR',
                cause
            );
            setState(RECORDER_STATES.ERROR, { error: err });
            safeInvoke(onError, err);
            throw err;
        }

        mediaRecorder = recorder;

        recorder.ondataavailable = (event) => {
            if (currentSession !== sessionId) return;
            if (event && event.data && event.data.size > 0) {
                chunks.push(event.data);
            }
        };

        recorder.onerror = (event) => {
            if (currentSession !== sessionId) return;
            sessionId += 1;
            const rawError = event?.error || new Error('MediaRecorder encountered an error.');
            const err = createRecorderError(rawError.message || 'MediaRecorder error.', 'RECORDER_ERROR', rawError);

            try {
                if (recorder.state && recorder.state !== 'inactive') {
                    recorder.stop();
                }
            } catch {
                // Ignore secondary stop errors during error recovery
            }

            cleanupResources();
            setState(RECORDER_STATES.ERROR, { error: err });
            safeInvoke(onError, err);
            settlePendingStop('reject', err);
        };

        recorder.onstop = async () => {
            if (currentSession !== sessionId) return;

            const capturedChunks = chunks.slice();
            const resolvedMimeType =
                recorder.mimeType ||
                negotiatedMimeType ||
                capturedChunks[0]?.type ||
                'audio/webm';
            const durationMs = Math.max(0, now() - startedAt);
            const hitMaxDuration = maxDurationReached;

            // Always release mic tracks and timers as soon as recording stops
            cleanupResources();
            emitElapsed(durationMs);

            try {
                const blob = new BlobCtor(capturedChunks, { type: resolvedMimeType });
                if (!blob || typeof blob.size !== 'number' || blob.size === 0) {
                    throw createRecorderError('Recorded audio is empty.', 'EMPTY_RECORDING');
                }

                setState(RECORDER_STATES.SAVING, { durationMs, mimeType: resolvedMimeType });

                const accountId = typeof getAccountId === 'function' ? getAccountId() : null;
                const savedDraft = await saveDraft(
                    {
                        accountId,
                        blob,
                        mimeType: resolvedMimeType,
                        durationMs,
                        createdAt: now(),
                        status: AUDIO_DRAFT_STATUSES.PENDING
                    },
                    indexedDBImpl
                );

                // Check if cancelled while saving
                if (currentSession !== sessionId) {
                    return;
                }

                const result = {
                    draftId: savedDraft.id,
                    draft: savedDraft,
                    blob: savedDraft.blob,
                    mimeType: savedDraft.mimeType,
                    durationMs: savedDraft.durationMs,
                    createdAt: savedDraft.createdAt,
                    maxDurationReached: hitMaxDuration
                };

                setState(RECORDER_STATES.IDLE, { draftId: result.draftId });
                safeInvoke(onDraftSaved, result);
                settlePendingStop('resolve', result);
            } catch (cause) {
                if (currentSession !== sessionId) {
                    return;
                }
                const err =
                    cause && cause.name === 'VoiceRecorderError'
                        ? cause
                        : createRecorderError(
                            cause?.message || 'Failed to save audio draft to IndexedDB.',
                            'DRAFT_SAVE_ERROR',
                            cause
                        );
                setState(RECORDER_STATES.ERROR, { error: err });
                safeInvoke(onError, err);
                settlePendingStop('reject', err);
            }
        };

        try {
            if (typeof timesliceMs === 'number' && timesliceMs > 0) {
                recorder.start(timesliceMs);
            } else {
                recorder.start();
            }
        } catch (cause) {
            sessionId += 1;
            cleanupResources();
            const err = createRecorderError(
                cause?.message || 'Failed to start MediaRecorder.',
                'START_ERROR',
                cause
            );
            setState(RECORDER_STATES.ERROR, { error: err });
            safeInvoke(onError, err);
            throw err;
        }

        startedAt = now();
        setState(RECORDER_STATES.RECORDING, {
            mimeType: recorder.mimeType || negotiatedMimeType || 'audio/webm',
            maxDurationMs
        });
        emitElapsed(0);

        elapsedIntervalId = setIntervalFn(() => {
            if (currentSession !== sessionId || state !== RECORDER_STATES.RECORDING) return;
            emitElapsed(now() - startedAt);
        }, timerIntervalMs);

        maxDurationTimeoutId = setTimeoutFn(() => {
            if (currentSession !== sessionId || state !== RECORDER_STATES.RECORDING) return;
            maxDurationReached = true;
            const completionPromise = stop();
            // Prevent unhandled rejection if caller relies on onError callback instead of awaiting
            completionPromise.catch(() => {});
            safeInvoke(onMaxDurationReached, {
                maxDurationMs,
                durationMs: Math.max(0, now() - startedAt),
                completionPromise
            });
        }, maxDurationMs);

        return {
            mimeType: recorder.mimeType || negotiatedMimeType || 'audio/webm',
            maxDurationMs,
            startedAt
        };
    }

    function stop() {
        if (state === RECORDER_STATES.STOPPING || state === RECORDER_STATES.SAVING) {
            return ensurePendingStop().promise;
        }

        if (state !== RECORDER_STATES.RECORDING || !mediaRecorder) {
            return Promise.reject(
                createRecorderError('Recorder is not currently recording.', 'INVALID_STATE')
            );
        }

        const deferred = ensurePendingStop();
        clearTimers();
        setState(RECORDER_STATES.STOPPING, { durationMs: Math.max(0, now() - startedAt) });

        try {
            if (mediaRecorder.state !== 'inactive') {
                mediaRecorder.stop();
            } else {
                throw new Error('MediaRecorder is already inactive.');
            }
        } catch (cause) {
            sessionId += 1;
            cleanupResources();
            const err = createRecorderError(
                cause?.message || 'Failed to stop MediaRecorder.',
                'STOP_ERROR',
                cause
            );
            setState(RECORDER_STATES.ERROR, { error: err });
            safeInvoke(onError, err);
            settlePendingStop('reject', err);
        }

        return deferred.promise;
    }

    function cancel() {
        sessionId += 1;
        const recorderToStop = mediaRecorder;

        // Detach handlers first so stopping never triggers draft save or error callbacks
        if (recorderToStop) {
            recorderToStop.ondataavailable = null;
            recorderToStop.onstop = null;
            recorderToStop.onerror = null;
            try {
                if (recorderToStop.state && recorderToStop.state !== 'inactive') {
                    recorderToStop.stop();
                }
            } catch {
                // Ignore stop errors during cancel cleanup
            }
        }

        cleanupResources();
        maxDurationReached = false;
        startedAt = 0;

        if (pendingStop) {
            settlePendingStop(
                'reject',
                createRecorderError('Recording was cancelled.', 'CANCELLED')
            );
        }

        if (state !== RECORDER_STATES.IDLE) {
            setState(RECORDER_STATES.IDLE, { cancelled: true });
        }
    }

    return {
        start,
        stop,
        cancel,
        dispose: cancel,
        getState: () => state,
        isRecording: () => state === RECORDER_STATES.RECORDING,
        getElapsedMs,
        getMimeType: () => negotiatedMimeType
    };
}
