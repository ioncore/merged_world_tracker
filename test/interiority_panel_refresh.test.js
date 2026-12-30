/** @vitest-environment jsdom */

/**
 * test/interiority_panel_refresh.test.js — the open Interiority tab follows
 * the store when the engine changes it (generation, swipe, deleted message),
 * and leaves the tab alone while the user is editing in it.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { resetCoreStubs, setFakeApi, setFakeChat, setFakeContextExtras } from './stubs/core.js';
import { addLedgerEntry, getLedger, getMsgKeyForIndex, getPerMessage, saveSettings, state } from '../interiority/data.js';
import { onMessageDeleted, onMessageSwiped, triggerGenerate } from '../interiority/index.js';
import { refreshPanel, renderContent, setIntStatus } from '../interiority/render.js';

const ACTION = 'open the parcel privately';
const RESULT = { npcs: [{ name: 'Mara', executed: [], dropped: [], new_intentions: [
    { action: ACTION, trigger: 'when alone in her room', horizon: 'immediate' },
] }] };
const CHAT = [
    { name: 'Player', is_user: true, mes: 'Here is a parcel for you.', extra: {} },
    { name: 'Mara', mes: 'Mara accepts the sealed parcel and pockets it.', extra: {} },
];

let tab;
const list = () => tab.querySelector('#mwt-int-ledger-list').textContent;
const status = () => tab.querySelector('#mwt-int-status').textContent;
/** A store change the tab has not heard of. */
const addPlan = (action) => addLedgerEntry({ npc: 'Mara', action, trigger: 'at dusk' }, 'day 1', 0);

beforeEach(() => {
    resetCoreStubs();
    globalThis.CSS ??= { escape: String };
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubGlobal('SillyTavern', { getContext: () => ({ getCurrentChatId: () => 'refresh' }) });
    setFakeContextExtras({ name1: 'Player', name2: 'Mara' });
    setFakeChat(structuredClone(CHAT));
    saveSettings({
        apiUrl: 'https://example.test/v1', modelName: 'test', autoMode: false,
        generateThoughts: false, generateIntentions: true, splitThoughts: false,
    });
    document.body.innerHTML = '<div id="modal"><div class="mwt-tab-content" data-tab="interiority"></div></div>';
    state.modal = document.getElementById('modal');
    state.contentEl = null;
    tab = state.modal.firstElementChild;
    renderContent();
});
afterEach(() => {
    state.modal = null;
    state.contentEl = null;
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('the engine changed the store', () => {
    test('a generated plan appears, and the status and the button settle', async () => {
        setFakeApi(async () => JSON.stringify(RESULT));
        expect(list()).not.toContain(ACTION);

        tab.querySelector('#mwt-int-generate').focus();
        setIntStatus('Generating...', 'info');
        await triggerGenerate();

        expect(getLedger()).toHaveLength(1);
        expect(list()).toContain(ACTION);
        expect(status()).toBe('Ready.');
        expect(tab.querySelector('#mwt-int-generate').disabled).toBe(false);
    });

    test('a failed generation keeps the list', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        addPlan('visit the market');
        renderContent();
        setFakeApi(async () => { throw new Error('offline'); });

        await triggerGenerate();

        expect(list()).toContain('visit the market');
    });

    test('a swipe takes the abandoned plan off the list', async () => {
        setFakeApi(async () => JSON.stringify(RESULT));
        await triggerGenerate();
        expect(getPerMessage(getMsgKeyForIndex(1))).toBeTruthy();

        onMessageSwiped(1);

        expect(getLedger()).toHaveLength(0);
        expect(list()).not.toContain(ACTION);
    });

    test('a deleted message takes its plan off the list', async () => {
        setFakeApi(async () => JSON.stringify(RESULT));
        await triggerGenerate();
        expect(list()).toContain(ACTION);

        setFakeChat(structuredClone(CHAT.slice(0, 1)));
        await onMessageDeleted(1);

        expect(getLedger()).toHaveLength(0);
        expect(list()).not.toContain(ACTION);
    });
});

describe('refreshPanel leaves the user\'s work alone', () => {
    test('an open add form keeps its text', () => {
        tab.querySelector('#mwt-int-add-btn').click();
        const field = tab.querySelector('.mwt-int-edit-form input, .mwt-int-edit-form textarea');
        field.value = 'half typed';
        addPlan('visit the market');

        refreshPanel();

        expect(field.isConnected).toBe(true);
        expect(field.value).toBe('half typed');
        expect(list()).not.toContain('visit the market');
    });

    test('the open settings panel stays', () => {
        tab.querySelector('#mwt-int-settings-panel').style.display = 'block';
        addPlan('visit the market');
        refreshPanel();
        expect(tab.querySelector('#mwt-int-settings-panel').style.display).toBe('block');
        expect(list()).not.toContain('visit the market');
    });

    test.each([
        ['focused', (field) => field.focus()],
        ['filled in', (field) => { field.value = 'Mar'; }],
    ])('a %s name field stays', (_label, use) => {
        const field = tab.querySelector('#mwt-int-controls-add-name');
        use(field);
        addPlan('visit the market');
        refreshPanel();
        expect(field.isConnected).toBe(true);
    });

    test('a redraw keeps open sections, the status text and its colour, and button focus', () => {
        tab.querySelector('#mwt-int-inner-states').open = true;
        tab.querySelector('#mwt-int-active-intentions').open = false;
        setIntStatus('Settings saved.', 'success');
        tab.querySelector('#mwt-int-show-settings').focus();
        addPlan('visit the market');

        refreshPanel();

        expect(list()).toContain('visit the market');
        expect(tab.querySelector('#mwt-int-inner-states').open).toBe(true);
        expect(tab.querySelector('#mwt-int-active-intentions').open).toBe(false);
        expect(status()).toBe('Settings saved.');
        expect(tab.querySelector('#mwt-int-status').className).toContain('success');
        expect(document.activeElement.id).toBe('mwt-int-show-settings');
    });

    test('a closed window or a tab never drawn is not touched', () => {
        tab.innerHTML = '';
        refreshPanel();
        expect(tab.innerHTML).toBe('');
        state.modal = null;
        state.contentEl = null;
        expect(() => refreshPanel()).not.toThrow();
    });
});
