import express from 'express';
import cors from 'cors';
import multer from 'multer';
import {
    extractTasksFromAudio,
    normalizeAudioMimeType,
    normalizeExtractionOutput,
    SUPPORTED_AUDIO_MIME_TYPES,
    VoiceExtractorError
} from './services/voiceExtractor.js';

export const MAX_AUDIO_BYTES = 10 * 1024 * 1024; // 10 MB
export const VOICE_CLIENT_HEADER = 'X-Voice-Client';
export const VOICE_CLIENT_HEADER_VALUE = '1';

export const DEFAULT_RATE_LIMIT = Object.freeze({
    windowMs: 60_000,
    maxRequests: 20
});

const LOCALHOST_ORIGIN_REGEX = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

export function isAllowedDevOrigin(origin) {
    if (!origin) return true; // Non-browser / same-origin / curl / test clients
    return LOCALHOST_ORIGIN_REGEX.test(origin);
}

/**
 * Inspect initial magic bytes to ensure uploaded buffers genuinely match
 * a Gemini-supported audio container/codec instead of trusting Content-Type alone.
 */
export function hasValidAudioMagicBytes(buffer, mimeType) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 4) return false;
    const normalized = normalizeAudioMimeType(mimeType);

    const isWebm =
        buffer[0] === 0x1a &&
        buffer[1] === 0x45 &&
        buffer[2] === 0xdf &&
        buffer[3] === 0xa3;

    const isMp4Box =
        buffer.length >= 8 &&
        buffer.subarray(4, 8).toString('ascii') === 'ftyp';

    const isOgg = buffer.subarray(0, 4).toString('ascii') === 'OggS';

    const isWav =
        buffer.length >= 12 &&
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WAVE';

    const isFlac = buffer.subarray(0, 4).toString('ascii') === 'fLaC';

    const isId3 =
        buffer[0] === 0x49 && // I
        buffer[1] === 0x44 && // D
        buffer[2] === 0x33;   // 3

    const isMpegSync = buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0;
    const isAdtsSync = buffer[0] === 0xff && (buffer[1] & 0xf0) === 0xf0;
    const isAdif = buffer.subarray(0, 4).toString('ascii') === 'ADIF';

    switch (normalized) {
        case 'audio/webm':
            return isWebm;
        case 'audio/mp4':
        case 'audio/m4a':
        case 'audio/x-m4a':
            return isMp4Box;
        case 'audio/ogg':
            return isOgg;
        case 'audio/wav':
        case 'audio/wave':
        case 'audio/x-wav':
            return isWav;
        case 'audio/flac':
            return isFlac;
        case 'audio/mpeg':
        case 'audio/mp3':
            return isId3 || isMpegSync;
        case 'audio/aac':
            return isAdtsSync || isAdif || isMp4Box;
        default:
            return false;
    }
}

class UnsupportedAudioMimeError extends Error {
    constructor(message) {
        super(message);
        this.name = 'UnsupportedAudioMimeError';
        this.statusCode = 415;
    }
}

function createRateLimiter({ windowMs, maxRequests, now = () => Date.now() }) {
    const hits = new Map();

    return function rateLimitMiddleware(req, res, next) {
        const currentTime = now();
        const key = req.ip || req.socket?.remoteAddress || 'unknown';

        // Prune expired buckets opportunistically to avoid unbounded Map growth
        if (hits.size > 1000) {
            for (const [entryKey, timestamps] of hits.entries()) {
                const fresh = timestamps.filter((t) => currentTime - t < windowMs);
                if (fresh.length === 0) hits.delete(entryKey);
                else hits.set(entryKey, fresh);
            }
        }

        const recent = (hits.get(key) || []).filter((t) => currentTime - t < windowMs);
        if (recent.length >= maxRequests) {
            const oldestInWindow = recent[0];
            const retryAfterSec = Math.max(1, Math.ceil((windowMs - (currentTime - oldestInWindow)) / 1000));
            res.setHeader('Retry-After', String(retryAfterSec));
            res.status(429).json({
                error: 'Too many voice extraction requests. Please wait a moment and try again.'
            });
            return;
        }

        recent.push(currentTime);
        hits.set(key, recent);
        next();
    };
}

export function createApp({
    extractor = extractTasksFromAudio,
    rateLimit = DEFAULT_RATE_LIMIT
} = {}) {
    const app = express();
    app.disable('x-powered-by');

    // Apply baseline API security & no-store privacy headers on every response
    app.use((_req, res, next) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Frame-Options', 'DENY');
        next();
    });

    // Explicitly reject disallowed cross-site origins BEFORE multer or extractor runs
    // (blocks simple cross-origin multipart/form-data POSTs that skip CORS preflight)
    app.use((req, res, next) => {
        const origin = req.headers.origin;
        if (origin && !isAllowedDevOrigin(origin)) {
            res.status(403).json({ error: 'Origin is not allowed.' });
            return;
        }
        next();
    });

    app.use(
        cors({
            origin(origin, callback) {
                if (isAllowedDevOrigin(origin)) {
                    callback(null, true);
                } else {
                    callback(null, false);
                }
            },
            methods: ['GET', 'POST', 'OPTIONS'],
            allowedHeaders: ['Content-Type', VOICE_CLIENT_HEADER]
        })
    );

    const voiceRateLimiter =
        rateLimit && rateLimit.maxRequests > 0 && rateLimit.windowMs > 0
            ? createRateLimiter(rateLimit)
            : (_req, _res, next) => next();

    const requireVoiceClientHeader = (req, res, next) => {
        const headerVal = req.get(VOICE_CLIENT_HEADER);
        if (headerVal !== VOICE_CLIENT_HEADER_VALUE) {
            res.status(403).json({
                error: `Missing or invalid required header "${VOICE_CLIENT_HEADER}".`
            });
            return;
        }
        next();
    };

    const upload = multer({
        storage: multer.memoryStorage(),
        limits: {
            fileSize: MAX_AUDIO_BYTES,
            files: 1,
            fields: 0,
            parts: 1
        },
        fileFilter(_req, file, cb) {
            const normalizedMime = normalizeAudioMimeType(file.mimetype);
            if (!SUPPORTED_AUDIO_MIME_TYPES.has(normalizedMime)) {
                cb(
                    new UnsupportedAudioMimeError(
                        'Unsupported audio MIME type. Accepted formats: webm, mp4/m4a, ogg, wav, mp3, flac, aac.'
                    )
                );
                return;
            }
            cb(null, true);
        }
    });

    app.get('/api/health', (_req, res) => {
        res.status(200).json({ status: 'ok' });
    });

    app.post(
        '/api/voice-to-tasks',
        requireVoiceClientHeader,
        voiceRateLimiter,
        upload.single('audio'),
        async (req, res, next) => {
            if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
                res.status(400).json({ error: 'Missing required non-empty audio file field "audio".' });
                return;
            }

            const upstreamAbortController = new AbortController();
            const onResponseClose = () => {
                if (!res.writableEnded) {
                    upstreamAbortController.abort(new Error('Client disconnected.'));
                }
            };
            res.on('close', onResponseClose);

            try {
                const normalizedMime = normalizeAudioMimeType(req.file.mimetype);
                if (!hasValidAudioMagicBytes(req.file.buffer, normalizedMime)) {
                    throw new UnsupportedAudioMimeError(
                        'Uploaded file content does not match a supported audio format.'
                    );
                }

                const result = await extractor({
                    buffer: req.file.buffer,
                    mimeType: req.file.mimetype,
                    originalName: req.file.originalname,
                    signal: upstreamAbortController.signal
                });

                if (upstreamAbortController.signal.aborted || res.writableEnded) {
                    return;
                }

                // Enforce strict validated response contract before returning HTTP 200
                const responseBody = normalizeExtractionOutput(result);
                res.status(200).json(responseBody);
            } catch (err) {
                if (upstreamAbortController.signal.aborted && res.destroyed) {
                    return;
                }
                next(err);
            } finally {
                res.off('close', onResponseClose);
                // Wipe and release raw audio buffer immediately; never persist audio to disk
                if (req.file) {
                    if (Buffer.isBuffer(req.file.buffer)) {
                        req.file.buffer.fill(0);
                    }
                    req.file.buffer = null;
                    req.file = null;
                }
            }
        }
    );

    // Centralized upload & error handler
    app.use((err, _req, res, _next) => {
        if (res.headersSent) return;

        if (err instanceof multer.MulterError) {
            if (err.code === 'LIMIT_FILE_SIZE') {
                res.status(413).json({ error: 'Audio file exceeds maximum allowed size of 10 MB.' });
                return;
            }
            res.status(400).json({ error: `Upload error: ${err.message}` });
            return;
        }

        if (err instanceof UnsupportedAudioMimeError) {
            res.status(415).json({ error: err.message });
            return;
        }

        if (err instanceof VoiceExtractorError) {
            if (err.code === 'CLIENT_ABORTED') {
                res.status(499).end();
                return;
            }
            console.error(`Voice extraction error [${err.code}] (HTTP ${err.statusCode}): ${err.message}`);
            res.status(err.statusCode).json({ error: err.publicMessage });
            return;
        }

        console.error('Server error:', err?.message || 'Unexpected error');
        res.status(500).json({ error: 'Internal server error.' });
    });

    return app;
}
