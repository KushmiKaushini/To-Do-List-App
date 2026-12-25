import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
    createApp,
    hasValidAudioMagicBytes,
    isAllowedDevOrigin,
    MAX_AUDIO_BYTES,
    VOICE_CLIENT_HEADER,
    VOICE_CLIENT_HEADER_VALUE
} from '../app.js';
import {
    createVoiceExtractor,
    DEFAULT_EXTRACTOR_TIMEOUT_MS,
    normalizeAudioMimeType,
    normalizeExtractionOutput,
    VoiceExtractorError
} from '../services/voiceExtractor.js';
import { DEFAULT_TIMEOUT_MS as CLIENT_DEFAULT_TIMEOUT_MS } from '../../js/services/aiClient.js';

const VALID_WEBM_BYTES = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02, 0x03, 0x04]);
const DEFAULT_CLIENT_HEADERS = { [VOICE_CLIENT_HEADER]: VOICE_CLIENT_HEADER_VALUE };

function makeGeminiSuccessResponse(payloadObj, { wrapFence = false } = {}) {
    const jsonText = JSON.stringify(payloadObj);
    const text = wrapFence ? `\`\`\`json\n${jsonText}\n\`\`\`` : jsonText;
    return new Response(
        JSON.stringify({
            candidates: [
                {
                    content: {
                        parts: [{ text }]
                    }
                }
            ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
}

async function startTempServer(app) {
    return new Promise((resolve) => {
        const srv = app.listen(0, '127.0.0.1', () => {
            const { port } = srv.address();
            resolve({ server: srv, baseUrl: `http://127.0.0.1:${port}` });
        });
    });
}

async function stopTempServer(srv) {
    if (!srv) return;
    await new Promise((resolve) => srv.close(resolve));
}

let server;
let baseUrl;
let lastGeminiRequest = null;

before(async () => {
    const mockFetch = async (url, init) => {
        lastGeminiRequest = {
            url,
            method: init.method,
            headers: init.headers,
            body: JSON.parse(init.body)
        };

        return makeGeminiSuccessResponse({
            transcriptSnippet: '  Remind me to buy groceries tomorrow and send Q4 update by Dec 28. ',
            extraKey: 'stripped',
            tasks: [
                {
                    title: '  Buy groceries ',
                    description: 'Milk and vegetables',
                    dueDate: '2026-12-26',
                    confidence: 0.9412,
                    unexpected: true
                },
                {
                    title: 'Send Q4 project update',
                    description: 'Share status summary with the team.',
                    dueDate: 'not-a-valid-date',
                    confidence: 0.89
                }
            ]
        });
    };

    const extractor = createVoiceExtractor({
        env: {
            GEMINI_API_KEY: 'test-only-dummy-key',
            GEMINI_MODEL: 'gemini-2.5-flash'
        },
        fetchImpl: mockFetch,
        now: () => new Date('2026-12-25T09:00:00Z')
    });

    const app = createApp({ extractor });
    const started = await startTempServer(app);
    server = started.server;
    baseUrl = started.baseUrl;
});

after(async () => {
    await stopTempServer(server);
});

test('timeout ordering guarantees client timeout exceeds server upstream timeout', () => {
    assert.ok(
        CLIENT_DEFAULT_TIMEOUT_MS > DEFAULT_EXTRACTOR_TIMEOUT_MS,
        `Expected client timeout (${CLIENT_DEFAULT_TIMEOUT_MS}) > server timeout (${DEFAULT_EXTRACTOR_TIMEOUT_MS})`
    );
});

test('isAllowedDevOrigin allows localhost/127.0.0.1 and rejects external origins', () => {
    assert.equal(isAllowedDevOrigin(undefined), true);
    assert.equal(isAllowedDevOrigin('http://localhost'), true);
    assert.equal(isAllowedDevOrigin('http://localhost:5500'), true);
    assert.equal(isAllowedDevOrigin('https://localhost:3000'), true);
    assert.equal(isAllowedDevOrigin('http://127.0.0.1:8080'), true);
    assert.equal(isAllowedDevOrigin('https://evil.example.com'), false);
    assert.equal(isAllowedDevOrigin('http://localhost.evil.com'), false);
});

test('hasValidAudioMagicBytes validates real audio container headers and rejects spoofed bytes', () => {
    assert.equal(hasValidAudioMagicBytes(Buffer.from(VALID_WEBM_BYTES), 'audio/webm;codecs=opus'), true);
    assert.equal(
        hasValidAudioMagicBytes(Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]), 'audio/mp4'),
        true
    );
    assert.equal(
        hasValidAudioMagicBytes(Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ', 'binary'), 'audio/wav'),
        true
    );
    assert.equal(hasValidAudioMagicBytes(Buffer.from('OggS\x00\x02', 'binary'), 'audio/ogg'), true);
    assert.equal(hasValidAudioMagicBytes(Buffer.from('fLaC\x00\x00', 'binary'), 'audio/flac'), true);
    assert.equal(hasValidAudioMagicBytes(Buffer.from('ID3\x04\x00\x00', 'binary'), 'audio/mpeg'), true);

    assert.equal(hasValidAudioMagicBytes(Buffer.from('not real webm data'), 'audio/webm'), false);
    assert.equal(hasValidAudioMagicBytes(Buffer.from('<html>evil</html>'), 'audio/mp4'), false);
});

test('POST /api/voice-to-tasks sends in-memory audio to mocked Gemini API, sets security headers, and returns normalized HTTP 200 JSON', async () => {
    const form = new FormData();
    form.append('audio', new Blob([VALID_WEBM_BYTES], { type: 'audio/webm;codecs=opus' }), 'note.webm');

    const res = await fetch(`${baseUrl}/api/voice-to-tasks`, {
        method: 'POST',
        headers: {
            Origin: 'http://localhost:5500',
            ...DEFAULT_CLIENT_HEADERS
        },
        body: form
    });
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), 'http://localhost:5500');
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');

    assert.ok(lastGeminiRequest);
    assert.equal(
        lastGeminiRequest.url,
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent'
    );
    assert.equal(lastGeminiRequest.url.includes('test-only-dummy-key'), false);
    assert.equal(lastGeminiRequest.headers['x-goog-api-key'], 'test-only-dummy-key');
    assert.equal(lastGeminiRequest.body.generationConfig.responseMimeType, 'application/json');

    const inlineData = lastGeminiRequest.body.contents[0].parts[0].inline_data;
    assert.equal(inlineData.mime_type, 'audio/webm');
    assert.equal(inlineData.data, Buffer.from(VALID_WEBM_BYTES).toString('base64'));

    assert.deepEqual(body, {
        transcriptSnippet: 'Remind me to buy groceries tomorrow and send Q4 update by Dec 28.',
        tasks: [
            {
                title: 'Buy groceries',
                description: 'Milk and vegetables',
                dueDate: '2026-12-26',
                confidence: 0.941
            },
            {
                title: 'Send Q4 project update',
                description: 'Share status summary with the team.',
                dueDate: '',
                confidence: 0.89
            }
        ]
    });
});

test('disallowed cross-origin requests are rejected with HTTP 403 before extractor executes', async () => {
    let extractorCalled = false;
    const srv = await startTempServer(
        createApp({
            extractor: async () => {
                extractorCalled = true;
                return { transcriptSnippet: 'should not run', tasks: [] };
            }
        })
    );

    try {
        const healthRes = await fetch(`${srv.baseUrl}/api/health`, {
            headers: { Origin: 'https://evil.example.com' }
        });
        assert.equal(healthRes.status, 403);
        assert.equal(healthRes.headers.get('access-control-allow-origin'), null);

        const form = new FormData();
        form.append('audio', new Blob([VALID_WEBM_BYTES], { type: 'audio/webm' }), 'note.webm');
        const postRes = await fetch(`${srv.baseUrl}/api/voice-to-tasks`, {
            method: 'POST',
            headers: {
                Origin: 'https://evil.example.com',
                ...DEFAULT_CLIENT_HEADERS
            },
            body: form
        });
        assert.equal(postRes.status, 403);
        assert.equal(postRes.headers.get('access-control-allow-origin'), null);
        assert.equal(extractorCalled, false);
    } finally {
        await stopTempServer(srv.server);
    }
});

test('POST /api/voice-to-tasks rejects requests missing X-Voice-Client: 1 with HTTP 403', async () => {
    let extractorCalled = false;
    const srv = await startTempServer(
        createApp({
            extractor: async () => {
                extractorCalled = true;
                return { transcriptSnippet: 'should not run', tasks: [] };
            }
        })
    );

    try {
        const form = new FormData();
        form.append('audio', new Blob([VALID_WEBM_BYTES], { type: 'audio/webm' }), 'note.webm');

        const missingHeaderRes = await fetch(`${srv.baseUrl}/api/voice-to-tasks`, {
            method: 'POST',
            body: form
        });
        assert.equal(missingHeaderRes.status, 403);
        const body = await missingHeaderRes.json();
        assert.match(body.error, /X-Voice-Client/i);
        assert.equal(extractorCalled, false);
    } finally {
        await stopTempServer(srv.server);
    }
});

test('POST /api/voice-to-tasks enforces per-IP rate limiting with HTTP 429', async () => {
    const srv = await startTempServer(
        createApp({
            rateLimit: { windowMs: 60_000, maxRequests: 2 },
            extractor: async () => ({ transcriptSnippet: 'ok', tasks: [] })
        })
    );

    try {
        const send = () => {
            const form = new FormData();
            form.append('audio', new Blob([VALID_WEBM_BYTES], { type: 'audio/webm' }), 'note.webm');
            return fetch(`${srv.baseUrl}/api/voice-to-tasks`, {
                method: 'POST',
                headers: DEFAULT_CLIENT_HEADERS,
                body: form
            });
        };

        assert.equal((await send()).status, 200);
        assert.equal((await send()).status, 200);
        const limited = await send();
        assert.equal(limited.status, 429);
        assert.ok(Number(limited.headers.get('retry-after')) >= 1);
    } finally {
        await stopTempServer(srv.server);
    }
});

test('POST /api/voice-to-tasks rejects missing audio (400), extra fields (400), unsupported/spoofed audio (415), and >10 MB (413)', async () => {
    // Missing audio -> 400
    const emptyRes = await fetch(`${baseUrl}/api/voice-to-tasks`, {
        method: 'POST',
        headers: DEFAULT_CLIENT_HEADERS,
        body: new FormData()
    });
    assert.equal(emptyRes.status, 400);

    // Extra text field (fields: 0 limit) -> 400
    const extraFieldForm = new FormData();
    extraFieldForm.append('extra', 'not-allowed');
    extraFieldForm.append('audio', new Blob([VALID_WEBM_BYTES], { type: 'audio/webm' }), 'note.webm');
    const extraFieldRes = await fetch(`${baseUrl}/api/voice-to-tasks`, {
        method: 'POST',
        headers: DEFAULT_CLIENT_HEADERS,
        body: extraFieldForm
    });
    assert.equal(extraFieldRes.status, 400);

    // Non-audio MIME -> 415
    const txtForm = new FormData();
    txtForm.append('audio', new Blob(['hello world'], { type: 'text/plain' }), 'note.txt');
    const txtRes = await fetch(`${baseUrl}/api/voice-to-tasks`, {
        method: 'POST',
        headers: DEFAULT_CLIENT_HEADERS,
        body: txtForm
    });
    assert.equal(txtRes.status, 415);

    // Spoofed audio/webm with non-WebM magic bytes -> 415
    const spoofForm = new FormData();
    spoofForm.append('audio', new Blob(['THIS IS NOT WEBM AUDIO'], { type: 'audio/webm' }), 'fake.webm');
    const spoofRes = await fetch(`${baseUrl}/api/voice-to-tasks`, {
        method: 'POST',
        headers: DEFAULT_CLIENT_HEADERS,
        body: spoofForm
    });
    assert.equal(spoofRes.status, 415);

    // > 10 MB -> 413
    const oversized = new Uint8Array(MAX_AUDIO_BYTES + 1);
    oversized.set(VALID_WEBM_BYTES, 0);
    const bigForm = new FormData();
    bigForm.append('audio', new Blob([oversized], { type: 'audio/webm' }), 'huge.webm');
    const bigRes = await fetch(`${baseUrl}/api/voice-to-tasks`, {
        method: 'POST',
        headers: DEFAULT_CLIENT_HEADERS,
        body: bigForm
    });
    assert.equal(bigRes.status, 413);
});

test('client disconnect aborts in-flight upstream Gemini fetch via AbortSignal', async () => {
    let upstreamSignal = null;
    let resolveUpstreamStarted;
    const upstreamStarted = new Promise((res) => {
        resolveUpstreamStarted = res;
    });
    let resolveUpstreamAborted;
    const upstreamAborted = new Promise((res) => {
        resolveUpstreamAborted = res;
    });

    const extractor = createVoiceExtractor({
        env: { GEMINI_API_KEY: 'dummy-key', VOICE_EXTRACTOR_TIMEOUT_MS: '10000' },
        fetchImpl: (_url, { signal }) => {
            upstreamSignal = signal;
            resolveUpstreamStarted();
            return new Promise((_resolve, reject) => {
                signal.addEventListener('abort', () => {
                    resolveUpstreamAborted();
                    reject(new Error('Upstream aborted'));
                });
            });
        }
    });

    const srv = await startTempServer(createApp({ extractor }));
    try {
        const clientController = new AbortController();
        const form = new FormData();
        form.append('audio', new Blob([VALID_WEBM_BYTES], { type: 'audio/webm' }), 'note.webm');

        const reqPromise = fetch(`${srv.baseUrl}/api/voice-to-tasks`, {
            method: 'POST',
            headers: DEFAULT_CLIENT_HEADERS,
            body: form,
            signal: clientController.signal
        }).catch(() => {});

        await upstreamStarted;
        assert.equal(upstreamSignal.aborted, false);

        clientController.abort();
        await Promise.race([
            upstreamAborted,
            new Promise((_res, rej) => setTimeout(() => rej(new Error('Upstream fetch was not aborted on client disconnect')), 1500))
        ]);
        assert.equal(upstreamSignal.aborted, true);
        await reqPromise;
    } finally {
        await stopTempServer(srv.server);
    }
});

test('POST /api/voice-to-tasks returns HTTP 502 on upstream HTTP error, timeout, or schema violation and wipes raw audio buffer', async () => {
    let capturedBuffer = null;

    const sendSampleAudio = async (targetUrl) => {
        const form = new FormData();
        form.append('audio', new Blob([VALID_WEBM_BYTES], { type: 'audio/webm' }), 'clip.webm');
        const res = await fetch(`${targetUrl}/api/voice-to-tasks`, {
            method: 'POST',
            headers: DEFAULT_CLIENT_HEADERS,
            body: form
        });
        return { status: res.status, body: await res.json() };
    };

    // 1. Upstream HTTP 500 -> clean HTTP 502 without leaking key + raw buffer zeroed
    const httpErrExtractor = createVoiceExtractor({
        env: { GEMINI_API_KEY: 'super-secret-value' },
        fetchImpl: async () => new Response('Internal provider error', { status: 500 })
    });
    const s1 = await startTempServer(
        createApp({
            extractor: async (input) => {
                capturedBuffer = input.buffer;
                return httpErrExtractor(input);
            }
        })
    );
    try {
        const r1 = await sendSampleAudio(s1.baseUrl);
        assert.equal(r1.status, 502);
        assert.equal(r1.body.error.includes('super-secret-value'), false);
        assert.ok(Buffer.isBuffer(capturedBuffer));
        assert.equal(capturedBuffer.every((byte) => byte === 0), true);
    } finally {
        await stopTempServer(s1.server);
    }

    // 2. Upstream timeout -> clean HTTP 502
    const timeoutExtractor = createVoiceExtractor({
        env: { GEMINI_API_KEY: 'dummy-key', VOICE_EXTRACTOR_TIMEOUT_MS: '25' },
        fetchImpl: (_url, { signal }) =>
            new Promise((_resolve, reject) => {
                signal.addEventListener('abort', () => reject(new Error('Aborted')));
            })
    });
    const s2 = await startTempServer(createApp({ extractor: timeoutExtractor }));
    try {
        const r2 = await sendSampleAudio(s2.baseUrl);
        assert.equal(r2.status, 502);
        assert.match(r2.body.error, /timed out/i);
    } finally {
        await stopTempServer(s2.server);
    }

    // 3. Invalid model schema output -> clean HTTP 502
    const badSchemaExtractor = createVoiceExtractor({
        env: { GEMINI_API_KEY: 'dummy-key' },
        fetchImpl: async () =>
            makeGeminiSuccessResponse({
                transcriptSnippet: 'Hello',
                tasks: [{ title: 'Broken confidence', description: '', dueDate: '', confidence: 4.2 }]
            })
    });
    const s3 = await startTempServer(createApp({ extractor: badSchemaExtractor }));
    try {
        const r3 = await sendSampleAudio(s3.baseUrl);
        assert.equal(r3.status, 502);
        assert.match(r3.body.error, /confidence/i);
    } finally {
        await stopTempServer(s3.server);
    }

    // 4. Missing GEMINI_API_KEY -> clean HTTP 503
    const missingKeyExtractor = createVoiceExtractor({
        env: {},
        fetchImpl: async () => {
            throw new Error('fetch should not be called when key is missing');
        }
    });
    const s4 = await startTempServer(createApp({ extractor: missingKeyExtractor }));
    try {
        const r4 = await sendSampleAudio(s4.baseUrl);
        assert.equal(r4.status, 503);
        assert.match(r4.body.error, /GEMINI_API_KEY/);
    } finally {
        await stopTempServer(s4.server);
    }
});

test('voiceExtractor normalizes fenced JSON, calendar dates, and rejects malformed outputs', async () => {
    assert.equal(normalizeAudioMimeType('Audio/WebM; codecs=opus'), 'audio/webm');

    const fencedExtractor = createVoiceExtractor({
        env: { GEMINI_API_KEY: 'dummy-key' },
        fetchImpl: async () =>
            makeGeminiSuccessResponse(
                {
                    transcriptSnippet: 'Check calendar.',
                    tasks: [
                        { title: 'Invalid calendar date', description: '', dueDate: '2026-02-31', confidence: 0.7 }
                    ]
                },
                { wrapFence: true }
            )
    });

    const parsed = await fencedExtractor({
        buffer: Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]),
        mimeType: 'audio/mp4'
    });
    assert.equal(parsed.tasks[0].dueDate, '');

    assert.throws(
        () => normalizeExtractionOutput({ transcriptSnippet: 123, tasks: [] }),
        (err) => err instanceof VoiceExtractorError && err.statusCode === 502
    );
    assert.throws(
        () =>
            normalizeExtractionOutput({
                transcriptSnippet: 'ok',
                tasks: [{ title: '   ', description: '', dueDate: '', confidence: 0.5 }]
            }),
        (err) => err instanceof VoiceExtractorError && err.statusCode === 502
    );
});
