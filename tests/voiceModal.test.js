import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    formatElapsedTime,
    getConfidenceMeta,
    inferAudioMimeType,
    commitApprovedVoiceTasks,
    initVoiceModal
} from '../js/ui/voiceModal.js';
import { handleModalFocusTrap, restoreFocusSafely } from '../js/ui/focusTrap.js';
import { createStore } from '../js/state/store.js';
import { TASKS_STORAGE_KEY, PROFILE_STORAGE_KEY } from '../js/storage/localStore.js';
import {
    AUDIO_DRAFT_STATUSES,
    saveAudioDraft,
    getAudioDraft
} from '../js/storage/audioDb.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function createMemoryStorage(initial = {}) {
    const map = new Map(Object.entries(initial));
    let failWrites = false;
    return {
        setFailWrites(v) {
            failWrites = v;
        },
        keys: () => [...map.keys()],
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => {
            if (failWrites) {
                const err = new Error('QuotaExceededError');
                err.name = 'QuotaExceededError';
                throw err;
            }
            map.set(k, String(v));
        },
        removeItem: (k) => map.delete(k)
    };
}

function createMockIndexedDB() {
    const records = new Map();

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
            const req = { result: db, error: null, onupgradeneeded: null, onblocked: null, onsuccess: null, onerror: null };
            queueMicrotask(() => {
                if (req.onupgradeneeded) req.onupgradeneeded({ target: req });
                if (req.onsuccess) req.onsuccess({ target: req });
            });
            return req;
        }
    };
}

function createFakeElement(id = '') {
    const classes = new Set();
    const listeners = new Map();
    const attrs = new Map();
    const el = {
        id,
        value: '',
        textContent: '',
        disabled: false,
        focused: false,
        isConnected: true,
        children: [],
        classList: {
            add: (...cls) => cls.forEach((c) => classes.add(c)),
            remove: (...cls) => cls.forEach((c) => classes.delete(c)),
            toggle: (c, force) => {
                if (force === undefined) {
                    if (classes.has(c)) classes.delete(c);
                    else classes.add(c);
                } else if (force) {
                    classes.add(c);
                } else {
                    classes.delete(c);
                }
            },
            contains: (c) => classes.has(c)
        },
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(fn);
        },
        removeEventListener(type, fn) {
            listeners.get(type)?.delete(fn);
        },
        dispatch(type, event = {}) {
            const evt = { target: el, preventDefault() { this.defaultPrevented = true; }, ...event };
            for (const fn of listeners.get(type) || []) {
                fn(evt);
            }
            return evt;
        },
        setAttribute(k, v) {
            attrs.set(k, v);
        },
        getAttribute(k) {
            return attrs.get(k);
        },
        appendChild(child) {
            this.children.push(child);
            return child;
        },
        focus() {
            this.focused = true;
            if (this._doc) this._doc.activeElement = this;
        },
        contains(other) {
            return other === this || this.children.includes(other);
        },
        querySelectorAll() {
            return [];
        }
    };
    return el;
}

function createFakeVoiceDoc() {
    const ids = [
        'voice-trigger-btn',
        'voice-draft-badge',
        'voice-modal',
        'close-voice-modal-btn',
        'voice-status-text',
        'voice-error-banner',
        'voice-error-message',
        'voice-retry-btn',
        'voice-discard-error-btn',
        'voice-pending-draft-banner',
        'voice-pending-draft-meta',
        'voice-resume-draft-btn',
        'voice-discard-pending-btn',
        'voice-capture-panel',
        'voice-rec-dot',
        'voice-elapsed-timer',
        'voice-max-duration',
        'voice-record-btn',
        'voice-stop-btn',
        'voice-cancel-rec-btn',
        'voice-file-input',
        'voice-file-btn',
        'voice-processing-panel',
        'voice-processing-text',
        'voice-abort-upload-btn',
        'voice-review-panel',
        'voice-transcript-input',
        'voice-selected-count',
        'voice-review-empty',
        'voice-tasks-list',
        'voice-approve-btn',
        'voice-discard-review-btn'
    ];

    const elements = new Map();
    const docListeners = new Map();
    const doc = {
        activeElement: null,
        getElementById: (id) => elements.get(id) || null,
        createElement: (tag) => {
            const el = createFakeElement(tag);
            el._doc = doc;
            return el;
        },
        addEventListener(type, fn) {
            if (!docListeners.has(type)) docListeners.set(type, new Set());
            docListeners.get(type).add(fn);
        },
        removeEventListener(type, fn) {
            docListeners.get(type)?.delete(fn);
        },
        listenerCount: (type) => docListeners.get(type)?.size || 0
    };

    for (const id of ids) {
        const el = createFakeElement(id);
        el._doc = doc;
        elements.set(id, el);
    }

    // Initial hidden states matching index.html
    for (const hiddenId of [
        'voice-draft-badge',
        'voice-modal',
        'voice-error-banner',
        'voice-pending-draft-banner',
        'voice-stop-btn',
        'voice-cancel-rec-btn',
        'voice-processing-panel',
        'voice-review-panel',
        'voice-review-empty'
    ]) {
        elements.get(hiddenId).classList.add('hidden');
    }

    return { doc, elements };
}

test('formatElapsedTime, getConfidenceMeta, and inferAudioMimeType format and infer accurately', () => {
    assert.equal(formatElapsedTime(0), '00:00');
    assert.equal(formatElapsedTime(9500), '00:09');
    assert.equal(formatElapsedTime(120000), '02:00');
    assert.equal(formatElapsedTime(-100), '00:00');

    assert.deepEqual(getConfidenceMeta(0.94), { label: '94%', tier: 'high' });
    assert.deepEqual(getConfidenceMeta(0.72), { label: '72%', tier: 'medium' });
    assert.deepEqual(getConfidenceMeta(0.41), { label: '41%', tier: 'low' });
    assert.deepEqual(getConfidenceMeta(1.5), { label: '100%', tier: 'high' });

    assert.equal(inferAudioMimeType({ type: 'audio/webm', name: 'note.bin' }), 'audio/webm');
    assert.equal(inferAudioMimeType({ type: '', name: 'Recording.M4A' }), 'audio/mp4');
    assert.equal(inferAudioMimeType({ type: '', name: 'clip.opus' }), 'audio/ogg');
    assert.equal(inferAudioMimeType({ type: '', name: 'voice.wav' }), 'audio/wav');
    assert.equal(inferAudioMimeType({ type: '', name: 'notes.txt' }), '');
});

test('commitApprovedVoiceTasks commits atomically via store.addTasks, rolls back on QuotaExceededError, and deletes draft only on approval', async () => {
    const storage = createMemoryStorage();
    const store = createStore({ storage });
    store.init();
    store.createProfile({ username: 'Alex', email: 'alex@example.com' });

    const events = [];
    store.subscribe((_state, type) => events.push(type));

    const mockIdb = createMockIndexedDB();
    const draft = await saveAudioDraft(
        { blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' }), durationMs: 3000 },
        mockIdb
    );

    // 1. Rejects empty selection
    const noneSelected = await commitApprovedVoiceTasks({
        draftId: draft.id,
        tasks: [{ selected: false, title: 'Skipped', description: '', dueDate: '' }],
        store,
        indexedDBImpl: mockIdb
    });
    assert.equal(noneSelected.ok, false);
    assert.ok(await getAudioDraft(draft.id, mockIdb));

    // 2. Rejects empty title on selected task and preserves original index
    const emptyTitle = await commitApprovedVoiceTasks({
        draftId: draft.id,
        tasks: [
            { selected: false, title: 'Unchecked task', description: '', dueDate: '' },
            { selected: true, title: '   ', description: 'Missing title', dueDate: '' }
        ],
        store,
        indexedDBImpl: mockIdb
    });
    assert.equal(emptyTitle.ok, false);
    assert.equal(emptyTitle.invalidIndex, 1);
    assert.ok(await getAudioDraft(draft.id, mockIdb));
    assert.equal(store.getState().tasks.length, 0);

    // 3. QuotaExceededError rolls back ALL tasks in batch and keeps IndexedDB draft intact
    storage.setFailWrites(true);
    const quotaFail = await commitApprovedVoiceTasks({
        draftId: draft.id,
        tasks: [
            { selected: true, title: 'Task A', description: '', dueDate: '' },
            { selected: true, title: 'Task B', description: '', dueDate: '' }
        ],
        store,
        indexedDBImpl: mockIdb
    });
    assert.equal(quotaFail.ok, false);
    assert.equal(store.getState().tasks.length, 0);
    assert.ok(await getAudioDraft(draft.id, mockIdb));
    assert.deepEqual(events, []);

    // 4. Retry succeeds atomically with 1 'tasks' event, deletes IDB draft, and keeps localStorage keys intact
    storage.setFailWrites(false);
    const approved = await commitApprovedVoiceTasks({
        draftId: draft.id,
        tasks: [
            { selected: false, title: 'Do not add', description: '', dueDate: '' },
            { selected: true, title: '  Buy groceries ', description: 'Milk and eggs', dueDate: '2026-12-26' },
            { selected: true, title: 'Send Q4 update', description: '', dueDate: '2026-12-28' }
        ],
        store,
        indexedDBImpl: mockIdb
    });

    assert.equal(approved.ok, true);
    assert.equal(approved.addedCount, 2);
    assert.equal(await getAudioDraft(draft.id, mockIdb), null);
    assert.deepEqual(events, ['tasks']);
    assert.equal(store.getState().tasks.length, 2);
    assert.deepEqual(storage.keys().sort(), [PROFILE_STORAGE_KEY, TASKS_STORAGE_KEY]);
});

test('voiceModal recovers stale uploading drafts, preserves reopen Saved Draft banner after failure, deduplicates concurrent uploads, and cleans listeners on dispose', async () => {
    const mockIdb = createMockIndexedDB();
    const stuckDraft = await saveAudioDraft(
        {
            blob: new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])], { type: 'audio/webm' }),
            status: AUDIO_DRAFT_STATUSES.UPLOADING,
            durationMs: 4000
        },
        mockIdb
    );

    const storage = createMemoryStorage();
    const store = createStore({ storage });
    store.init();

    const { doc, elements } = createFakeVoiceDoc();
    let uploadCalls = 0;
    let shouldFail = true;

    const modalCtrl = initVoiceModal({
        store,
        toast: { show() {} },
        doc,
        win: null,
        indexedDBImpl: mockIdb,
        uploadDraftFn: async (draftId) => {
            uploadCalls += 1;
            if (shouldFail) {
                throw new Error('Server offline');
            }
            return {
                draftId,
                transcriptSnippet: 'Recovered transcript',
                tasks: [{ title: 'Recovered task', description: '', dueDate: '', confidence: 0.91 }]
            };
        }
    });

    // Startup recovery flips 'uploading' -> 'failed' and shows draft badge
    await modalCtrl.initializeDraftRecovery();
    const recovered = await getAudioDraft(stuckDraft.id, mockIdb);
    assert.equal(recovered.status, AUDIO_DRAFT_STATUSES.FAILED);
    assert.equal(elements.get('voice-draft-badge').classList.contains('hidden'), false);

    // Open modal -> Saved Audio Draft banner is visible
    await modalCtrl.openModal();
    assert.equal(elements.get('voice-pending-draft-banner').classList.contains('hidden'), false);

    // Failed upload shows error banner with Retry button
    await modalCtrl.processDraft(stuckDraft.id);
    assert.equal(elements.get('voice-error-banner').classList.contains('hidden'), false);
    assert.equal(elements.get('voice-retry-btn').classList.contains('hidden'), false);

    // Close and reopen modal -> Saved Audio Draft banner MUST be visible (regression test!)
    modalCtrl.closeModal();
    await modalCtrl.openModal();
    assert.equal(elements.get('voice-pending-draft-banner').classList.contains('hidden'), false);

    // Concurrent processDraft calls for same draft deduplicate to a single upload
    shouldFail = false;
    uploadCalls = 0;
    await Promise.all([
        modalCtrl.processDraft(stuckDraft.id),
        modalCtrl.processDraft(stuckDraft.id)
    ]);
    assert.equal(uploadCalls, 1);
    assert.equal(elements.get('voice-review-panel').classList.contains('hidden'), false);

    // Dispose detaches document keydown listener
    assert.equal(doc.listenerCount('keydown'), 1);
    modalCtrl.dispose();
    assert.equal(doc.listenerCount('keydown'), 0);
});

test('handleModalFocusTrap wraps Tab/Shift+Tab inside modal and restoreFocusSafely restores opener focus', () => {
    const btn1 = createFakeElement('first');
    const btn2 = createFakeElement('last');
    const opener = createFakeElement('opener');
    const doc = { activeElement: btn2 };
    btn1._doc = doc;
    btn2._doc = doc;
    opener._doc = doc;

    const modal = {
        children: [btn1, btn2],
        contains: (el) => el === btn1 || el === btn2,
        querySelectorAll: () => [btn1, btn2]
    };

    // Tab on last wraps to first
    const tabEvt = { key: 'Tab', shiftKey: false, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    handleModalFocusTrap(modal, tabEvt, doc);
    assert.equal(tabEvt.defaultPrevented, true);
    assert.equal(doc.activeElement, btn1);

    // Shift+Tab on first wraps to last
    const shiftTabEvt = { key: 'Tab', shiftKey: true, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    handleModalFocusTrap(modal, shiftTabEvt, doc);
    assert.equal(shiftTabEvt.defaultPrevented, true);
    assert.equal(doc.activeElement, btn2);

    // Restore focus returns to opener
    restoreFocusSafely(opener);
    assert.equal(doc.activeElement, opener);
});

test('index.html includes #voice-modal IDs, #add-task-modal dialog ARIA, Voice trigger, and local dev CSP connect-src', async () => {
    const html = await fs.readFile(path.join(rootDir, 'index.html'), 'utf8');

    assert.match(html, /connect-src[^"]*http:\/\/127\.0\.0\.1:3001/);
    assert.match(html, /connect-src[^"]*http:\/\/localhost:3001/);
    assert.match(
        html,
        /<div id="add-task-modal"[^>]*role="dialog"[^>]*aria-modal="true"[^>]*aria-labelledby="add-task-modal-title"/
    );
    assert.match(html, /<h2 id="add-task-modal-title">/);
    assert.match(
        html,
        /<div id="voice-modal"[^>]*role="dialog"[^>]*aria-modal="true"[^>]*aria-labelledby="voice-modal-title"/
    );

    const requiredIds = [
        'voice-trigger-btn',
        'voice-draft-badge',
        'voice-modal',
        'close-voice-modal-btn',
        'voice-status-text',
        'voice-error-banner',
        'voice-error-message',
        'voice-retry-btn',
        'voice-discard-error-btn',
        'voice-pending-draft-banner',
        'voice-pending-draft-meta',
        'voice-resume-draft-btn',
        'voice-discard-pending-btn',
        'voice-capture-panel',
        'voice-rec-dot',
        'voice-elapsed-timer',
        'voice-max-duration',
        'voice-record-btn',
        'voice-stop-btn',
        'voice-cancel-rec-btn',
        'voice-file-input',
        'voice-file-btn',
        'voice-processing-panel',
        'voice-processing-text',
        'voice-abort-upload-btn',
        'voice-review-panel',
        'voice-transcript-input',
        'voice-selected-count',
        'voice-review-empty',
        'voice-tasks-list',
        'voice-approve-btn',
        'voice-discard-review-btn'
    ];

    for (const id of requiredIds) {
        assert.match(html, new RegExp(`id="${id}"`), `Missing id="${id}" in index.html`);
    }
});
