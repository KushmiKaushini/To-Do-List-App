# Full-Project Audit Report

**Scope:** `index.html`, `style.css`, `script.js` (post-cleanup baseline)  
**Date:** 2026-12-23  

All JS-referenced DOM IDs exist in `index.html` (`0` missing IDs), and the core XSS vectors in `createTaskElement()` and `renderHeader()` are resolved. Below are the remaining findings, schema/security risks before adding Voice + AI, architectural verdict, and prioritized fix list.

---

## 1. Audit Findings Table

| # | Severity | Category | Location | Finding |
|---|---|---|---|---|
| F1 | **High** | Security / Privacy | [script.js](../script.js#L189-L191), [L481](../script.js#L481), [L598](../script.js#L598) | User password is stored in **plaintext** in `localStorage` (`profile_v6`) and exported in **plaintext** in JSON backups. |
| F2 | **High** | Bug / Data Loss | [script.js](../script.js#L435-L470), [L512-L515](../script.js#L512-L515) | Importing a JSON file that omits `profile_v6` sets `userProfile = null` and **wipes the active profile**. Also, Import is only rendered inside `#read-profile-container` ([index.html](../index.html#L136-L144)), so a fresh user with no profile cannot restore a backup without creating a dummy profile first. |
| F3 | **High** | Bug / Schema | [script.js](../script.js#L350) | `id: Date.now()` collides when multiple tasks are created in the same millisecond (will break `toggleTask`/`deleteTask` during batch AI voice extraction). |
| F4 | **Medium** | Bug / Quota | [script.js](../script.js#L622-L638), [L186-L198](../script.js#L186-L198) | Avatar upload has no MIME or file-size check; large photos easily exceed the ~5 MB `localStorage` quota and cause subsequent `saveData()` calls to fail. |
| F5 | **Medium** | Bug / UI State | [script.js](../script.js#L608-L615), [L684-L689](../script.js#L684-L689) | `#edit-avatar-preview` is never synced on Edit open or reset on Cancel — reopening Edit shows `👤` instead of the current avatar, or retains a cancelled preview image. |
| F6 | **Medium** | Bug / Resilience | [script.js](../script.js#L172-L184) | `loadData()` parses `localStorage` without validating that `tasks_v6` is an array (`{}` passes `|| []` and crashes `tasks.filter` in `renderTodoList`). |
| F7 | **Medium** | Layout / CSS | [style.css](../style.css#L181-L187), [index.html](../index.html#L43-L46) | `display: flex; justify-content: space-between` is on `.section-title h3` instead of `.section-title`, causing the `.badge` sibling to wrap below the heading. |
| F8 | **Medium** | Security / Validation | [script.js](../script.js#L454-L462), [L631](../script.js#L631) | `validateBackupData` permits `data:image/svg+xml;base64,...` and unencrypted `http://` avatar URLs; `editAvatarPreview` interpolates `currentTempImg` into CSS `url('...')` instead of an `<img>` element. |
| F9 | **Low** | Fragile CSS | [index.html](../index.html#L58), [L72](../index.html#L72); [script.js](../script.js#L210-L211) | `#history-view` and `#profile-view` keep `hidden` permanently because navigation only toggles `active`. Adding a global `.hidden { display: none; }` rule later will break both views. |
| F10 | **Low** | A11y / UX | [script.js](../script.js#L301-L305), [L563](../script.js#L563); [index.html](../index.html#L160) | `.task-left` is a clickable `<div>` (no keyboard access); quick-add uses deprecated `keypress`; modal lacks `Escape`/backdrop close; `<label>Profile Picture</label>` lacks `for="avatar-upload"`. |
| F11 | **Low** | CSS / Cleanup | [index.html](../index.html#L9), [style.css](../style.css#L31) | 6 HTML classes have no CSS rules (`.glass-container`, `.header-content`, `.header-row`, `.absolute-top-right`, `.upload-controls`, `.nav-label` — `.upload-controls` leaves avatar preview and Upload button unaligned). `Poppins` is declared in CSS but only `Inter` (400/600) is loaded. `script.js:12` has unused `query` helper and stale `window.*` globals ([L349-L365](../script.js#L349-L365)). |
| F12 | **Low** | UX Edge Case | [script.js](../script.js#L365-L393) | Rapidly deleting two tasks overwrites `lastDeletedTask` (only the second is undoable), and any intermediate toast (e.g., completing a task) replaces the active Undo toast before the 5s window expires. |

---

## 2. LocalStorage Schema & State Coupling Risks (Before Voice Drafts)

1. **`localStorage` cannot store audio drafts:** `localStorage` is synchronous, string-only, and capped at ~5 MB per origin. Base64-encoded voice clips (plus already-uncompressed `avatarImage` data URIs in `profile_v6`) will quickly trigger `QuotaExceededError` and freeze the main thread. Binary audio blobs **must** live in **IndexedDB**, leaving only lightweight metadata/task records in `localStorage` (or migrating all structured data to IndexedDB).
2. **Coupled write path (`saveData()`):** Every task toggle/add re-serializes and writes both `tasks_v6` and `profile_v6` ([script.js](../script.js#L186-L198)), repeatedly re-writing a potentially large base64 avatar image.
3. **Rigid schema with no in-payload version migration:** Schema version exists only in key names (`tasks_v6`, `profile_v6`), not in records. Adding voice-origin metadata (`source`, `draftId`, `createdAt`, `updatedAt`, `tags`) will be silently stripped by `validateBackupData()` ([script.js](../script.js#L426-L432)) unless schema versioning and forward-compatible fields are introduced.
4. **Monolithic IIFE + full-DOM re-render:** All state (`tasks`, `userProfile`, `currentTempImg`, `lastDeletedTask`, `toastTimer`) lives inside one 719-line `DOMContentLoaded` closure, and every change calls `renderAll()`. Async voice recording, upload retries, and AI review drawers will race with `renderAll()` and wipe in-progress UI state if not separated.

---

## 3. Security & Privacy Gaps (Auth/Profile + Future Audio Uploads)

- **Plaintext credentials & illusory client-side auth:** `profile_v6.password` is stored and exported in plaintext and checked client-side. Never reuse this mechanism to guard backend AI endpoints — either drop the local password field for offline mode or implement real server-side auth (HttpOnly session cookies / OAuth / short-lived JWTs) once a backend is added.
- **API key exposure risk for AI/STT:** Calling speech-to-text or LLM APIs directly from browser JS would expose secret keys. Voice uploads **must** terminate at a backend proxy that holds keys, validates caller auth, enforces rate limits and max audio size/duration (e.g., `<= 10 MB` / `<= 2 min`), and sanitizes AI JSON outputs.
- **Audio PII & transport requirements:** `navigator.mediaDevices.getUserMedia` requires a secure context (HTTPS or `localhost`, not `file://`). Voice recordings carry biometric and incidental PII — add explicit mic/cloud-processing disclosure, avoid storing raw audio permanently server-side (delete immediately after transcription), and clear local IndexedDB drafts once confirmed or discarded.
- **Missing CSP & upload hardening:** [index.html](../index.html) has no Content Security Policy; avatar uploads allow arbitrary file types/sizes, and backup import allows `image/svg+xml` and `http://` URLs.

---

## 4. Verdict: Vanilla Stack vs. Frontend Migration (With Exact File Boundaries)

**Verdict: Keep the vanilla stack for Voice + AI v1 — do NOT migrate to React/Next yet — but refactor `script.js` into native ES Modules and add a thin backend proxy for AI calls.**

- **Rationale:** The frontend is ~1,885 LOC across 3 simple views; migrating to a framework first adds build churn and delays Voice + AI with little payoff. However, bolting `MediaRecorder`, IndexedDB drafts, and async AI extraction into the single 719-line `script.js` IIFE will create brittle state races. Native `<script type="module">` gives clean module boundaries and testability immediately with zero framework rewrite. Revisit a framework migration (e.g., Vite + React/Preact) only if you add multi-user real-time sync or rich collaborative editing.

### Proposed File Boundaries

- `index.html` — App shell, views, `#add-task-modal`, new `#voice-capture-modal` / AI review drawer; loads `<script type="module" src="js/main.js">`.
- `style.css` (or `styles/tokens.css`, `styles/app.css`, `styles/voice.css`) — Neon Glass design system + recorder/review UI styles.
- `js/state/store.js` — Central state (`tasks`, `profile`, `voiceDrafts`), pure update actions, `crypto.randomUUID()` IDs, targeted change subscriptions (replaces global `let` vars and `window.*` handlers).
- `js/storage/localStore.js` — Separate `saveTasks()` / `saveProfile()`, `loadData()` validation, `tasks_v6` / `profile_v6` migration hooks, and JSON export/import validation.
- `js/storage/audioDb.js` — IndexedDB store for offline audio `Blob` drafts, timestamps, and upload status (keeps binary audio out of `localStorage`).
- `js/services/recorder.js` — `MediaRecorder` / `getUserMedia` lifecycle, MIME negotiation (`audio/webm;codecs=opus` / `audio/mp4`), max-duration guard, and track cleanup.
- `js/services/aiClient.js` — HTTP client calling `POST /api/voice-to-tasks` with abort/timeout/retry and strict response schema validation.
- `js/ui/tasksView.js`, `js/ui/profileView.js`, `js/ui/voiceModal.js`, `js/ui/toast.js` — Scoped DOM renderers using `textContent`/DOM APIs only (never overwriting sibling views during async updates).
- `js/main.js` — Bootstrap, router, and event wiring.
- `api/voice-to-tasks.js` (serverless function or tiny Node/Express proxy) — Holds STT/LLM API keys, enforces auth/rate limits/size caps, returns validated structured task drafts, and discards audio after processing.
- `tests/` — Unit tests (`node --test`) for `localStore`, `store` (UUIDs, Undo), and `aiClient` response validation.

---

## 5. Prioritized Fix List (Execute Before Starting Voice + AI)

### P0 — Data Safety & Security
1. Remove plaintext `password` from JSON export (and either remove fake client-side password auth for offline mode or replace with real backend auth when adding AI).
2. Switch task IDs from `Date.now()` to `crypto.randomUUID()` (keeping numeric IDs valid in `validateBackupData` for backward compatibility with existing `tasks_v6` backups).
3. Preserve existing `userProfile` when importing a backup that omits `profile_v6` (or explicitly require `profile_v6`), and expose **Import Data (JSON)** in `#create-profile-container` too so fresh installs can restore backups.
4. Validate `loadData()` parsed payloads (`Array.isArray(...)`) and split `saveTasks()` / `saveProfile()` so task edits don't rewrite avatars.

### P1 — Upload & Rendering Hardening
5. Restrict avatar upload & backup `avatarImage` to raster image types (`png`, `jpeg`, `webp`, `gif`), enforce a size cap (e.g., resize via `<canvas>` to `256x256` before saving), and replace `editAvatarPreview.style.backgroundImage` with an `<img>` element synced on Edit open/Cancel.
6. Add a CSP `<meta>` tag (or server header) and restrict external `avatarImage` URLs to `https://` only.

### P2 — Modularization & Core UI Fixes
7. Split `script.js` into the ES module boundaries above (`js/state/`, `js/storage/`, `js/ui/`) and add `tests/` with `node --test`.
8. Fix `.section-title` flex rule ([style.css](../style.css#L181-L187)), style `.upload-controls`, and remove dead `hidden` classes on `#history-view`/`#profile-view` (or toggle them in `setupNavigation`).

### P3 — Accessibility & Polish
9. Make task toggle keyboard-accessible (`<button>` or `role="button"` + `tabindex="0"` + `Enter`/`Space`), replace `keypress` with `keydown`, add `Escape`/backdrop close to `#add-task-modal`, and link `<label for="avatar-upload">`.
10. Load `Inter` weights `400;600;700;800` (or drop `Poppins` from `font-family`) and remove unused `query` / `window.*` globals.
