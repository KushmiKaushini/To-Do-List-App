import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    AUTH_ACCOUNTS_KEY,
    AUTH_SESSION_KEY,
    signUp,
    signIn,
    signOut,
    listAccounts,
    getActiveSession,
    updateAuthAccountMeta,
    deleteAuthAccount,
    generateSalt,
    derivePasswordHash,
    verifyPassword
} from '../js/storage/authStore.js';
import {
    TASKS_STORAGE_KEY,
    PROFILE_STORAGE_KEY,
    V6_MIGRATION_MARKER_KEY,
    getTasksStorageKey,
    getProfileStorageKey,
    migrateV6ToV7ForAccount
} from '../js/storage/localStore.js';
import { createStore } from '../js/state/store.js';
import {
    AUDIO_DRAFT_STATUSES,
    saveAudioDraft,
    getAudioDraft,
    listAudioDrafts,
    listRecoverableAudioDrafts,
    recoverStaleAudioDrafts,
    clearAudioDrafts
} from '../js/storage/audioDb.js';
import { uploadAudioDraft, AiClientError } from '../js/services/aiClient.js';
import { commitApprovedVoiceTasks } from '../js/ui/voiceModal.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function createMemoryStorage(initial = {}) {
    const map = new Map(Object.entries(initial));
    return {
        keys: () => [...map.keys()],
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => map.set(k, String(v)),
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

test('PBKDF2 hashing derives unique salted hashes and verifies passwords without storing plaintext', async () => {
    const storage = createMemoryStorage();
    const salt1 = generateSalt();
    const salt2 = generateSalt();
    assert.notEqual(salt1, salt2);

    const hash1 = await derivePasswordHash('SecretPass123', salt1, { iterations: 10_000 });
    const hash2 = await derivePasswordHash('SecretPass123', salt2, { iterations: 10_000 });
    assert.notEqual(hash1, hash2);
    assert.equal(await verifyPassword('SecretPass123', { salt: salt1, passwordHash: hash1, iterations: 10_000 }), true);
    assert.equal(await verifyPassword('WrongPass123', { salt: salt1, passwordHash: hash1, iterations: 10_000 }), false);

    // Reject weak password & invalid email
    const weakPw = await signUp(
        { username: 'Alice', email: 'alice@example.com', password: 'short' },
        { storage }
    );
    assert.equal(weakPw.ok, false);

    const noDigitPw = await signUp(
        { username: 'Alice', email: 'alice@example.com', password: 'onlyletters' },
        { storage }
    );
    assert.equal(noDigitPw.ok, false);

    const badEmail = await signUp(
        { username: 'Alice', email: 'not-an-email', password: 'Password1' },
        { storage }
    );
    assert.equal(badEmail.ok, false);

    // Valid Sign Up stores salted hash, never plaintext password
    const created = await signUp(
        { username: 'Alice', email: 'Alice@Example.com', password: 'MyPassword99' },
        { storage, iterations: 10_000 }
    );
    assert.equal(created.ok, true);
    assert.equal(created.account.email, 'alice@example.com');
    assert.equal('password' in created.account, false);
    assert.equal('passwordHash' in created.account, false);
    assert.equal('salt' in created.account, false);

    const rawRegistry = storage.getItem(AUTH_ACCOUNTS_KEY);
    assert.ok(rawRegistry);
    assert.equal(rawRegistry.includes('MyPassword99'), false);
    assert.ok(storage.getItem(AUTH_SESSION_KEY));

    // Duplicate email rejected case-insensitively
    const dup = await signUp(
        { username: 'Alice2', email: 'ALICE@example.com', password: 'AnotherPass1' },
        { storage, iterations: 10_000 }
    );
    assert.equal(dup.ok, false);

    // listAccounts omits sensitive crypto fields
    const accounts = listAccounts(storage);
    assert.equal(accounts.length, 1);
    assert.equal('passwordHash' in accounts[0], false);
    assert.equal('salt' in accounts[0], false);

    // Sign Out clears session, Sign In verifies credentials
    signOut({ storage });
    assert.equal(getActiveSession(storage), null);

    const wrongLogin = await signIn({ email: 'alice@example.com', password: 'WrongPassword1' }, { storage });
    assert.equal(wrongLogin.ok, false);
    assert.equal(getActiveSession(storage), null);

    const okLogin = await signIn({ email: 'alice@example.com', password: 'MyPassword99' }, { storage });
    assert.equal(okLogin.ok, true);
    assert.equal(getActiveSession(storage).accountId, created.account.accountId);

    // Metadata sync & deletion
    const metaUpdate = updateAuthAccountMeta(
        created.account.accountId,
        { username: 'Alice Smith', email: 'alice.smith@example.com' },
        { storage }
    );
    assert.equal(metaUpdate.ok, true);
    assert.equal(getActiveSession(storage).username, 'Alice Smith');

    deleteAuthAccount(created.account.accountId, { storage });
    assert.equal(getActiveSession(storage), null);
    assert.equal(listAccounts(storage).length, 0);
});

test('per-user storage isolates tasks_v7_<id> and profile_v7_<id> across account switches and sign-out', async () => {
    const storage = createMemoryStorage();
    const aliceRes = await signUp(
        { username: 'Alice', email: 'alice@example.com', password: 'AlicePass1' },
        { storage, iterations: 10_000 }
    );
    const bobRes = await signUp(
        { username: 'Bob', email: 'bob@example.com', password: 'BobPass123' },
        { storage, iterations: 10_000 }
    );

    const store = createStore({ storage, requireAuth: true });

    // Signed out blocks mutations
    store.init(null);
    assert.equal(store.addTask('Blocked task').ok, false);
    assert.equal(store.addTasks([{ title: 'Blocked batch' }]).ok, false);

    // Sign in as Alice -> add Alice's task
    store.setAccount(aliceRes.session, {
        defaultProfile: { username: 'Alice', email: 'alice@example.com' }
    });
    store.addTask('Alice private task');
    assert.equal(store.getState().tasks.length, 1);
    assert.ok(storage.getItem(getTasksStorageKey(aliceRes.account.accountId)));
    assert.ok(storage.getItem(getProfileStorageKey(aliceRes.account.accountId)));

    // Switch to Bob -> Bob sees 0 tasks and own profile
    store.setAccount(bobRes.session, {
        defaultProfile: { username: 'Bob', email: 'bob@example.com' }
    });
    assert.equal(store.getState().tasks.length, 0);
    assert.equal(store.getState().profile.username, 'Bob');
    store.addTask('Bob private task');

    // Sign out clears in-memory tasks/profile without wiping stored v7 keys
    store.clearSession();
    assert.deepEqual(store.getState().tasks, []);
    assert.equal(store.getState().profile, null);
    assert.equal(store.getState().accountId, null);

    // Switch back to Alice -> Alice still has only her own task
    store.setAccount(aliceRes.session);
    assert.deepEqual(store.getState().tasks.map((t) => t.title), ['Alice private task']);
    assert.equal(store.getState().profile.username, 'Alice');

    // Deleting Alice removes only Alice's v7 keys, leaving Bob untouched
    store.deleteAccount();
    assert.equal(storage.getItem(getTasksStorageKey(aliceRes.account.accountId)), null);
    assert.ok(storage.getItem(getTasksStorageKey(bobRes.account.accountId)));
});

test('one-time non-destructive v6 -> v7 migration copies legacy tasks_v6 / profile_v6 only into the first account', async () => {
    const legacyTasks = [
        { id: 1001, title: 'Legacy task 1', description: 'From v6', dueDate: '2026-12-30', completed: false }
    ];
    const legacyProfile = {
        username: 'LegacyUser',
        email: 'legacy@example.com',
        password: 'old-plaintext-password',
        avatarImage: 'https://example.com/avatar.png'
    };

    const storage = createMemoryStorage({
        [TASKS_STORAGE_KEY]: JSON.stringify(legacyTasks),
        [PROFILE_STORAGE_KEY]: JSON.stringify(legacyProfile)
    });

    const firstAccount = await signUp(
        { username: 'FirstUser', email: 'first@example.com', password: 'FirstPass1' },
        { storage, iterations: 10_000 }
    );
    const secondAccount = await signUp(
        { username: 'SecondUser', email: 'second@example.com', password: 'SecondPass2' },
        { storage, iterations: 10_000 }
    );

    const store = createStore({ storage, requireAuth: true });

    // First account gets migrated tasks + legacy avatar while preserving v6 keys on disk
    const res1 = store.setAccount(firstAccount.session, {
        defaultProfile: { username: 'FirstUser', email: 'first@example.com' },
        runV6Migration: true
    });
    assert.equal(res1.migration.migrated, true);
    assert.equal(res1.migration.taskCount, 1);
    assert.deepEqual(store.getState().tasks.map((t) => t.title), ['Legacy task 1']);
    assert.equal(store.getState().profile.username, 'FirstUser');
    assert.equal(store.getState().profile.avatarImage, 'https://example.com/avatar.png');

    // Legacy v6 keys are NOT deleted automatically
    assert.ok(storage.getItem(TASKS_STORAGE_KEY));
    assert.ok(storage.getItem(PROFILE_STORAGE_KEY));
    assert.ok(storage.getItem(V6_MIGRATION_MARKER_KEY));

    // Migrated v7 profile never stores legacy plaintext password
    const storedV7Profile = JSON.parse(storage.getItem(getProfileStorageKey(firstAccount.account.accountId)));
    assert.equal('password' in storedV7Profile, false);

    // Second account does NOT receive v6 tasks (one-time migration)
    const res2 = store.setAccount(secondAccount.session, {
        defaultProfile: { username: 'SecondUser', email: 'second@example.com' },
        runV6Migration: true
    });
    assert.equal(res2.migration.migrated, false);
    assert.equal(res2.migration.alreadyMigrated, true);
    assert.deepEqual(store.getState().tasks, []);

    // Direct call to migrateV6ToV7ForAccount also no-ops
    const repeat = migrateV6ToV7ForAccount(secondAccount.account.accountId, storage);
    assert.equal(repeat.migrated, false);
    assert.equal(repeat.alreadyMigrated, true);
});

test('IndexedDB voice drafts are strictly scoped by accountId and voice approval blocks when signed out', async () => {
    const mockIdb = createMockIndexedDB();
    const blobA = new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])], { type: 'audio/webm' });
    const blobB = new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1])], { type: 'audio/webm' });

    const draftA = await saveAudioDraft(
        { accountId: 'acct-A', blob: blobA, status: AUDIO_DRAFT_STATUSES.UPLOADING, createdAt: 1000 },
        mockIdb
    );
    const draftB = await saveAudioDraft(
        { accountId: 'acct-B', blob: blobB, status: AUDIO_DRAFT_STATUSES.PENDING, createdAt: 2000 },
        mockIdb
    );

    // Scoped listing & getAudioDraft prevent cross-account reads
    assert.deepEqual((await listAudioDrafts(mockIdb, { accountId: 'acct-A' })).map((d) => d.id), [draftA.id]);
    assert.deepEqual((await listAudioDrafts(mockIdb, { accountId: 'acct-B' })).map((d) => d.id), [draftB.id]);
    assert.equal(await getAudioDraft(draftA.id, mockIdb, { accountId: 'acct-B' }), null);

    // uploadAudioDraft rejects cross-account draftId
    await assert.rejects(
        () => uploadAudioDraft(draftA.id, { indexedDBImpl: mockIdb, accountId: 'acct-B' }),
        (err) => err instanceof AiClientError && err.code === 'DRAFT_NOT_FOUND'
    );

    // Scoped recovery only recovers acct-A's stuck uploading draft
    const recoveredB = await recoverStaleAudioDrafts({ accountId: 'acct-B' }, mockIdb);
    assert.equal(recoveredB.length, 0);
    const recoveredA = await recoverStaleAudioDrafts({ accountId: 'acct-A' }, mockIdb);
    assert.equal(recoveredA.length, 1);
    assert.equal(recoveredA[0].status, AUDIO_DRAFT_STATUSES.FAILED);

    // Scoped clearAudioDrafts deletes only acct-A, preserving acct-B
    await clearAudioDrafts(mockIdb, { accountId: 'acct-A' });
    assert.deepEqual(await listRecoverableAudioDrafts(mockIdb, { accountId: 'acct-A' }), []);
    assert.deepEqual((await listRecoverableAudioDrafts(mockIdb, { accountId: 'acct-B' })).map((d) => d.id), [draftB.id]);

    // Voice approval blocks when signed out and preserves draft
    const storage = createMemoryStorage();
    const authStore = createStore({ storage, requireAuth: true });
    authStore.init(null);

    const blockedCommit = await commitApprovedVoiceTasks({
        draftId: draftB.id,
        tasks: [{ selected: true, title: 'Unauthorized task', description: '', dueDate: '' }],
        store: authStore,
        requireSession: true,
        indexedDBImpl: mockIdb
    });
    assert.equal(blockedCommit.ok, false);
    assert.match(blockedCommit.error, /sign in/i);
    assert.ok(await getAudioDraft(draftB.id, mockIdb, { accountId: 'acct-B' }));
});

test('index.html includes accessible #auth-modal dialog, labeled forms, and sign-in/sign-out controls', async () => {
    const html = await fs.readFile(path.join(rootDir, 'index.html'), 'utf8');

    assert.match(
        html,
        /<div id="auth-modal"[^>]*role="dialog"[^>]*aria-modal="true"[^>]*aria-labelledby="auth-modal-title"/
    );
    assert.match(html, /id="header-auth-btn"/);
    assert.match(html, /id="btn-switch-account"/);
    assert.match(html, /id="btn-sign-out"/);
    assert.match(html, /<label for="auth-signin-email">/);
    assert.match(html, /<label for="auth-signin-password">/);
    assert.match(html, /<label for="auth-signup-username">/);
    assert.match(html, /<label for="auth-signup-email">/);
    assert.match(html, /<label for="auth-signup-password">/);
    assert.match(html, /<label for="auth-signup-confirm">/);
});
