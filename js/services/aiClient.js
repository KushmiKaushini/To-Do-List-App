import {
    deleteAudioDraft,
    getAudioDraft,
    markAudioDraftFailed,
    markAudioDraftProcessed,
    markAudioDraftUploading
} from '../storage/audioDb.js';

export const DEFAULT_VOICE_ENDPOINT = 'http://127.0.0.1:3001/api/voice-to-tasks';
export const DEFAULT_TIMEOUT_MS = 30_000;
export const MAX_AUDIO_UPLOAD_BYTES = 10 * 1024 * 1024;
export const VOICE_CLIENT_HEADER = 'X-Voice-Client';
export const VOICE_CLIENT_HEADER_VALUE = '1';

export class AiClientError extends Error {
    constructor(message, { code = 'AI_CLIENT_ERROR', status = null, cause } = {}) {
        super(message);
        this.name = 'AiClientError';
        this.code = code;
        this.status = status;
        if (cause !== undefined) {
            this.cause = cause;
        }
    }
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Strictly validate the /api/voice-to-tasks JSON response contract:
 * {
 *   transcriptSnippet: string,
 *   tasks: Array<{ title: string, description: string, dueDate: string, confidence: number }>
 * }
 */
export function validateExtractTasksResponse(payload) {
    if (!isPlainObject(payload)) {
        return { valid: false, error: 'Response payload must be a JSON object.' };
    }

    if (typeof payload.transcriptSnippet !== 'string') {
        return { valid: false, error: 'Response must include a string "transcriptSnippet".' };
    }

    if (!Array.isArray(payload.tasks)) {
        return { valid: false, error: 'Response must include a "tasks" array.' };
    }

    const sanitizedTasks = [];

    for (let i = 0; i < payload.tasks.length; i += 1) {
        const task = payload.tasks[i];
        if (!isPlainObject(task)) {
            return { valid: false, error: `Task at index ${i} must be an object.` };
        }

        if (typeof task.title !== 'string' || !task.title.trim()) {
            return { valid: false, error: `Task at index ${i} must have a non-empty string "title".` };
        }

        if (typeof task.description !== 'string') {
            return { valid: false, error: `Task at index ${i} must have a string "description".` };
        }

        if (typeof task.dueDate !== 'string') {
            return { valid: false, error: `Task at index ${i} must have a string "dueDate".` };
        }

        if (
            typeof task.confidence !== 'number' ||
            !Number.isFinite(task.confidence) ||
            task.confidence < 0 ||
            task.confidence > 1
        ) {
            return {
                valid: false,
                error: `Task at index ${i} must have a finite numeric "confidence" between 0 and 1.`
            };
        }

        sanitizedTasks.push({
            title: task.title.trim(),
            description: task.description,
            dueDate: task.dueDate,
            confidence: task.confidence
        });
    }

    return {
        valid: true,
        data: {
            transcriptSnippet: payload.transcriptSnippet,
            tasks: sanitizedTasks
        }
    };
}

function getExtensionForMimeType(mimeType) {
    const normalized = typeof mimeType === 'string' ? mimeType.toLowerCase().split(';')[0].trim() : '';
    switch (normalized) {
        case 'audio/mp4':
        case 'audio/x-m4a':
        case 'audio/m4a':
            return 'm4a';
        case 'audio/ogg':
            return 'ogg';
        case 'audio/wav':
        case 'audio/wave':
        case 'audio/x-wav':
            return 'wav';
        case 'audio/mpeg':
            return 'mp3';
        case 'audio/webm':
        default:
            return 'webm';
    }
}

async function extractHttpErrorMessage(response) {
    const fallback = `Voice extraction request failed with HTTP ${response.status}${
        response.statusText ? ` (${response.statusText})` : ''
    }.`;

    try {
        const text = await response.text();
        if (!text) return fallback;
        try {
            const parsed = JSON.parse(text);
            if (isPlainObject(parsed) && typeof parsed.error === 'string' && parsed.error.trim()) {
                return parsed.error.trim();
            }
        } catch {
            // Response was not JSON; fall back to plain text if concise
        }
        return text.trim().slice(0, 300) || fallback;
    } catch {
        return fallback;
    }
}

/**
 * Upload an audio Blob to the voice-to-tasks backend endpoint using FormData,
 * AbortController timeout, HTTP error handling, and strict response validation.
 */
export async function extractTasksFromAudio(
    blob,
    {
        endpoint = DEFAULT_VOICE_ENDPOINT,
        timeoutMs = DEFAULT_TIMEOUT_MS,
        signal,
        filename,
        fetchImpl = globalThis.fetch
    } = {}
) {
    if (!blob || typeof blob !== 'object' || typeof blob.size !== 'number' || blob.size <= 0) {
        throw new AiClientError('Audio input must be a non-empty Blob.', { code: 'INVALID_INPUT' });
    }

    if (typeof Blob === 'function' && !(blob instanceof Blob)) {
        throw new AiClientError('Audio input must be a Blob instance.', { code: 'INVALID_INPUT' });
    }

    if (blob.size > MAX_AUDIO_UPLOAD_BYTES) {
        throw new AiClientError('Audio file exceeds maximum allowed size of 10 MB.', {
            code: 'PAYLOAD_TOO_LARGE'
        });
    }

    if (typeof endpoint !== 'string' || !endpoint.trim()) {
        throw new AiClientError('Endpoint must be a non-empty URL string.', { code: 'INVALID_INPUT' });
    }

    if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        throw new AiClientError('timeoutMs must be a positive finite number.', { code: 'INVALID_INPUT' });
    }

    if (typeof fetchImpl !== 'function') {
        throw new AiClientError('Fetch API is not available in this environment.', { code: 'UNSUPPORTED' });
    }

    if (signal?.aborted) {
        throw new AiClientError('Voice extraction request was aborted.', {
            code: 'ABORTED',
            cause: signal.reason
        });
    }

    const uploadBlob = blob.type
        ? blob
        : new Blob([blob], { type: 'audio/webm' });
    const resolvedFilename = filename || `voice-note.${getExtensionForMimeType(uploadBlob.type)}`;

    const formData = new FormData();
    formData.append('audio', uploadBlob, resolvedFilename);

    const controller = new AbortController();
    let timedOut = false;

    const onExternalAbort = () => {
        controller.abort(signal.reason);
    };

    if (signal) {
        signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const timerId = setTimeout(() => {
        timedOut = true;
        controller.abort(new Error(`Request timed out after ${timeoutMs}ms.`));
    }, timeoutMs);

    let response;
    try {
        response = await fetchImpl(endpoint, {
            method: 'POST',
            headers: {
                [VOICE_CLIENT_HEADER]: VOICE_CLIENT_HEADER_VALUE
            },
            body: formData,
            signal: controller.signal
        });
    } catch (err) {
        if (timedOut) {
            throw new AiClientError(`Voice extraction request timed out after ${timeoutMs}ms.`, {
                code: 'TIMEOUT',
                cause: err
            });
        }
        if (signal?.aborted || controller.signal.aborted || err?.name === 'AbortError') {
            throw new AiClientError('Voice extraction request was aborted.', {
                code: 'ABORTED',
                cause: err
            });
        }
        throw new AiClientError(
            `Network error while uploading voice note: ${err?.message || 'Unknown error'}`,
            { code: 'NETWORK_ERROR', cause: err }
        );
    } finally {
        clearTimeout(timerId);
        if (signal) {
            signal.removeEventListener('abort', onExternalAbort);
        }
    }

    if (!response.ok) {
        const message = await extractHttpErrorMessage(response);
        throw new AiClientError(message, {
            code: 'HTTP_ERROR',
            status: response.status
        });
    }

    let payload;
    try {
        payload = await response.json();
    } catch (err) {
        throw new AiClientError('Voice extraction endpoint returned invalid JSON.', {
            code: 'INVALID_JSON',
            status: response.status,
            cause: err
        });
    }

    const validation = validateExtractTasksResponse(payload);
    if (!validation.valid) {
        throw new AiClientError(validation.error, {
            code: 'INVALID_RESPONSE',
            status: response.status
        });
    }

    return validation.data;
}

/**
 * Upload an IndexedDB audio draft by draftId, updating draft lifecycle status
 * (uploading -> processed/deleted or failed) without storing audio in localStorage.
 */
export async function uploadAudioDraft(
    draftId,
    {
        endpoint = DEFAULT_VOICE_ENDPOINT,
        timeoutMs = DEFAULT_TIMEOUT_MS,
        signal,
        fetchImpl = globalThis.fetch,
        indexedDBImpl = globalThis.indexedDB,
        accountId,
        deleteOnSuccess = false
    } = {}
) {
    const draft = await getAudioDraft(
        draftId,
        indexedDBImpl,
        accountId !== undefined ? { accountId } : undefined
    );
    if (!draft || !draft.blob) {
        throw new AiClientError(`Audio draft "${draftId}" was not found.`, {
            code: 'DRAFT_NOT_FOUND'
        });
    }

    await markAudioDraftUploading(draftId, indexedDBImpl);

    try {
        const result = await extractTasksFromAudio(draft.blob, {
            endpoint,
            timeoutMs,
            signal,
            fetchImpl
        });

        if (deleteOnSuccess) {
            await deleteAudioDraft(draftId, indexedDBImpl);
            return {
                draftId,
                deleted: true,
                ...result
            };
        }

        const updatedDraft = await markAudioDraftProcessed(draftId, indexedDBImpl);
        return {
            draftId,
            deleted: false,
            draft: updatedDraft,
            ...result
        };
    } catch (err) {
        try {
            await markAudioDraftFailed(draftId, err, indexedDBImpl);
        } catch (dbErr) {
            console.error('Failed to update draft error state:', dbErr);
        }
        throw err;
    }
}
