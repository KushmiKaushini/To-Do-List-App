import {
    loadData,
    saveTasks,
    saveProfile,
    validateBackupData
} from '../storage/localStore.js';

export function generateTaskId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return `task-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createStore({ storage = globalThis.localStorage } = {}) {
    let tasks = [];
    let profile = null;
    let lastDeletedTask = null;
    const listeners = new Set();

    function getState() {
        return {
            tasks,
            profile,
            lastDeletedTask
        };
    }

    function notify(changeType) {
        const snapshot = getState();
        listeners.forEach((listener) => {
            try {
                listener(snapshot, changeType);
            } catch (err) {
                console.error('Store listener error:', err);
            }
        });
    }

    function subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
    }

    function init() {
        const loaded = loadData(storage);
        tasks = loaded.tasks;
        profile = loaded.profile;
        lastDeletedTask = null;
        notify('init');
        return getState();
    }

    function addTask(title, description = '', dueDate = '') {
        const cleanTitle = typeof title === 'string' ? title.trim() : '';
        if (!cleanTitle) return { ok: false, task: null };

        const task = {
            id: generateTaskId(),
            title: cleanTitle,
            description: typeof description === 'string' ? description : '',
            dueDate: typeof dueDate === 'string' ? dueDate : '',
            completed: false
        };
        tasks.push(task);
        const saveResult = saveTasks(tasks, storage);
        notify('tasks');
        return { ok: saveResult.ok, task };
    }

    function toggleTask(id) {
        const task = tasks.find((x) => x.id === id);
        if (!task) return { ok: false, task: null };

        task.completed = !task.completed;
        const saveResult = saveTasks(tasks, storage);
        notify('tasks');
        return { ok: saveResult.ok, task };
    }

    function deleteTask(id) {
        const index = tasks.findIndex((x) => x.id === id);
        if (index === -1) return { ok: false, removed: null, index: -1 };

        const [removed] = tasks.splice(index, 1);
        lastDeletedTask = { task: removed, index };
        const saveResult = saveTasks(tasks, storage);
        notify('tasks');
        return { ok: saveResult.ok, removed, index };
    }

    function undoDeleteTask() {
        if (!lastDeletedTask) return { ok: false, restored: null };

        const { task, index } = lastDeletedTask;
        lastDeletedTask = null;
        const restoreIndex = Math.min(index, tasks.length);
        tasks.splice(restoreIndex, 0, task);
        const saveResult = saveTasks(tasks, storage);
        notify('tasks');
        return { ok: saveResult.ok, restored: task, index: restoreIndex };
    }

    function clearLastDeleted(expectedId) {
        if (lastDeletedTask && lastDeletedTask.task.id === expectedId) {
            lastDeletedTask = null;
        }
    }

    function createProfile({ username, email = '' }) {
        profile = {
            username: username.trim(),
            email: email.trim(),
            avatarImage: null
        };
        const saveResult = saveProfile(profile, storage);
        notify('profile');
        return { ok: saveResult.ok, profile };
    }

    function updateProfile({ username, email = '', avatarImage }) {
        if (!profile) return { ok: false, profile: null };

        profile = {
            username: username.trim(),
            email: email.trim(),
            avatarImage: avatarImage !== undefined ? avatarImage : profile.avatarImage
        };
        const saveResult = saveProfile(profile, storage);
        notify('profile');
        return { ok: saveResult.ok, profile };
    }

    function importBackup(parsedData) {
        const result = validateBackupData(parsedData);
        if (!result.valid) {
            return { ok: false, error: result.error };
        }

        tasks = result.tasks;
        lastDeletedTask = null;
        const tasksSaved = saveTasks(tasks, storage);

        let profileSaved = { ok: true };
        if (result.hasProfile) {
            profile = result.profile;
            profileSaved = saveProfile(profile, storage);
        }

        notify('all');
        return {
            ok: tasksSaved.ok && profileSaved.ok,
            importedProfile: result.hasProfile,
            error: tasksSaved.ok && profileSaved.ok ? null : 'Failed to save imported data.'
        };
    }

    function deleteAccount() {
        profile = null;
        tasks = [];
        lastDeletedTask = null;
        const tasksSaved = saveTasks(tasks, storage);
        const profileSaved = saveProfile(profile, storage);
        notify('all');
        return { ok: tasksSaved.ok && profileSaved.ok };
    }

    return {
        init,
        getState,
        subscribe,
        addTask,
        toggleTask,
        deleteTask,
        undoDeleteTask,
        clearLastDeleted,
        createProfile,
        updateProfile,
        importBackup,
        deleteAccount
    };
}
