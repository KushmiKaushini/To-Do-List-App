# Voice-to-Tasks API Server

Thin Node/Express proxy that accepts multipart `audio/*` uploads from the browser client, forwards the in-memory audio buffer to Google Gemini's multimodal `generateContent` endpoint, validates/normalizes the structured JSON output, and discards raw audio immediately after the request completes.

## Setup

```bash
cd server
npm install
cp .env.example .env
```

Edit `server/.env` and set your `GEMINI_API_KEY` (never commit `server/.env`; it is listed in `.gitignore`).

## Environment Variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `GEMINI_API_KEY` | **Yes** (for live extraction) | *(none)* | Google Gemini API key. Sent strictly via the `x-goog-api-key` HTTP header and never hardcoded or logged. |
| `GEMINI_MODEL` | No | `gemini-2.5-flash` | Gemini model supporting multimodal audio input and structured JSON output. |
| `VOICE_EXTRACTOR_TIMEOUT_MS` | No | `20000` | Upstream AI request timeout in milliseconds (kept below the client's 30s timeout). |
| `GEMINI_API_BASE_URL` | No | `https://generativelanguage.googleapis.com/v1beta` | Optional Gemini REST API base URL override. |
| `PORT` | No | `3001` | Port the Express server listens on. |
| `HOST` | No | `127.0.0.1` | Bind host for local development. |

`server/index.js` automatically loads `server/.env` on startup (using Node's built-in `process.loadEnvFile`) without overwriting variables already set in the environment.

## Running the Server

```bash
cd server
npm start
```

The server listens on `http://127.0.0.1:3001` by default.

## API Contract

### `GET /api/health`
Returns `200 OK` with `{ "status": "ok" }`.

### `POST /api/voice-to-tasks`
- **Headers:** `X-Voice-Client: 1` (required to trigger CORS preflight and block simple cross-site POSTs).
- **Content-Type:** `multipart/form-data` with required single file field `audio` (supported audio MIME + magic-byte check: `webm`, `mp4`/`m4a`, `ogg`, `wav`, `mp3`, `flac`, `aac`; max `10 MB`).
- **200 OK Response:**
  ```json
  {
    "transcriptSnippet": "Buy groceries tomorrow and send the Q4 update by Friday.",
    "tasks": [
      {
        "title": "Buy groceries",
        "description": "Captured from voice note",
        "dueDate": "2026-12-26",
        "confidence": 0.94
      }
    ]
  }
  ```
- **Error Responses:**
  - `400`: Missing or empty `audio` field, or extra multipart fields.
  - `403`: Disallowed `Origin` or missing `X-Voice-Client: 1` header.
  - `413`: Audio file exceeds `10 MB`.
  - `415`: Unsupported audio MIME type or mismatched file magic bytes.
  - `429`: Per-IP rate limit exceeded.
  - `502`: Upstream AI provider HTTP error, timeout, network failure, or malformed/invalid schema output.
  - `503`: Missing `GEMINI_API_KEY` server configuration.

## Security & Privacy Guardrails

- **In-memory audio only:** Uses `multer.memoryStorage()`, never writes audio to disk, and zeroes/releases `req.file.buffer` in a `finally` block as soon as the request finishes.
- **No secret leakage:** `GEMINI_API_KEY` is read strictly from `process.env`, sent via `x-goog-api-key` header (never in query strings), and never logged or echoed in error responses.
- **Localhost CORS allowlist:** Only `http(s)://localhost`, `127.0.0.1`, and `[::1]` origins receive `Access-Control-Allow-Origin`.

## Running Tests

Tests mock the upstream Gemini HTTP call so no live API key or network access is required:

```bash
# Run server tests only
cd server
npm test

# Or run the full client + server suite from repo root
node --test
```
