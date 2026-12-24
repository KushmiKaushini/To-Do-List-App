import test from 'node:test';
import assert from 'node:assert/strict';
import {
    TASKS_STORAGE_KEY,
    PROFILE_STORAGE_KEY,
    isValidAvatarValue,
    loadData,
    saveTasks,
    saveProfile,
    validateBackupData,
    buildExportPayload
} from '../js/storage/localStore.js';

function createMemoryStorage(initial = {}) {
    const map = new Map(Object.entries(initial));
    const writes = [];
    return {
        writes,
        getItem(key) {
            return map.has(key) ? map.get(key) : null;
        },
        setItem(key, value) {
            writes.push(key);
            map.set(key, String(value));
        },
        removeItem(key) {
            writes.push(`remove:${key}`);
            map.delete(key);
        }
    };
}

test('isValidAvatarValue allows raster data URIs and https URLs, rejects svg and http', () => {
    assert.equal(isValidAvatarValue(null), true);
    assert.equal(isValidAvatarValue(''), true);
    assert.equal(isValidAvatarValue('data:image/png;base64,iVBORw0KGgo='), true);
    assert.equal(isValidAvatarValue('data:image/jpeg;base64,/9j/4AAQ='), true);
    assert.equal(isValidAvatarValue('data:image/webp;base64,UklGRg=='), true);
    assert.equal(isValidAvatarValue('data:image/gif;base64,R0lGODlh'), true);
    assert.equal(isValidAvatarValue('https://example.com/avatar.png'), true);

    assert.equal(isValidAvatarValue('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='), false);
    assert.equal(isValidAvatarValue('http://example.com/avatar.png'), false);
    assert.equal(isValidAvatarValue('javascript:alert(1)'), false);
});

test('loadData validates tasks_v6 array and migrates legacy profile password out of storage', () => {
    const storage = createMemoryStorage({
        [TASKS_STORAGE_KEY]: JSON.stringify({ broken: true }),
        [PROFILE_STORAGE_KEY]: JSON.stringify({
            username: 'Alex',
            email: 'alex@example.com',
            password: 'plaintext-secret',
            avatarImage: null
        })
    });

    const { tasks, profile } = loadData(storage);
    assert.deepEqual(tasks, []);
    assert.deepEqual(profile, {
        username: 'Alex',
        email: 'alex@example.com',
        avatarImage: null
    });

    const migrated = JSON.parse(storage.getItem(PROFILE_STORAGE_KEY));
    assert.equal('password' in migrated, false);
});

test('saveTasks does not rewrite profile_v6 and saveProfile strips password', () => {
    const storage = createMemoryStorage();
    saveProfile({ username: 'Sam', email: 'sam@example.com', password: 'secret', avatarImage: null }, storage);
    storage.writes.length = 0;

    saveTasks([{ id: 'uuid-1', title: 'Test', description: '', dueDate: '', completed: false }], storage);
    assert.deepEqual(storage.writes, [TASKS_STORAGE_KEY]);

    const storedProfile = JSON.parse(storage.getItem(PROFILE_STORAGE_KEY));
    assert.equal('password' in storedProfile, false);
});

test('validateBackupData supports both UUID and legacy numeric IDs, and preserves missing profile', () => {
    const res = validateBackupData({
        version: 6,
        tasks_v6: [
            { id: 1700000000000, title: 'Legacy numeric task', completed: false },
            { id: '550e8400-e29b-41d4-a716-446655440000', title: 'UUID task', description: 'Details', dueDate: '2026-12-31', completed: true }
        ]
    });

    assert.equal(res.valid, true);
    assert.equal(res.hasProfile, false);
    assert.equal(res.tasks.length, 2);
    assert.equal(res.tasks[0].id, 1700000000000);
    assert.equal(res.tasks[1].id, '550e8400-e29b-41d4-a716-446655440000');
});

test('validateBackupData rejects SVG/http avatars and invalid emails', () => {
    const badSvg = validateBackupData({
        tasks_v6: [],
        profile_v6: { username: 'A', avatarImage: 'data:image/svg+xml;base64,PHN2Zz4=' }
    });
    assert.equal(badSvg.valid, false);

    const badHttp = validateBackupData({
        tasks_v6: [],
        profile_v6: { username: 'A', avatarImage: 'http://insecure.example/a.png' }
    });
    assert.equal(badHttp.valid, false);

    const badEmail = validateBackupData({
        tasks_v6: [],
        profile_v6: { username: 'A', email: 'not-an-email' }
    });
    assert.equal(badEmail.valid, false);
});

test('buildExportPayload never includes password field', () => {
    const payload = buildExportPayload(
        [{ id: '1', title: 'Buy milk', description: '', dueDate: '', completed: false }],
        { username: 'Dana', email: 'dana@example.com', password: 'secret', avatarImage: null }
    );
    assert.equal(payload.version, 6);
    assert.equal('password' in payload.profile_v6, false);
    assert.equal(payload.tasks_v6.length, 1);
});
