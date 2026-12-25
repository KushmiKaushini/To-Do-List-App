/**
 * Real audio-to-tasks extractor backed by Gemini's multimodal generateContent API.
 * - Reads credentials strictly from process.env (GEMINI_API_KEY); never hardcodes or logs keys.
 * - Sends the in-memory audio Buffer + normalized MIME type over HTTPS with an AbortController timeout.
 * - Strictly validates and normalizes the structured JSON output before returning to callers.
 * - Never persists raw audio to disk.
 */

export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
export const DEFAULT_GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
export const DEFAULT_EXTRACTOR_TIMEOUT_MS = 20_000;

export const SUPPORTED_AUDIO_MIME_TYPES = new Set([
    'audio/webm',
    'audio/mp4',
    'audio/m4a',
    'audio/x-m4a',
    'audio/ogg',
    'audio/wav',
    'audio/wave',
    'audio/x-wav',
    'audio/mpeg',
    'audio/mp3',
    'audio/flac',
    'audio/aac'
]);

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export class VoiceExtractorError extends Error {
    constructor(message, { code = 'EXTRACTION_FAILED', statusCode = 502, publicMessage } = {}) {
        super(message);
        this.name = 'VoiceExtractorError';
        this.code = code;
        this.statusCode = statusCode;
        this.publicMessage = publicMessage || message;
    }
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function normalizeAudioMimeType(mimeType) {
    if (typeof mimeType !== 'string') return '';
    return mimeType.toLowerCase().split(';')[0].trim();
}

export function isValidIsoDate(value) {
    if (typeof value !== 'string' || !ISO_DATE_REGEX.test(value)) return false;
    const [year, month, day] = value.split('-').map(Number);
    const dt = new Date(Date.UTC(year, month - 1, day));
    return (
        dt.getUTCFullYear() === year &&
        dt.getUTCMonth() === month - 1 &&
        dt.getUTCDate() === day
    );
}

function stripJsonCodeFences(text) {
    const trimmed = text.trim();
    const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    return fenceMatch ? fenceMatch[1].trim() : trimmed;
}

/**
 * Strictly validate and normalize model JSON output to:
 * {
 *   transcriptSnippet: string,
 *   tasks: [{ title: string, description: string, dueDate: string, confidence: number }]
 * }
 */
export function normalizeExtractionOutput(raw) {
    if (!isPlainObject(raw)) {
        throw new VoiceExtractorError('Model output must be a JSON object.', {
            code: 'INVALID_MODEL_OUTPUT',
            statusCode: 502,
            publicMessage: 'AI provider returned an invalid response structure.'
        });
    }

    if (typeof raw.transcriptSnippet !== 'string') {
        throw new VoiceExtractorError('Model output is missing string "transcriptSnippet".', {
            code: 'INVALID_MODEL_OUTPUT',
            statusCode: 502,
            publicMessage: 'AI provider returned an invalid transcript format.'
        });
    }

    if (!Array.isArray(raw.tasks)) {
        throw new VoiceExtractorError('Model output is missing "tasks" array.', {
            code: 'INVALID_MODEL_OUTPUT',
            statusCode: 502,
            publicMessage: 'AI provider returned an invalid tasks list.'
        });
    }

    const normalizedTasks = raw.tasks.map((task, index) => {
        if (!isPlainObject(task)) {
            throw new VoiceExtractorError(`Model task at index ${index} must be an object.`, {
                code: 'INVALID_MODEL_OUTPUT',
                statusCode: 502,
                publicMessage: 'AI provider returned a malformed task item.'
            });
        }

        if (typeof task.title !== 'string' || !task.title.trim()) {
            throw new VoiceExtractorError(`Model task at index ${index} has an empty or invalid title.`, {
                code: 'INVALID_MODEL_OUTPUT',
                statusCode: 502,
                publicMessage: 'AI provider returned a task without a valid title.'
            });
        }

        if (task.description !== undefined && task.description !== null && typeof task.description !== 'string') {
            throw new VoiceExtractorError(`Model task at index ${index} has a non-string description.`, {
                code: 'INVALID_MODEL_OUTPUT',
                statusCode: 502,
                publicMessage: 'AI provider returned a task with an invalid description.'
            });
        }

        if (task.dueDate !== undefined && task.dueDate !== null && typeof task.dueDate !== 'string') {
            throw new VoiceExtractorError(`Model task at index ${index} has a non-string dueDate.`, {
                code: 'INVALID_MODEL_OUTPUT',
                statusCode: 502,
                publicMessage: 'AI provider returned a task with an invalid due date.'
            });
        }

        if (
            typeof task.confidence !== 'number' ||
            !Number.isFinite(task.confidence) ||
            task.confidence < 0 ||
            task.confidence > 1
        ) {
            throw new VoiceExtractorError(
                `Model task at index ${index} must have a finite numeric confidence between 0 and 1.`,
                {
                    code: 'INVALID_MODEL_OUTPUT',
                    statusCode: 502,
                    publicMessage: 'AI provider returned an invalid task confidence score.'
                }
            );
        }

        const rawDueDate = typeof task.dueDate === 'string' ? task.dueDate.trim() : '';
        const normalizedDueDate = isValidIsoDate(rawDueDate) ? rawDueDate : '';

        return {
            title: task.title.trim(),
            description: typeof task.description === 'string' ? task.description.trim() : '',
            dueDate: normalizedDueDate,
            confidence: Math.round(task.confidence * 1000) / 1000
        };
    });

    return {
        transcriptSnippet: raw.transcriptSnippet.trim(),
        tasks: normalizedTasks
    };
}

function buildExtractionPrompt(referenceDate) {
    return [
        'Listen to the attached voice note and extract actionable to-do tasks.',
        `Today's reference date is ${referenceDate} (YYYY-MM-DD).`,
        'Return ONLY valid JSON matching this exact schema:',
        '{',
        '  "transcriptSnippet": "concise plain-text transcription of the voice note",',
        '  "tasks": [',
        '    {',
        '      "title": "short actionable task title",',
        '      "description": "brief supporting details or empty string",',
        '      "dueDate": "YYYY-MM-DD resolved from reference date, or empty string if no due date mentioned",',
        '      "confidence": 0.0',
        '    }',
        '  ]',
        '}',
        'Rules:',
        '- confidence must be a number between 0 and 1 reflecting certainty that this is an actionable task.',
        '- If the audio contains no actionable tasks, return an empty tasks array.',
        '- Never include markdown or extra keys outside the schema.'
    ].join('\n');
}

const GEMINI_RESPONSE_SCHEMA = {
    type: 'OBJECT',
    properties: {
        transcriptSnippet: { type: 'STRING' },
        tasks: {
            type: 'ARRAY',
            items: {
                type: 'OBJECT',
                properties: {
                    title: { type: 'STRING' },
                    description: { type: 'STRING' },
                    dueDate: { type: 'STRING' },
                    confidence: { type: 'NUMBER' }
                },
                required: ['title', 'description', 'dueDate', 'confidence']
            }
        }
    },
    required: ['transcriptSnippet', 'tasks']
};

function parseGeminiCandidateJson(upstreamBody) {
    const candidate = upstreamBody?.candidates?.[0];
    const parts = candidate?.content?.parts;
    if (!Array.isArray(parts) || parts.length === 0) {
        throw new VoiceExtractorError('Gemini response did not include any candidate content parts.', {
            code: 'EMPTY_UPSTREAM_RESPONSE',
            statusCode: 502,
            publicMessage: 'AI provider returned an empty response.'
        });
    }

    const combinedText = parts
        .filter((part) => part && typeof part.text === 'string')
        .map((part) => part.text)
        .join('')
        .trim();

    if (!combinedText) {
        throw new VoiceExtractorError('Gemini response candidate contained no text output.', {
            code: 'EMPTY_UPSTREAM_RESPONSE',
            statusCode: 502,
            publicMessage: 'AI provider returned an empty response.'
        });
    }

    const cleaned = stripJsonCodeFences(combinedText);
    try {
        return JSON.parse(cleaned);
    } catch {
        throw new VoiceExtractorError('Gemini candidate text was not valid JSON.', {
            code: 'INVALID_UPSTREAM_JSON',
            statusCode: 502,
            publicMessage: 'AI provider returned malformed JSON.'
        });
    }
}

export function resolveExtractorConfig(env = process.env) {
    const apiKey = typeof env.GEMINI_API_KEY === 'string' ? env.GEMINI_API_KEY.trim() : '';
    const model =
        typeof env.GEMINI_MODEL === 'string' && env.GEMINI_MODEL.trim()
            ? env.GEMINI_MODEL.trim()
            : DEFAULT_GEMINI_MODEL;
    const baseUrl =
        typeof env.GEMINI_API_BASE_URL === 'string' && env.GEMINI_API_BASE_URL.trim()
            ? env.GEMINI_API_BASE_URL.trim().replace(/\/+$/, '')
            : DEFAULT_GEMINI_API_BASE_URL;
    const parsedTimeout = Number(env.VOICE_EXTRACTOR_TIMEOUT_MS);
    const timeoutMs =
        Number.isFinite(parsedTimeout) && parsedTimeout > 0
            ? parsedTimeout
            : DEFAULT_EXTRACTOR_TIMEOUT_MS;

    return { apiKey, model, baseUrl, timeoutMs };
}

/**
 * Factory creating a configured audio-to-tasks extractor function.
 */
export function createVoiceExtractor({
    env = process.env,
    apiKey,
    model,
    baseUrl,
    timeoutMs,
    fetchImpl = globalThis.fetch,
    now = () => new Date()
} = {}) {
    return async function extractTasksFromAudio({ buffer, mimeType, signal }) {
        if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
            throw new VoiceExtractorError('Audio buffer is empty.', {
                code: 'EMPTY_AUDIO',
                statusCode: 400
            });
        }

        const normalizedMime = normalizeAudioMimeType(mimeType);
        if (!SUPPORTED_AUDIO_MIME_TYPES.has(normalizedMime)) {
            throw new VoiceExtractorError('Unsupported audio MIME type.', {
                code: 'UNSUPPORTED_MIME',
                statusCode: 415
            });
        }

        if (signal?.aborted) {
            throw new VoiceExtractorError('Request aborted by client.', {
                code: 'CLIENT_ABORTED',
                statusCode: 499
            });
        }

        const config = resolveExtractorConfig(env);
        const resolvedApiKey = typeof apiKey === 'string' ? apiKey.trim() : config.apiKey;
        const resolvedModel = typeof model === 'string' && model.trim() ? model.trim() : config.model;
        const resolvedBaseUrl =
            typeof baseUrl === 'string' && baseUrl.trim()
                ? baseUrl.trim().replace(/\/+$/, '')
                : config.baseUrl;
        const resolvedTimeoutMs =
            typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
                ? timeoutMs
                : config.timeoutMs;

        if (!resolvedApiKey) {
            throw new VoiceExtractorError(
                'GEMINI_API_KEY is not configured in the server environment.',
                {
                    code: 'MISSING_API_KEY',
                    statusCode: 503,
                    publicMessage: 'Voice extraction service is not configured (missing GEMINI_API_KEY).'
                }
            );
        }

        if (typeof fetchImpl !== 'function') {
            throw new VoiceExtractorError('Fetch API is unavailable in this Node runtime.', {
                code: 'UNSUPPORTED_RUNTIME',
                statusCode: 500
            });
        }

        const referenceDate = now().toISOString().slice(0, 10);
        const endpoint = `${resolvedBaseUrl}/models/${encodeURIComponent(resolvedModel)}:generateContent`;

        const requestBody = {
            contents: [
                {
                    role: 'user',
                    parts: [
                        {
                            inline_data: {
                                mime_type: normalizedMime,
                                data: buffer.toString('base64')
                            }
                        },
                        {
                            text: buildExtractionPrompt(referenceDate)
                        }
                    ]
                }
            ],
            generationConfig: {
                temperature: 0.1,
                responseMimeType: 'application/json',
                responseSchema: GEMINI_RESPONSE_SCHEMA
            }
        };

        const controller = new AbortController();
        let timedOut = false;
        let clientAborted = false;

        const onExternalAbort = () => {
            clientAborted = true;
            controller.abort(signal.reason);
        };

        if (signal) {
            signal.addEventListener('abort', onExternalAbort, { once: true });
        }

        const timerId = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, resolvedTimeoutMs);

        let response;
        try {
            response = await fetchImpl(endpoint, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-goog-api-key': resolvedApiKey
                },
                body: JSON.stringify(requestBody),
                signal: controller.signal
            });
        } catch {
            if (clientAborted || signal?.aborted) {
                throw new VoiceExtractorError('Request aborted by client.', {
                    code: 'CLIENT_ABORTED',
                    statusCode: 499
                });
            }
            if (timedOut) {
                throw new VoiceExtractorError(
                    `Upstream AI provider timed out after ${resolvedTimeoutMs}ms.`,
                    {
                        code: 'UPSTREAM_TIMEOUT',
                        statusCode: 502,
                        publicMessage: 'AI provider timed out while processing audio.'
                    }
                );
            }
            throw new VoiceExtractorError('Failed to reach upstream AI provider.', {
                code: 'UPSTREAM_NETWORK_ERROR',
                statusCode: 502,
                publicMessage: 'Unable to reach AI provider.'
            });
        } finally {
            clearTimeout(timerId);
            if (signal) {
                signal.removeEventListener('abort', onExternalAbort);
            }
        }

        if (!response.ok) {
            throw new VoiceExtractorError(
                `Upstream AI provider responded with HTTP ${response.status}.`,
                {
                    code: 'UPSTREAM_HTTP_ERROR',
                    statusCode: 502,
                    publicMessage: 'AI provider failed to process the audio recording.'
                }
            );
        }

        let upstreamJson;
        try {
            upstreamJson = await response.json();
        } catch {
            throw new VoiceExtractorError('Upstream AI provider returned non-JSON response.', {
                code: 'INVALID_UPSTREAM_JSON',
                statusCode: 502,
                publicMessage: 'AI provider returned an unreadable response.'
            });
        }

        const modelPayload = parseGeminiCandidateJson(upstreamJson);
        return normalizeExtractionOutput(modelPayload);
    };
}

export const extractTasksFromAudio = createVoiceExtractor();
