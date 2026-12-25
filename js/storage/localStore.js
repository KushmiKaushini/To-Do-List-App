export const TASKS_STORAGE_KEY = 'tasks_v6';
export const PROFILE_STORAGE_KEY = 'profile_v6';
export const TASKS_V7_PREFIX = 'tasks_v7_';
export const PROFILE_V7_PREFIX = 'profile_v7_';
export const V6_MIGRATION_MARKER_KEY = 'v6_migrated_to_v7';

export function getTasksStorageKey(accountId = null) {
    return typeof accountId === 'string' && accountId.trim()
        ? `${TASKS_V7_PREFIX}${accountId.trim()}`
        : TASKS_STORAGE_KEY;
}

export function getProfileStorageKey(accountId = null) {
    return typeof accountId === 'string' && accountId.trim()
        ? `${PROFILE_V7_PREFIX}${accountId.trim()}`
        : PROFILE_STORAGE_KEY;
}

export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const ALLOWED_AVATAR_MIME_TYPES = new Set([
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/gif'
]);

export const MAX_AVATAR_FILE_BYTES = 5 * 1024 * 1024;
export const AVATAR_OUTPUT_SIZE = 256;

export function isValidAvatarValue(val) {
    if (val === null || val === undefined || val === '') return true;
    if (typeof val !== 'string') return false;
    const trimmed = val.trim();
    if (/^data:image\/(png|jpeg|webp|gif);base64,[a-zA-Z0-9+/=]+$/i.test(trimmed)) {
        return true;
    }
    try {
        const parsed = new URL(trimmed);
        return parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

export function sanitizeTask(item) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const hasValidId =
        (typeof item.id === 'number' && Number.isFinite(item.id)) ||
        (typeof item.id === 'string' && item.id.trim().length > 0);
    if (!hasValidId) return null;
    if (typeof item.title !== 'string' || !item.title.trim()) return null;
    if (typeof item.completed !== 'boolean') return null;
    if (item.description !== undefined && typeof item.description !== 'string') return null;
    if (item.dueDate !== undefined && typeof item.dueDate !== 'string') return null;

    return {
        id: typeof item.id === 'string' ? item.id.trim() : item.id,
        title: item.title.trim(),
        description: typeof item.description === 'string' ? item.description : '',
        dueDate: typeof item.dueDate === 'string' ? item.dueDate : '',
        completed: item.completed
    };
}

export function sanitizeProfile(p) {
    if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
    if (typeof p.username !== 'string' || !p.username.trim()) return null;
    if (p.email !== undefined && typeof p.email !== 'string') return null;
    const cleanEmail = typeof p.email === 'string' ? p.email.trim() : '';
    if (cleanEmail && !EMAIL_REGEX.test(cleanEmail)) return null;
    if (!isValidAvatarValue(p.avatarImage)) return null;

    return {
        username: p.username.trim(),
        email: cleanEmail,
        avatarImage: typeof p.avatarImage === 'string' && p.avatarImage.trim() ? p.avatarImage.trim() : null
    };
}

export function saveTasks(tasks, storage = globalThis.localStorage, accountId = null) {
    try {
        storage.setItem(getTasksStorageKey(accountId), JSON.stringify(tasks));
        return { ok: true };
    } catch (error) {
        console.error('Save tasks failed:', error);
        return { ok: false, error };
    }
}

export function saveProfile(profile, storage = globalThis.localStorage, accountId = null) {
    const key = getProfileStorageKey(accountId);
    try {
        if (profile) {
            const profileToStore = {
                username: profile.username,
                email: profile.email || '',
                avatarImage: profile.avatarImage || null
            };
            storage.setItem(key, JSON.stringify(profileToStore));
        } else {
            storage.removeItem(key);
        }
        return { ok: true };
    } catch (error) {
        console.error('Save profile failed:', error);
        return { ok: false, error };
    }
}

export function loadData(storage = globalThis.localStorage, accountId = null) {
    let tasks = [];
    let profile = null;
    const tasksKey = getTasksStorageKey(accountId);
    const profileKey = getProfileStorageKey(accountId);

    try {
        const storedTasks = storage.getItem(tasksKey);
        if (storedTasks) {
            const parsedTasks = JSON.parse(storedTasks);
            if (Array.isArray(parsedTasks)) {
                tasks = parsedTasks.map(sanitizeTask).filter(Boolean);
            } else {
                console.warn(`Invalid ${tasksKey} payload in localStorage (resetting tasks).`);
            }
        }
    } catch (error) {
        console.error('Task load error (resetting tasks):', error);
        tasks = [];
    }

    try {
        const storedProfile = storage.getItem(profileKey);
        if (storedProfile) {
            const parsedProfile = JSON.parse(storedProfile);
            const cleanProfile = sanitizeProfile(parsedProfile);
            if (cleanProfile) {
                profile = cleanProfile;
                // Migrate legacy profiles by stripping stored plaintext password
                if (parsedProfile && Object.prototype.hasOwnProperty.call(parsedProfile, 'password')) {
                    saveProfile(profile, storage, accountId);
                }
            } else {
                console.warn(`Invalid ${profileKey} payload in localStorage (resetting profile).`);
            }
        }
    } catch (error) {
        console.error('Profile load error (resetting profile):', error);
        profile = null;
    }

    return { tasks, profile };
}

export function hasLegacyV6Data(storage = globalThis.localStorage) {
    try {
        return Boolean(
            storage.getItem(TASKS_STORAGE_KEY) || storage.getItem(PROFILE_STORAGE_KEY)
        );
    } catch {
        return false;
    }
}

export function getV6MigrationState(storage = globalThis.localStorage) {
    try {
        const raw = storage.getItem(V6_MIGRATION_MARKER_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        return null;
    }
}

/**
 * One-time, non-destructive migration copying existing tasks_v6 / profile_v6 data
 * into the first authenticated/created v7 account namespace.
 * Never deletes tasks_v6 or profile_v6 automatically.
 */
export function migrateV6ToV7ForAccount(accountId, storage = globalThis.localStorage) {
    const cleanId = typeof accountId === 'string' ? accountId.trim() : '';
    if (!cleanId) {
        return { migrated: false, reason: 'missing_account_id' };
    }

    const existingMarker = getV6MigrationState(storage);
    if (existingMarker) {
        return {
            migrated: false,
            alreadyMigrated: true,
            migratedToAccountId: existingMarker.migratedToAccountId || null,
            reason: 'already_migrated'
        };
    }

    if (!hasLegacyV6Data(storage)) {
        return { migrated: false, reason: 'no_legacy_data' };
    }

    const legacy = loadData(storage, null);
    const currentV7 = loadData(storage, cleanId);

    const existingIds = new Set(currentV7.tasks.map((t) => t.id));
    const mergedTasks = [...currentV7.tasks];
    for (const legacyTask of legacy.tasks) {
        if (!existingIds.has(legacyTask.id)) {
            mergedTasks.push(legacyTask);
            existingIds.add(legacyTask.id);
        }
    }

    const tasksSaved = saveTasks(mergedTasks, storage, cleanId);
    if (!tasksSaved.ok) {
        return { migrated: false, reason: 'save_failed', error: tasksSaved.error };
    }

    let profileCopied = false;
    if (legacy.profile) {
        const nextProfile = currentV7.profile
            ? {
                username: currentV7.profile.username,
                email: currentV7.profile.email || legacy.profile.email || '',
                avatarImage: currentV7.profile.avatarImage || legacy.profile.avatarImage || null
            }
            : legacy.profile;
        const profileSaved = saveProfile(nextProfile, storage, cleanId);
        if (!profileSaved.ok) {
            return { migrated: false, reason: 'save_failed', error: profileSaved.error };
        }
        profileCopied = true;
    }

    const marker = {
        migratedToAccountId: cleanId,
        migratedAt: Date.now(),
        taskCount: legacy.tasks.length,
        hadProfile: profileCopied
    };

    try {
        storage.setItem(V6_MIGRATION_MARKER_KEY, JSON.stringify(marker));
    } catch (error) {
        return { migrated: false, reason: 'marker_save_failed', error };
    }

    return {
        migrated: true,
        migratedToAccountId: cleanId,
        taskCount: legacy.tasks.length,
        hadProfile: profileCopied
    };
}

export function removeAccountStorage(accountId, storage = globalThis.localStorage) {
    const cleanId = typeof accountId === 'string' ? accountId.trim() : '';
    if (!cleanId) return { ok: false };
    try {
        storage.removeItem(getTasksStorageKey(cleanId));
        storage.removeItem(getProfileStorageKey(cleanId));
        return { ok: true };
    } catch (error) {
        return { ok: false, error };
    }
}

export function validateBackupData(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return { valid: false, error: 'Backup file must contain a JSON object.' };
    }

    if (!Object.prototype.hasOwnProperty.call(data, 'tasks_v6') || !Array.isArray(data.tasks_v6)) {
        return { valid: false, error: 'Missing or invalid tasks_v6 array.' };
    }

    const sanitizedTasks = [];
    for (const item of data.tasks_v6) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            return { valid: false, error: 'Invalid task entry in tasks_v6.' };
        }
        const hasValidId =
            (typeof item.id === 'number' && Number.isFinite(item.id)) ||
            (typeof item.id === 'string' && item.id.trim().length > 0);
        if (!hasValidId) {
            return { valid: false, error: 'Each task must have a valid string or numeric id.' };
        }
        if (typeof item.title !== 'string' || !item.title.trim()) {
            return { valid: false, error: 'Each task must have a non-empty title.' };
        }
        if (typeof item.completed !== 'boolean') {
            return { valid: false, error: 'Each task must have a boolean completed flag.' };
        }
        if (item.description !== undefined && typeof item.description !== 'string') {
            return { valid: false, error: 'Task description must be a string.' };
        }
        if (item.dueDate !== undefined && typeof item.dueDate !== 'string') {
            return { valid: false, error: 'Task dueDate must be a string.' };
        }

        sanitizedTasks.push({
            id: typeof item.id === 'string' ? item.id.trim() : item.id,
            title: item.title.trim(),
            description: typeof item.description === 'string' ? item.description : '',
            dueDate: typeof item.dueDate === 'string' ? item.dueDate : '',
            completed: item.completed
        });
    }

    let hasProfile = false;
    let sanitizedProfile = null;
    if (Object.prototype.hasOwnProperty.call(data, 'profile_v6') && data.profile_v6 !== null) {
        const p = data.profile_v6;
        if (typeof p !== 'object' || Array.isArray(p)) {
            return { valid: false, error: 'Invalid profile_v6 object.' };
        }
        if (typeof p.username !== 'string' || !p.username.trim()) {
            return { valid: false, error: 'Profile must include a valid username.' };
        }
        if (p.email !== undefined && typeof p.email !== 'string') {
            return { valid: false, error: 'Profile email must be a string.' };
        }
        const cleanEmail = typeof p.email === 'string' ? p.email.trim() : '';
        if (cleanEmail && !EMAIL_REGEX.test(cleanEmail)) {
            return { valid: false, error: 'Profile email format is invalid.' };
        }
        if (!isValidAvatarValue(p.avatarImage)) {
            return { valid: false, error: 'Profile avatarImage must be a PNG/JPEG/WebP/GIF data URI or https:// URL.' };
        }

        hasProfile = true;
        sanitizedProfile = {
            username: p.username.trim(),
            email: cleanEmail,
            avatarImage: typeof p.avatarImage === 'string' && p.avatarImage.trim() ? p.avatarImage.trim() : null
        };
    }

    return { valid: true, tasks: sanitizedTasks, hasProfile, profile: sanitizedProfile };
}

export function buildExportPayload(tasks, profile) {
    const safeProfile = profile
        ? {
            username: profile.username,
            email: profile.email || '',
            avatarImage: profile.avatarImage || null
        }
        : null;

    return {
        version: 6,
        exportedAt: new Date().toISOString(),
        tasks_v6: tasks,
        profile_v6: safeProfile
    };
}
