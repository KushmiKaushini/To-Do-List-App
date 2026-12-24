export const TASKS_STORAGE_KEY = 'tasks_v6';
export const PROFILE_STORAGE_KEY = 'profile_v6';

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

export function saveTasks(tasks, storage = globalThis.localStorage) {
    try {
        storage.setItem(TASKS_STORAGE_KEY, JSON.stringify(tasks));
        return { ok: true };
    } catch (error) {
        console.error('Save tasks failed:', error);
        return { ok: false, error };
    }
}

export function saveProfile(profile, storage = globalThis.localStorage) {
    try {
        if (profile) {
            const profileToStore = {
                username: profile.username,
                email: profile.email || '',
                avatarImage: profile.avatarImage || null
            };
            storage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profileToStore));
        } else {
            storage.removeItem(PROFILE_STORAGE_KEY);
        }
        return { ok: true };
    } catch (error) {
        console.error('Save profile failed:', error);
        return { ok: false, error };
    }
}

export function loadData(storage = globalThis.localStorage) {
    let tasks = [];
    let profile = null;

    try {
        const storedTasks = storage.getItem(TASKS_STORAGE_KEY);
        if (storedTasks) {
            const parsedTasks = JSON.parse(storedTasks);
            if (Array.isArray(parsedTasks)) {
                tasks = parsedTasks.map(sanitizeTask).filter(Boolean);
            } else {
                console.warn('Invalid tasks_v6 payload in localStorage (resetting tasks).');
            }
        }
    } catch (error) {
        console.error('Task load error (resetting tasks):', error);
        tasks = [];
    }

    try {
        const storedProfile = storage.getItem(PROFILE_STORAGE_KEY);
        if (storedProfile) {
            const parsedProfile = JSON.parse(storedProfile);
            const cleanProfile = sanitizeProfile(parsedProfile);
            if (cleanProfile) {
                profile = cleanProfile;
                // Migrate legacy profiles by stripping stored plaintext password
                if (parsedProfile && Object.prototype.hasOwnProperty.call(parsedProfile, 'password')) {
                    saveProfile(profile, storage);
                }
            } else {
                console.warn('Invalid profile_v6 payload in localStorage (resetting profile).');
            }
        }
    } catch (error) {
        console.error('Profile load error (resetting profile):', error);
        profile = null;
    }

    return { tasks, profile };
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
