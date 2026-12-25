import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createToastController } from '../js/ui/toast.js';
import { initTasksView } from '../js/ui/tasksView.js';
import { initVoiceModal } from '../js/ui/voiceModal.js';
import { createStore } from '../js/state/store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function createFakeElement(tag = 'div') {
    const classes = new Set();
    const listeners = new Map();
    return {
        tag,
        textContent: '',
        className: '',
        type: '',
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
        click() {
            for (const fn of listeners.get('click') || []) fn({ target: this });
        },
        appendChild(child) {
            this.children.push(child);
            return child;
        }
    };
}

function createListenerTracker() {
    const map = new Map();
    return {
        addEventListener(type, fn) {
            if (!map.has(type)) map.set(type, new Set());
            map.get(type).add(fn);
        },
        removeEventListener(type, fn) {
            map.get(type)?.delete(fn);
        },
        count: (type) => map.get(type)?.size || 0
    };
}

test('toast controller invokes pending onDismiss when replaced or hidden, and skips it when action button is clicked', async () => {
    const toastEl = createFakeElement('div');
    const doc = { createElement: (tag) => createFakeElement(tag) };
    const toast = createToastController(toastEl, { doc });

    let firstDismissed = 0;
    let secondDismissed = 0;
    let actionClicked = 0;

    // 1. Replacing an active toast immediately calls the previous toast's onDismiss
    toast.show('Task deleted', 'info', {
        duration: 5000,
        actionLabel: 'Undo',
        onAction: () => { actionClicked += 1; },
        onDismiss: () => { firstDismissed += 1; }
    });
    assert.equal(firstDismissed, 0);

    toast.show('Task completed', 'success', {
        duration: 5000,
        onDismiss: () => { secondDismissed += 1; }
    });
    assert.equal(firstDismissed, 1);
    assert.equal(secondDismissed, 0);

    // 2. Explicit hide() fires pending onDismiss exactly once
    toast.hide();
    assert.equal(secondDismissed, 1);
    toast.hide();
    assert.equal(secondDismissed, 1);

    // 3. Clicking Undo action cancels pending onDismiss
    let undoDismissed = 0;
    toast.show('Deleted again', 'info', {
        duration: 5000,
        actionLabel: 'Undo',
        onAction: () => { actionClicked += 1; },
        onDismiss: () => { undoDismissed += 1; }
    });
    const actionBtn = toastEl.children.find((el) => el.className === 'toast-action-btn');
    assert.ok(actionBtn);
    actionBtn.click();
    assert.equal(actionClicked, 1);
    assert.equal(undoDismissed, 0);

    // 4. Natural timer expiry invokes onDismiss
    let timedDismissed = 0;
    toast.show('Quick note', 'success', {
        duration: 20,
        onDismiss: () => { timedDismissed += 1; }
    });
    await new Promise((resolve) => setTimeout(resolve, 45));
    assert.equal(timedDismissed, 1);
});

test('tasksView.dispose() and voiceModal.dispose() detach document keydown and window pagehide listeners', () => {
    const storage = { getItem: () => null, setItem() {}, removeItem() {} };
    const store = createStore({ storage });

    // tasksView cleanup
    const taskDocEvents = createListenerTracker();
    const taskWin = createListenerTracker();
    const taskModal = createFakeElement('div');
    taskModal.classList.add('hidden');
    const taskDoc = {
        getElementById: (id) => (id === 'add-task-modal' ? taskModal : null),
        addEventListener: taskDocEvents.addEventListener,
        removeEventListener: taskDocEvents.removeEventListener
    };

    const tasksView = initTasksView({ store, toast: { show() {} }, doc: taskDoc, win: taskWin });
    assert.equal(taskDocEvents.count('keydown'), 1);
    assert.equal(taskWin.count('pagehide'), 1);

    tasksView.dispose();
    assert.equal(taskDocEvents.count('keydown'), 0);
    assert.equal(taskWin.count('pagehide'), 0);

    // voiceModal cleanup
    const voiceDocEvents = createListenerTracker();
    const voiceWin = createListenerTracker();
    const voiceModalEl = createFakeElement('div');
    voiceModalEl.classList.add('hidden');
    const voiceDoc = {
        getElementById: (id) => (id === 'voice-modal' ? voiceModalEl : null),
        addEventListener: voiceDocEvents.addEventListener,
        removeEventListener: voiceDocEvents.removeEventListener
    };

    const voiceModal = initVoiceModal({
        store,
        toast: { show() {} },
        doc: voiceDoc,
        win: voiceWin,
        indexedDBImpl: null
    });
    assert.equal(voiceDocEvents.count('keydown'), 1);
    assert.equal(voiceWin.count('pagehide'), 1);

    voiceModal.dispose();
    assert.equal(voiceDocEvents.count('keydown'), 0);
    assert.equal(voiceWin.count('pagehide'), 0);
});

test('index.html and style.css meet P2 typography, reduced-motion, ARIA, and responsive polish checks', async () => {
    const [html, css] = await Promise.all([
        fs.readFile(path.join(rootDir, 'index.html'), 'utf8'),
        fs.readFile(path.join(rootDir, 'style.css'), 'utf8')
    ]);

    // Inter font weights aligned & unloaded Poppins removed
    assert.match(html, /family=Inter:wght@400;600;700;800/);
    assert.equal(/Poppins/i.test(css), false, 'Unloaded Poppins font should be removed from style.css');

    // Single <h1> greeting, nav aria-label, type="button" on non-submit buttons, decorative SVGs hidden
    const h1Matches = html.match(/<h1\b/g) || [];
    assert.equal(h1Matches.length, 1);
    assert.match(html, /<h1 class="greeting">/);
    assert.match(html, /<nav class="glass-nav" aria-label="Main navigation">/);
    assert.match(html, /<button type="button" id="btn-delete-account"/);
    assert.match(html, /<button type="button" id="fab-add-btn"/);
    const navButtons = html.match(/<button[^>]*class="nav-item[^"]*"/g) || [];
    assert.equal(navButtons.length, 3);
    for (const btn of navButtons) {
        assert.match(btn, /type="button"/);
    }
    const svgs = html.match(/<svg\b[^>]*>/g) || [];
    assert.ok(svgs.length >= 2);
    for (const svg of svgs) {
        assert.match(svg, /aria-hidden="true"/);
    }

    // Narrow mobile stacking for .action-buttons-grid
    assert.match(css, /@media\s*\(max-width:\s*380px\)[\s\S]*\.action-buttons-grid[\s\S]*grid-template-columns:\s*1fr/);

    // Reduced motion block disables background shapes, pulse dot, spinner, and transitions
    assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
    assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*\.shape/);
    assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*\.voice-rec-dot\.active/);
    assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*\.voice-spinner/);
});

test('.gitignore ignores .env.*, server/.env, and .vscode/ while preserving .env.example templates', async () => {
    const gitignore = await fs.readFile(path.join(rootDir, '.gitignore'), 'utf8');
    const lines = gitignore.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

    assert.ok(lines.includes('.env'));
    assert.ok(lines.includes('.env.*'));
    assert.ok(lines.includes('!.env.example'));
    assert.ok(lines.includes('server/.env'));
    assert.ok(lines.includes('server/.env.*'));
    assert.ok(lines.includes('!server/.env.example'));
    assert.ok(lines.includes('.vscode/'));
});
