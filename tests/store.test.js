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
