import {
    EMAIL_REGEX,
    isValidAvatarValue,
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

    function addTasks(items) {
        if (!Array.isArray(items) || items.length === 0) {
            return { ok: false, tasks: [], error: 'At least one task is required.' };
        }

        const prepared = [];
        for (let i = 0; i < items.length; i += 1) {
            const item = items[i];
            const cleanTitle = item && typeof item.title === 'string' ? item.title.trim() : '';
            if (!cleanTitle) {
                return {
                    ok: false,
                    tasks: [],
                    invalidIndex: i,
                    error: 'Every task must have a non-empty title.'
                };
            }
            prepared.push({
                id: generateTaskId(),
                title: cleanTitle,
                description: item && typeof item.description === 'string' ? item.description : '',
                dueDate: item && typeof item.dueDate === 'string' ? item.dueDate : '',
                completed: false
            });
        }

        const nextTasks = [...tasks, ...prepared];
        const saveResult = saveTasks(nextTasks, storage);
        if (!saveResult.ok) {
            // Roll back: leave in-memory tasks untouched when persistence fails (e.g. QuotaExceededError)
            return {
                ok: false,
                tasks: [],
                error: saveResult.error || new Error('Failed to save tasks.')
            };
        }

        tasks = nextTasks;
        notify('tasks');
        return { ok: true, tasks: prepared };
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
        const nextTasks = [...tasks, task];
        const saveResult = saveTasks(nextTasks, storage);
        if (!saveResult.ok) {
            return { ok: false, task: null, error: saveResult.error };
        }
        tasks = nextTasks;
        notify('tasks');
        return { ok: true, task };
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

    function validateProfileInput({ username, email = '', avatarImage = null } = {}) {
        const cleanUsername = typeof username === 'string' ? username.trim() : '';
        if (!cleanUsername) {
            return { valid: false, error: 'Username is required.' };
        }
        if (email !== undefined && email !== null && typeof email !== 'string') {
            return { valid: false, error: 'Email must be a string.' };
        }
        const cleanEmail = typeof email === 'string' ? email.trim() : '';
        if (cleanEmail && !EMAIL_REGEX.test(cleanEmail)) {
            return { valid: false, error: 'Invalid email address format.' };
        }
        if (!isValidAvatarValue(avatarImage)) {
            return {
                valid: false,
                error: 'Avatar must be a PNG/JPEG/WebP/GIF data URI or https:// URL.'
            };
        }
        const cleanAvatar =
            typeof avatarImage === 'string' && avatarImage.trim() ? avatarImage.trim() : null;

        return {
            valid: true,
            profile: {
                username: cleanUsername,
                email: cleanEmail,
                avatarImage: cleanAvatar
            }
        };
    }

    function createProfile({ username, email = '', avatarImage = null } = {}) {
        const validated = validateProfileInput({ username, email, avatarImage });
        if (!validated.valid) {
            return { ok: false, profile: null, error: validated.error };
        }

        const saveResult = saveProfile(validated.profile, storage);
        if (!saveResult.ok) {
            return { ok: false, profile: null, error: saveResult.error };
        }

        profile = validated.profile;
        notify('profile');
        return { ok: true, profile };
    }

    function updateProfile({ username, email = '', avatarImage } = {}) {
        if (!profile) return { ok: false, profile: null, error: 'No active profile to update.' };

        const nextAvatar = avatarImage !== undefined ? avatarImage : profile.avatarImage;
        const validated = validateProfileInput({ username, email, avatarImage: nextAvatar });
        if (!validated.valid) {
            return { ok: false, profile: null, error: validated.error };
        }

        const saveResult = saveProfile(validated.profile, storage);
        if (!saveResult.ok) {
            return { ok: false, profile: null, error: saveResult.error };
        }

        profile = validated.profile;
        notify('profile');
        return { ok: true, profile };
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
        addTasks,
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
