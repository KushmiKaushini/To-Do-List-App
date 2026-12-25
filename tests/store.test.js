import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../js/state/store.js';
import { TASKS_STORAGE_KEY, PROFILE_STORAGE_KEY } from '../js/storage/localStore.js';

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

test('store generates unique UUIDs for rapid batch task creation and emits task events', () => {
    const storage = createMemoryStorage();
    const store = createStore({ storage });
    const events = [];
    store.subscribe((_state, type) => events.push(type));

    store.init();
    const a = store.addTask('Task A');
    const b = store.addTask('Task B', 'Desc B', '2026-12-30');
    const c = store.addTask('Task C');

    assert.equal(a.ok, true);
    assert.notEqual(a.task.id, b.task.id);
    assert.notEqual(b.task.id, c.task.id);
    assert.match(a.task.id, /^[0-9a-f-]{36}$/i);
    assert.deepEqual(events, ['init', 'tasks', 'tasks', 'tasks']);
    assert.equal(storage.writes.every((k) => k === TASKS_STORAGE_KEY), true);
});

test('deleteTask and undoDeleteTask restore deleted task at its original index', () => {
    const storage = createMemoryStorage();
    const store = createStore({ storage });
    store.init();

    const t1 = store.addTask('First').task;
    const t2 = store.addTask('Second').task;
    const t3 = store.addTask('Third').task;

    const del = store.deleteTask(t2.id);
    assert.equal(del.removed.id, t2.id);
    assert.equal(del.index, 1);
    assert.deepEqual(store.getState().tasks.map((t) => t.id), [t1.id, t3.id]);

    const undo = store.undoDeleteTask();
    assert.equal(undo.restored.id, t2.id);
    assert.deepEqual(store.getState().tasks.map((t) => t.id), [t1.id, t2.id, t3.id]);

    // Second undo is a safe no-op
    assert.equal(store.undoDeleteTask().restored, null);
});

test('importBackup without profile_v6 preserves existing profile', () => {
    const storage = createMemoryStorage();
    const store = createStore({ storage });
    store.init();

    store.createProfile({ username: 'Kush', email: 'kush@example.com' });
    const res = store.importBackup({
        version: 6,
        tasks_v6: [{ id: 12345, title: 'Restored legacy task', completed: false }]
    });

    assert.equal(res.ok, true);
    assert.equal(res.importedProfile, false);
    assert.equal(store.getState().profile.username, 'Kush');
    assert.equal(store.getState().tasks.length, 1);
    assert.equal(store.getState().tasks[0].id, 12345);
});

test('deleteAccount clears tasks and profile from state and storage', () => {
    const storage = createMemoryStorage();
    const store = createStore({ storage });
    store.init();
    store.createProfile({ username: 'Kush', email: '' });
    store.addTask('Temp task');

    store.deleteAccount();
    assert.equal(store.getState().profile, null);
    assert.deepEqual(store.getState().tasks, []);
    assert.equal(storage.getItem(PROFILE_STORAGE_KEY), null);
    assert.deepEqual(JSON.parse(storage.getItem(TASKS_STORAGE_KEY)), []);
});

test('addTasks commits atomically with a single write/event and rolls back on QuotaExceededError', () => {
    let failWrites = false;
    const baseStorage = createMemoryStorage();
    const storage = {
        ...baseStorage,
        setItem(key, value) {
            if (failWrites) {
                const err = new Error('QuotaExceededError');
                err.name = 'QuotaExceededError';
                throw err;
            }
            baseStorage.setItem(key, value);
        }
    };

    const store = createStore({ storage });
    const events = [];
    store.subscribe((_state, type) => events.push(type));
    store.init();
    events.length = 0;
    baseStorage.writes.length = 0;

    // 1. Validation error rejects entire batch with zero mutations
    const badBatch = store.addTasks([
        { title: 'Valid task', description: '', dueDate: '' },
        { title: '   ', description: '', dueDate: '' }
    ]);
    assert.equal(badBatch.ok, false);
    assert.equal(badBatch.invalidIndex, 1);
    assert.equal(store.getState().tasks.length, 0);
    assert.deepEqual(events, []);

    // 2. Successful batch performs 1 storage write and emits 1 'tasks' event
    const okBatch = store.addTasks([
        { title: 'Task 1', description: 'Desc 1', dueDate: '2026-12-26' },
        { title: 'Task 2', description: 'Desc 2', dueDate: '2026-12-27' }
    ]);
    assert.equal(okBatch.ok, true);
    assert.equal(okBatch.tasks.length, 2);
    assert.equal(store.getState().tasks.length, 2);
    assert.deepEqual(baseStorage.writes, [TASKS_STORAGE_KEY]);
    assert.deepEqual(events, ['tasks']);

    // 3. QuotaExceededError rolls back in-memory tasks cleanly (no partial tasks, no render event)
    events.length = 0;
    failWrites = true;
    const quotaFail = store.addTasks([
        { title: 'Task 3', description: '', dueDate: '' },
        { title: 'Task 4', description: '', dueDate: '' }
    ]);
    assert.equal(quotaFail.ok, false);
    assert.equal(store.getState().tasks.length, 2);
    assert.deepEqual(events, []);
});

test('createProfile and updateProfile validate email format and avatarImage allowlist inside store boundaries', () => {
    const storage = createMemoryStorage();
    const store = createStore({ storage });
    store.init();

    const badEmailCreate = store.createProfile({ username: 'Sam', email: 'not-an-email' });
    assert.equal(badEmailCreate.ok, false);
    assert.equal(store.getState().profile, null);
    assert.equal(storage.getItem(PROFILE_STORAGE_KEY), null);

    const badAvatarCreate = store.createProfile({
        username: 'Sam',
        email: 'sam@example.com',
        avatarImage: 'data:image/svg+xml;base64,PHN2Zz4='
    });
    assert.equal(badAvatarCreate.ok, false);
    assert.equal(store.getState().profile, null);

    const okCreate = store.createProfile({ username: 'Sam', email: 'sam@example.com' });
    assert.equal(okCreate.ok, true);
    assert.equal(store.getState().profile.username, 'Sam');

    const badHttpAvatar = store.updateProfile({
        username: 'Sam',
        email: 'sam@example.com',
        avatarImage: 'http://insecure.example/avatar.png'
    });
    assert.equal(badHttpAvatar.ok, false);
    assert.equal(store.getState().profile.avatarImage, null);

    const badEmailUpdate = store.updateProfile({ username: 'Sam', email: 'broken@' });
    assert.equal(badEmailUpdate.ok, false);
    assert.equal(store.getState().profile.email, 'sam@example.com');

    const okUpdate = store.updateProfile({
        username: 'Sam Updated',
        email: 'sam2@example.com',
        avatarImage: 'https://example.com/avatar.png'
    });
    assert.equal(okUpdate.ok, true);
    assert.equal(store.getState().profile.avatarImage, 'https://example.com/avatar.png');
});
