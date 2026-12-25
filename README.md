# To-Do List App (Local-First + Voice-to-Tasks AI)

A local-first To-Do productivity web application built with native ES Modules, a restrained frosted-glass SaaS interface, Web Crypto PBKDF2 authentication, per-user storage isolation, and human-in-the-loop multimodal Voice-to-Tasks AI extraction backed by a thin Node/Express proxy.

---

## Key Features

### Local-First Auth & Per-User Isolation
- **Web Crypto PBKDF2 Authentication:** Sign Up, Sign In, Sign Out, and local account switching powered by `crypto.subtle` PBKDF2-HMAC-SHA256 (`210,000` iterations, 16-byte random per-user salt, constant-time comparison). Plaintext passwords are never persisted or logged.
- **Per-User `v7` Storage Namespacing:** Account registry (`auth_accounts_v7`) and active session (`auth_session_v7`) isolate each user's data under `tasks_v7_<accountId>` and `profile_v7_<accountId>`.
- **Non-Destructive `v6 -> v7` Migration:** Existing legacy `tasks_v6` / `profile_v6` data is safely copied once into the first authenticated account (stripping any legacy plaintext password field and recording `v6_migrated_to_v7`) without automatically deleting the original `v6` keys.
- **Account-Scoped Voice Drafts (IndexedDB):** Audio recordings and uploads are saved as binary `Blob` drafts in IndexedDB (`todo_voice_drafts_v1`, DB v2 with `accountId` index) before upload — keeping binary audio out of `localStorage`, recovering interrupted `'uploading'` drafts on startup, and isolating drafts strictly by `accountId`.

### Multimodal Voice-to-Tasks AI Extraction
- **Client Capture & Human-in-the-Loop Review:** `MediaRecorder` MIME negotiation (`audio/webm;codecs=opus`, `audio/mp4`, `audio/webm`), tabular elapsed timer, max-duration guard (`02:00`), optional audio file upload, editable transcript snippet, and editable extracted task checklist (`title`, `description`, `dueDate`, confidence badge).
- **Atomic Batch Approval & Retry:** Approved tasks commit atomically via `store.addTasks()` (rolling back on `QuotaExceededError`); IndexedDB drafts are deleted only after approval or explicit discard, while failed uploads remain locally persisted for one-click **Retry Upload**.
- **Hardened Node/Express AI Proxy (`server/`):**
  - Reads `GEMINI_API_KEY` strictly from `server/.env` / `process.env` and sends it solely via the `x-goog-api-key` header (never in URLs or logs).
  - Pre-`multer` origin gating (`HTTP 403` for disallowed origins), required `X-Voice-Client: 1` header (enforces CORS preflight), per-IP rate limiting (`HTTP 429`), security headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `X-Frame-Options: DENY`, `x-powered-by` disabled).
  - Gemini-supported audio MIME allowlist, magic-byte header verification, `10 MB` upload cap, in-memory buffer zeroing (`buffer.fill(0)`) in `finally`, server-side JSON schema normalization (`HTTP 502` fallback on upstream/schema errors), and client-disconnect upstream `AbortSignal` cancellation.

### Accessibility & Security Hygiene
- **Zero `innerHTML` / inline `onclick`:** All dynamic DOM nodes are built via `createElement`, `textContent`, and `.value`, paired with a strict Content Security Policy in `index.html`.
- **Keyboard & Screen-Reader Support:** `role="dialog"` / `aria-modal="true"` on all modals, `Tab`/`Shift+Tab` focus trapping, focus restoration on close, consistent `:focus-visible` outlines, WCAG AA color contrast, `100dvh` mobile shell with FAB clearance, and `@media (prefers-reduced-motion: reduce)` support.

---

## Project Structure

```text
To-Do-List-App/
├── .gitignore
├── LICENSE
├── README.md
├── package.json
├── index.html
├── style.css
├── docs/
│   └── audit-report.md
├── js/
│   ├── main.js                   # App bootstrap, navigation, auth/session lifecycle
│   ├── services/
│   │   ├── aiClient.js           # FormData upload, X-Voice-Client header, 30s timeout, strict validation
│   │   └── recorder.js           # getUserMedia + MediaRecorder wrapper, MIME negotiation, stream cleanup
│   ├── state/
│   │   └── store.js              # Central state, atomic addTasks(), auth-gated actions, per-user switching
│   ├── storage/
│   │   ├── audioDb.js            # IndexedDB todo_voice_drafts_v1 (v2), atomic status transitions, recovery
│   │   ├── authStore.js          # Web Crypto PBKDF2 Sign Up / Sign In / Sign Out & session registry
│   │   └── localStore.js         # v7 per-user localStorage persistence, v6->v7 migration, backup validation
│   └── ui/
│       ├── authModal.js          # Accessible Sign In / Sign Up / account picker modal
│       ├── focusTrap.js          # Shared modal Tab/Shift+Tab focus trap & focus restoration helper
│       ├── profileView.js        # Profile CRUD, avatar resize, JSON backup/restore, account session controls
│       ├── tasksView.js          # Active/History lists, quick-add, detailed Add Task modal
│       ├── toast.js              # Accessible toast notifications with Undo & onDismiss cleanup
│       └── voiceModal.js         # Voice capture, processing, retry/discard, and AI task review UI
├── server/
│   ├── .env.example              # Environment variable template (copy to server/.env; never commit secrets)
│   ├── README.md                 # Server API contract and env var reference
│   ├── package.json
│   ├── package-lock.json
│   ├── index.js                  # Entry point (loads server/.env via process.loadEnvFile)
│   ├── app.js                    # Express app, origin/header gating, rate limiting, multer + magic bytes
│   ├── services/
│   │   └── voiceExtractor.js     # Gemini multimodal generateContent client & schema normalizer
│   └── tests/
│       └── voiceApi.test.js      # Mocked HTTP/Express API security and extraction tests
└── tests/
    ├── aiClient.test.js          # Response schema validation, timeout/abort, draft upload lifecycle
    ├── audioDb.test.js           # Atomic IDB transitions, stale draft recovery, CRUD tests
    ├── auth.test.js              # PBKDF2 hashing/verification, v7 isolation, v6 migration, scoped drafts
    ├── localStore.test.js        # Validation, password stripping, avatar allowlist, JSON backups
    ├── polish.test.js            # Reduced motion, Inter weights, ARIA, toast onDismiss, dispose(), .gitignore
    ├── recorder.test.js          # MIME negotiation, max-duration guard, track cleanup on cancel/error
    ├── store.test.js             # UUID batching, atomic addTasks() rollback, profile validation, Undo
    └── voiceModal.test.js        # Voice commit atomicity, reopen retry banner, focus trap, modal DOM checks
```

---

## Quick Start (PowerShell)

**Prerequisites:** Node.js 20.12+ (tested on Node.js v25.9.0; uses native `fetch`, `crypto.subtle`, and `process.loadEnvFile`).

### 1. Configure `server/.env`

```powershell
cd D:\AI_Projects\To-Do-List-App
if (-not (Test-Path server\.env)) { Copy-Item server\.env.example server\.env }
```

Open `server/.env` and set your `GEMINI_API_KEY` (never commit `server/.env`):

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `GEMINI_API_KEY` | **Yes** (live extraction) | *(empty)* | Google Gemini API key (sent via `x-goog-api-key` header only). |
| `GEMINI_MODEL` | No | `gemini-2.5-flash` | Multimodal Gemini model ID. |
| `VOICE_EXTRACTOR_TIMEOUT_MS` | No | `20000` | Upstream Gemini timeout in ms (kept below client's `30000` ms timeout). |
| `PORT` | No | `3001` | Local Express API port. |
| `HOST` | No | `127.0.0.1` | Local bind host. |

### 2. Install & Run the Voice API Server (`http://127.0.0.1:3001`)

```powershell
cd D:\AI_Projects\To-Do-List-App\server
npm install
npm test
npm start
```

### 3. Run the Frontend (`http://127.0.0.1:5173`)

In a second PowerShell terminal:

```powershell
cd D:\AI_Projects\To-Do-List-App
npx --yes http-server -p 5173 -a 127.0.0.1 -c-1
```

Open **`http://127.0.0.1:5173`** in your browser (`-c-1` disables HTTP caching for ES modules during development).

> **Windows Port Note:** Port `5500` can fail with `Error: listen EACCES` on Windows when reserved by Hyper-V / WinNAT excluded TCP port ranges. Using `5173` (or `8080` / `4173`) avoids this reservation; both the app CSP and the server's localhost CORS allowlist work on any `127.0.0.1` / `localhost` port.

---

## Testing & Verification

### Automated Test Suites

All unit and API tests mock upstream network calls and run offline without a live `GEMINI_API_KEY`:

```powershell
# Run full root suite (frontend + server tests)
cd D:\AI_Projects\To-Do-List-App
node --test

# Run server API tests only
cd D:\AI_Projects\To-Do-List-App\server
npm test
```

### Manual Verification Checklist

- [ ] **Git ignore check:** Run `git check-ignore -v server/.env` and confirm `.gitignore` matches `server/.env` (never tracked by `git status`).
- [ ] **Sign Up, Sign Out & `v6 -> v7` migration:** If `tasks_v6` exists in Local Storage, confirm the migration banner shows in `#auth-modal`, create Account A, verify tasks copy into `tasks_v7_<accountId>` while `tasks_v6` stays untouched, and confirm `auth_accounts_v7` stores only `salt` + `passwordHash`.
- [ ] **Account isolation:** Sign out (confirm tasks clear immediately and `#auth-modal` locks the screen), create Account B, confirm Account B starts empty and cannot see Account A's tasks or IndexedDB voice drafts, then switch back via **Profile → Switch Account**.
- [ ] **Voice capture, retry & discard:** Record or upload an audio clip, approve selected tasks into `tasks_v7_<accountId>`, and confirm the IndexedDB draft is deleted. Stop the server (`Ctrl+C`), capture another clip to verify the failed draft persists in `todo_voice_drafts_v1` with **Retry Upload** / **Discard Draft** (including after closing and reopening `#voice-modal`).
- [ ] **Mobile layout (`375px` viewport):** In DevTools device toolbar at `375px` width, verify `100dvh` framing, scrolling past the last task item without FAB overlap, toast placement above the FAB, and single-column stacking of profile action buttons below `380px`.
