import { EMAIL_REGEX } from './localStore.js';

export const AUTH_ACCOUNTS_KEY = 'auth_accounts_v7';
export const AUTH_SESSION_KEY = 'auth_session_v7';
export const PBKDF2_ITERATIONS = 210_000;
export const PBKDF2_HASH_ALGO = 'SHA-256';
export const PBKDF2_KEY_BITS = 256;
export const SALT_BYTE_LENGTH = 16;
export const MIN_PASSWORD_LENGTH = 8;

const textEncoder = new TextEncoder();

export function isWebCryptoSupported(cryptoImpl = globalThis.crypto) {
    return Boolean(
        cryptoImpl &&
        typeof cryptoImpl.getRandomValues === 'function' &&
        cryptoImpl.subtle &&
        typeof cryptoImpl.subtle.importKey === 'function' &&
        typeof cryptoImpl.subtle.deriveBits === 'function'
    );
}

function bytesToBase64(bytes) {
    if (typeof Buffer !== 'undefined') {
        return Buffer.from(bytes).toString('base64');
    }
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
}

function base64ToBytes(base64) {
    if (typeof base64 !== 'string' || !base64) return new Uint8Array(0);
    if (typeof Buffer !== 'undefined') {
        return new Uint8Array(Buffer.from(base64, 'base64'));
    }
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

export function constantTimeEqual(a, b) {
    if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) return false;
    if (a.length !== b.length || a.length === 0) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i += 1) {
        diff |= a[i] ^ b[i];
    }
    return diff === 0;
}

function generateAccountId(cryptoImpl = globalThis.crypto) {
    if (cryptoImpl && typeof cryptoImpl.randomUUID === 'function') {
        return cryptoImpl.randomUUID();
    }
    return `acct-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function normalizeEmail(email) {
    return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

export function validatePasswordStrength(password) {
    if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
        return {
            valid: false,
            error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`
        };
    }
    if (!/[a-zA-Z]/.test(password) || !/\d/.test(password)) {
        return {
            valid: false,
            error: 'Password must include at least one letter and one number.'
        };
    }
    return { valid: true };
}

export function validateRegistrationInput({ username, email, password } = {}) {
    const cleanUsername = typeof username === 'string' ? username.trim() : '';
    if (cleanUsername.length < 2 || cleanUsername.length > 50) {
        return { valid: false, error: 'Username must be between 2 and 50 characters.' };
    }

    const cleanEmail = normalizeEmail(email);
    if (!cleanEmail || !EMAIL_REGEX.test(cleanEmail)) {
        return { valid: false, error: 'Please enter a valid email address.' };
    }

    const pwCheck = validatePasswordStrength(password);
    if (!pwCheck.valid) {
        return pwCheck;
    }

    return {
        valid: true,
        username: cleanUsername,
        email: cleanEmail
    };
}

export function generateSalt(cryptoImpl = globalThis.crypto, byteLength = SALT_BYTE_LENGTH) {
    if (!cryptoImpl || typeof cryptoImpl.getRandomValues !== 'function') {
        throw new Error('Secure random generator is unavailable in this environment.');
    }
    const bytes = new Uint8Array(byteLength);
    cryptoImpl.getRandomValues(bytes);
    return bytesToBase64(bytes);
}

export async function derivePasswordHash(
    password,
    saltBase64,
    {
        iterations = PBKDF2_ITERATIONS,
        cryptoImpl = globalThis.crypto
    } = {}
) {
    if (!isWebCryptoSupported(cryptoImpl)) {
        throw new Error('Web Crypto API (PBKDF2) is unavailable in this browser or context.');
    }
    if (typeof password !== 'string' || !password) {
        throw new Error('Password is required for key derivation.');
    }
    const saltBytes = base64ToBytes(saltBase64);
    if (saltBytes.length < 8) {
        throw new Error('Invalid salt for key derivation.');
    }

    const keyMaterial = await cryptoImpl.subtle.importKey(
        'raw',
        textEncoder.encode(password),
        'PBKDF2',
        false,
        ['deriveBits']
    );

    const derivedBits = await cryptoImpl.subtle.deriveBits(
        {
            name: 'PBKDF2',
            salt: saltBytes,
            iterations,
            hash: PBKDF2_HASH_ALGO
        },
        keyMaterial,
        PBKDF2_KEY_BITS
    );

    return bytesToBase64(new Uint8Array(derivedBits));
}

export async function verifyPassword(password, accountRecord, { cryptoImpl = globalThis.crypto } = {}) {
    if (
        !accountRecord ||
        typeof accountRecord.salt !== 'string' ||
        typeof accountRecord.passwordHash !== 'string' ||
        typeof password !== 'string' ||
        !password
    ) {
        return false;
    }

    const iterations =
        typeof accountRecord.iterations === 'number' && accountRecord.iterations > 0
            ? accountRecord.iterations
            : PBKDF2_ITERATIONS;

    try {
        const candidateHash = await derivePasswordHash(password, accountRecord.salt, {
            iterations,
            cryptoImpl
        });
        return constantTimeEqual(
            base64ToBytes(candidateHash),
            base64ToBytes(accountRecord.passwordHash)
        );
    } catch {
        return false;
    }
}

function toPublicAccount(record) {
    if (!record) return null;
    return {
        accountId: record.accountId,
        username: record.username,
        email: record.email,
        createdAt: record.createdAt
    };
}

function sanitizeStoredAccount(item) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    if (typeof item.accountId !== 'string' || !item.accountId.trim()) return null;
    if (typeof item.username !== 'string' || !item.username.trim()) return null;
    const email = normalizeEmail(item.email);
    if (!email || !EMAIL_REGEX.test(email)) return null;
    if (typeof item.salt !== 'string' || !item.salt) return null;
    if (typeof item.passwordHash !== 'string' || !item.passwordHash) return null;

    return {
        accountId: item.accountId.trim(),
        username: item.username.trim(),
        email,
        salt: item.salt,
        passwordHash: item.passwordHash,
        iterations:
            typeof item.iterations === 'number' && item.iterations > 0
                ? item.iterations
                : PBKDF2_ITERATIONS,
        createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now()
    };
}

function readRawAccounts(storage = globalThis.localStorage) {
    try {
        const raw = storage.getItem(AUTH_ACCOUNTS_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.map(sanitizeStoredAccount).filter(Boolean);
    } catch {
        return [];
    }
}

function writeRawAccounts(accounts, storage = globalThis.localStorage) {
    try {
        storage.setItem(AUTH_ACCOUNTS_KEY, JSON.stringify(accounts));
        return { ok: true };
    } catch (error) {
        return { ok: false, error };
    }
}

function writeSession(accountId, storage = globalThis.localStorage) {
    const sessionRecord = {
        accountId,
        signedInAt: Date.now()
    };
    try {
        storage.setItem(AUTH_SESSION_KEY, JSON.stringify(sessionRecord));
        return { ok: true, sessionRecord };
    } catch (error) {
        return { ok: false, error };
    }
}

export function listAccounts(storage = globalThis.localStorage) {
    return readRawAccounts(storage).map(toPublicAccount);
}

export function getActiveSession(storage = globalThis.localStorage) {
    try {
        const raw = storage.getItem(AUTH_SESSION_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed.accountId !== 'string' || !parsed.accountId.trim()) {
            storage.removeItem(AUTH_SESSION_KEY);
            return null;
        }
        const accounts = readRawAccounts(storage);
        const match = accounts.find((a) => a.accountId === parsed.accountId);
        if (!match) {
            storage.removeItem(AUTH_SESSION_KEY);
            return null;
        }
        return {
            accountId: match.accountId,
            username: match.username,
            email: match.email,
            signedInAt: typeof parsed.signedInAt === 'number' ? parsed.signedInAt : Date.now()
        };
    } catch {
        return null;
    }
}

export async function signUp(
    { username, email, password } = {},
    {
        storage = globalThis.localStorage,
        cryptoImpl = globalThis.crypto,
        iterations = PBKDF2_ITERATIONS
    } = {}
) {
    if (!isWebCryptoSupported(cryptoImpl)) {
        return {
            ok: false,
            error: 'Secure cryptography (Web Crypto API) requires HTTPS or localhost.'
        };
    }

    const validation = validateRegistrationInput({ username, email, password });
    if (!validation.valid) {
        return { ok: false, error: validation.error };
    }

    const accounts = readRawAccounts(storage);
    if (accounts.some((a) => a.email === validation.email)) {
        return { ok: false, error: 'An account with this email already exists.' };
    }

    const salt = generateSalt(cryptoImpl);
    const passwordHash = await derivePasswordHash(password, salt, { iterations, cryptoImpl });

    const record = {
        accountId: generateAccountId(cryptoImpl),
        username: validation.username,
        email: validation.email,
        salt,
        passwordHash,
        iterations,
        createdAt: Date.now()
    };

    const nextAccounts = [...accounts, record];
    const savedAccounts = writeRawAccounts(nextAccounts, storage);
    if (!savedAccounts.ok) {
        return { ok: false, error: 'Failed to save account. Local storage may be full.' };
    }

    const savedSession = writeSession(record.accountId, storage);
    if (!savedSession.ok) {
        return { ok: false, error: 'Account created, but failed to start session.' };
    }

    const publicAccount = toPublicAccount(record);
    return {
        ok: true,
        account: publicAccount,
        session: {
            ...publicAccount,
            signedInAt: savedSession.sessionRecord.signedInAt
        }
    };
}

export async function signIn(
    { email, password } = {},
    {
        storage = globalThis.localStorage,
        cryptoImpl = globalThis.crypto
    } = {}
) {
    if (!isWebCryptoSupported(cryptoImpl)) {
        return {
            ok: false,
            error: 'Secure cryptography (Web Crypto API) requires HTTPS or localhost.'
        };
    }

    const cleanEmail = normalizeEmail(email);
    if (!cleanEmail || !EMAIL_REGEX.test(cleanEmail) || typeof password !== 'string' || !password) {
        return { ok: false, error: 'Please enter a valid email and password.' };
    }

    const accounts = readRawAccounts(storage);
    const account = accounts.find((a) => a.email === cleanEmail);
    if (!account) {
        return { ok: false, error: 'Invalid email or password.' };
    }

    const valid = await verifyPassword(password, account, { cryptoImpl });
    if (!valid) {
        return { ok: false, error: 'Invalid email or password.' };
    }

    const savedSession = writeSession(account.accountId, storage);
    if (!savedSession.ok) {
        return { ok: false, error: 'Failed to save session.' };
    }

    const publicAccount = toPublicAccount(account);
    return {
        ok: true,
        account: publicAccount,
        session: {
            ...publicAccount,
            signedInAt: savedSession.sessionRecord.signedInAt
        }
    };
}

export function signOut({ storage = globalThis.localStorage } = {}) {
    try {
        storage.removeItem(AUTH_SESSION_KEY);
        return { ok: true };
    } catch (error) {
        return { ok: false, error };
    }
}

export function updateAuthAccountMeta(
    accountId,
    { username, email } = {},
    { storage = globalThis.localStorage } = {}
) {
    if (!accountId) return { ok: false, error: 'Account ID is required.' };
    const accounts = readRawAccounts(storage);
    const index = accounts.findIndex((a) => a.accountId === accountId);
    if (index === -1) return { ok: false, error: 'Account not found.' };

    const cleanUsername =
        typeof username === 'string' && username.trim()
            ? username.trim()
            : accounts[index].username;
    const cleanEmail =
        typeof email === 'string' && email.trim()
            ? normalizeEmail(email)
            : accounts[index].email;

    if (!EMAIL_REGEX.test(cleanEmail)) {
        return { ok: false, error: 'Invalid email address format.' };
    }

    if (accounts.some((a, idx) => idx !== index && a.email === cleanEmail)) {
        return { ok: false, error: 'Another account already uses this email address.' };
    }

    const updated = {
        ...accounts[index],
        username: cleanUsername,
        email: cleanEmail
    };
    const nextAccounts = accounts.slice();
    nextAccounts[index] = updated;

    const saved = writeRawAccounts(nextAccounts, storage);
    if (!saved.ok) {
        return { ok: false, error: 'Failed to update account metadata.' };
    }
    return { ok: true, account: toPublicAccount(updated) };
}

export function deleteAuthAccount(accountId, { storage = globalThis.localStorage } = {}) {
    if (!accountId) return { ok: false };
    const accounts = readRawAccounts(storage);
    const remaining = accounts.filter((a) => a.accountId !== accountId);
    const saved = writeRawAccounts(remaining, storage);

    try {
        const rawSession = storage.getItem(AUTH_SESSION_KEY);
        if (rawSession) {
            const parsed = JSON.parse(rawSession);
            if (parsed && parsed.accountId === accountId) {
                storage.removeItem(AUTH_SESSION_KEY);
            }
        }
    } catch {
        storage.removeItem(AUTH_SESSION_KEY);
    }

    return { ok: saved.ok };
}
