/**
 * test/group_speaker.test.js — group chats: private records reach only the
 * character who owns them.
 *
 * Every group member has a prompt of their own, but Interiority registered the
 * whole ledger in all of them and Knowledge's dossiers opened by keyword for
 * whoever was speaking. Ripley could read Ash's plans and secrets.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { belongsToSpeaker, getGroupSpeaker } from '../core/group_speaker.js';
import { applyIntentionsInjection, scopeIntentionsToSpeaker } from '../interiority/injection.js';
import { INJECTION_HEADER } from '../interiority/prompts.js';
import { scopeLoreToSpeaker } from '../knowledge/group_lore.js';
import { resolveRegistryKey } from '../knowledge/registry.js';
import { STORE_COMMENT, saveBookNow } from '../knowledge/store.js';
import { assembleNpcBlocks, buildSceneRoster, resolveRosterName } from '../interiority/generation.js';
import { getNpcControl } from '../interiority/lifecycle.js';
import { isIntentionDeleted } from '../interiority/data.js';
import { groupNpcName, unifyGroupNpcNames } from '../interiority/group_names.js';
import { getFakeMeta, resetCoreStubs, setFakeContextExtras } from './stubs/core.js';

const CARDS = [
    { name: 'Ellen Ripley', avatar: 'ripley.png' },
    { name: 'Ash', avatar: 'ash.png' },
    { name: 'Katherine "Danny" Daniels', avatar: 'danny.png' },
    { name: 'Dr. Elizabeth Shaw', avatar: 'shaw.png' },
    { name: 'Narrator (USCSS Harbinger)', avatar: 'narrator.png' },
    { name: 'Amanda Ripley', avatar: 'not-in-this-group.png' },
];
const GROUP = { id: 'g1', members: CARDS.slice(0, 5).map(card => card.avatar) };
const RIPLEY = 0, ASH = 1, DANNY = 2, SHAW = 3, NARRATOR = 4;

const groupCtx = (characterId) => ({
    groupId: 'g1', groups: [GROUP], characters: CARDS, characterId, name1: 'Elias Ward',
});
const speaking = (characterId) => setFakeContextExtras(groupCtx(characterId));

beforeEach(() => {
    resetCoreStubs();
    vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('who is speaking', () => {
    test('a solo chat has no group speaker', () => {
        expect(getGroupSpeaker({ groupId: null, characters: CARDS, characterId: 0 })).toBeNull();
        expect(getGroupSpeaker(null)).toBeNull();
    });

    test('the drafted member is the speaker', () => {
        expect(getGroupSpeaker(groupCtx(ASH))?.name).toBe('Ash');
        expect(getGroupSpeaker(groupCtx('1'))?.name).toBe('Ash');
    });

    test.each([
        ['between replies', groupCtx(undefined)],
        ['card outside the group', groupCtx(5)],
        ['group list missing', { ...groupCtx(ASH), groups: undefined }],
    ])('unknown: %s', (_label, ctx) => {
        expect(getGroupSpeaker(ctx)).toMatchObject({ name: null });
    });
});

describe('whose record it is', () => {
    const owner = (name) => CARDS.slice(0, 5)
        .filter((_card, id) => belongsToSpeaker(name, getGroupSpeaker(groupCtx(id)), [name]))
        .map(card => card.name);

    test.each([
        ['Ellen Ripley', 'Ellen Ripley'], ['ripley', 'Ellen Ripley'],
        ['Warrant Officer Ripley', 'Ellen Ripley'], ['Science Officer Ash', 'Ash'],
        ['Danny', 'Katherine "Danny" Daniels'], ['Katherine Daniels', 'Katherine "Danny" Daniels'],
        ['Elizabeth Shaw', 'Dr. Elizabeth Shaw'], ['Narrator', 'Narrator (USCSS Harbinger)'],
    ])('%s → %s', (record, card) => expect(owner(record)).toEqual([card]));

    test.each(['Dallas', 'Amanda Ripley', 'Officer', 'Harbinger', 'Ashley', '', null])(
        '%s belongs to nobody here', (record) => expect(owner(record)).toEqual([]));

    test('a short form that fits two people belongs to neither', () => {
        const ripley = getGroupSpeaker(groupCtx(RIPLEY));
        expect(belongsToSpeaker('Ripley', ripley, ['Ripley', 'Amanda Ripley'])).toBe(false);
        expect(belongsToSpeaker('Ellen Ripley', ripley, ['Ripley', 'Amanda Ripley'])).toBe(true);
        const elias = { name: 'Elias', others: ['Elias Ward'] };
        expect(belongsToSpeaker('Elias Thorne', elias)).toBe(false);
    });
});

describe('Interiority: hidden plans', () => {
    let slot;
    const ledger = [
        { id: 'a', npc: 'Ash', action: 'divert the crew to the signal', trigger: 'the crew sleeps', status: 'active' },
        { id: 'r', npc: 'Ripley', action: 'copy the medical logs', trigger: 'medbay is empty', status: 'active' },
        { id: 'd', npc: 'Ash', action: 'report to the Company', trigger: 'arrival', status: 'dormant' },
        { id: 'x', npc: 'Dallas', action: 'open the sealed orders', trigger: 'orbit', status: 'active' },
    ];
    beforeEach(() => {
        slot = undefined;
        setFakeContextExtras({ setExtensionPrompt: (_key, value) => { slot = value; } });
        getFakeMeta().mwt_interiority = { ledger };
    });

    test('each member sees only their own, and the next speaker replaces the last one', () => {
        speaking(ASH);
        scopeIntentionsToSpeaker();
        expect(slot).toContain('divert the crew');
        expect(slot).not.toMatch(/medical logs|Ripley|sealed orders|report to the Company/);
        expect(slot).toContain("Ash's own hidden plans");
        expect(slot).not.toMatch(/Off-Screen Events|narrator/i);

        speaking(RIPLEY);
        scopeIntentionsToSpeaker();
        expect(slot).toContain('copy the medical logs');
        expect(slot).not.toMatch(/divert the crew|Ash|sealed orders/);
    });

    test.each([['the narrator', NARRATOR], ['a member without plans', DANNY], ['nobody', undefined]])(
        '%s gets nothing, even right after somebody else', (_label, id) => {
            speaking(ASH);
            scopeIntentionsToSpeaker();
            speaking(id);
            scopeIntentionsToSpeaker();
            expect(slot).toBe('');
        });

    test('a failure clears the previous speaker\'s plans', () => {
        speaking(ASH);
        scopeIntentionsToSpeaker();
        vi.spyOn(console, 'error').mockImplementation(() => {});
        speaking(RIPLEY);
        getFakeMeta().mwt_interiority = { ledger: [{ id: 'bad', get npc() { throw new Error('broken'); } }] };
        scopeIntentionsToSpeaker();
        expect(slot).toBe('');
    });

    test('a solo chat still gets the whole ledger and the narrator header', () => {
        setFakeContextExtras({ groupId: null, characterId: 0, characters: CARDS });
        scopeIntentionsToSpeaker();
        expect(slot).toBeUndefined();
        applyIntentionsInjection();
        expect(slot).toMatch(/divert the crew[\s\S]*copy the medical logs[\s\S]*sealed orders/);
        expect(slot).toContain(INJECTION_HEADER.slice(0, 60));
    });
});

describe('Knowledge: dossiers', () => {
    const entry = (world, comment, content = '') => ({ world, comment, content });
    const lore = () => ({
        globalLore: [
            entry('Knowledge Tracker - Harbinger', STORE_COMMENT),
            entry('Knowledge Tracker - Harbinger', 'Ash', 'Secrets: Special Order 937'),
            entry('Knowledge Tracker - Harbinger', 'Ellen Ripley', 'Agenda: get the logs'),
            entry('Knowledge Tracker - Harbinger', 'Dallas', 'Secrets: sealed orders'),
            entry('uscss_harbinger_world_info', 'Ash', 'Public crew record'),
        ],
        characterLore: [
            entry('Renamed by the user', STORE_COMMENT),
            entry('Renamed by the user', 'Ash', 'Secrets: older copy'),
        ],
        chatLore: [entry('NPC Profiles', 'Ash', 'profile'), entry('State Tracker', '[Tracker] Reactor', 'stable')],
        personaLore: [],
    });
    const left = (payload) => Object.values(payload).flat().map(e => e.content).filter(Boolean);
    const PUBLIC = ['Public crew record', 'stable'];

    test.each([
        ['Ripley', RIPLEY, ['Agenda: get the logs']],
        ['Ash', ASH, ['Secrets: Special Order 937', 'Secrets: older copy', 'profile']],
        ['Shaw, who has no entry', SHAW, []],
        ['the narrator', NARRATOR, []],
        ['nobody', undefined, []],
    ])('%s', (_label, id, own) => {
        speaking(id);
        const payload = lore();
        scopeLoreToSpeaker(payload);
        expect(left(payload).sort()).toEqual([...PUBLIC, ...own].sort());
    });

    test('the speaker\'s own dossier opens without a keyword; the saved entry is untouched', () => {
        speaking(RIPLEY);
        const own = { ...entry('Knowledge Tracker', 'Ellen Ripley'), key: ['Ellen Ripley'], constant: false };
        const profile = { ...entry('NPC Profiles', 'Ellen Ripley'), key: [], constant: false };
        const other = { ...entry('uscss_harbinger_world_info', 'Ripley'), key: ['Ripley'], constant: false };
        const payload = { chatLore: [own, profile, other] };
        scopeLoreToSpeaker(payload);
        expect(payload.chatLore.map(e => e.constant)).toEqual([true, false, false]);
        expect(own.constant).toBe(false);
    });

    test('a solo chat is left alone', () => {
        setFakeContextExtras({ groupId: null, characterId: 0, characters: CARDS });
        const payload = lore();
        expect(scopeLoreToSpeaker(payload)).toBe(0);
        expect(payload).toEqual(lore());
    });
});

describe('one name per member', () => {
    const plan = (id, npc, extra = {}) => ({ id, npc, action: `plan ${id}`, trigger: 'dawn', status: 'active', ...extra });

    test('the registry links a surname to the full name through the card', () => {
        const registry = { 'Ellen Ripley': {}, Ash: {}, Dallas: {} };
        speaking(undefined);
        expect(resolveRegistryKey(registry, 'Ripley')).toBe('Ellen Ripley');
        expect(resolveRegistryKey({ Ripley: {} }, 'Ellen Ripley')).toBe('Ripley');
        expect(resolveRegistryKey(registry, 'Amanda Ripley')).toBeNull();
        expect(resolveRegistryKey(registry, 'Danny')).toBeNull();
        expect(resolveRegistryKey({ ...registry, 'Amanda Ripley': {} }, 'Ripley')).toBeNull();
        setFakeContextExtras({ groupId: null });
        expect(resolveRegistryKey(registry, 'Ripley')).toBeNull();
    });

    test('without a registry record the card name is used', () => {
        speaking(undefined);
        expect(groupNpcName(' Ripley ')).toBe('Ellen Ripley');
        expect(groupNpcName('Dallas')).toBe('Dallas');
        setFakeContextExtras({ groupId: null });
        expect(groupNpcName('Ripley')).toBe('Ripley');
    });

    test('two spellings become one request with all of the plans', async () => {
        speaking(undefined);
        getFakeMeta().mwt_interiority = { ledger: [
            plan('1', 'Ripley', { manual: true }), plan('2', 'Ellen Ripley'), plan('3', 'Ripley'), plan('4', 'Ash'),
        ] };
        unifyGroupNpcNames();
        expect(getFakeMeta().mwt_interiority.ledger.map(e => [e.npc, e.manual === true]))
            .toEqual([['Ellen Ripley', true], ['Ellen Ripley', false], ['Ellen Ripley', false], ['Ash', false]]);
        const roster = await buildSceneRoster();
        expect(roster).toEqual(['Ellen Ripley', 'Ash']);
        const [ripley] = await assembleNpcBlocks(roster);
        expect(ripley.openIntentions.map(e => e.id)).toEqual(['1', '2', '3']);
    });

    test('an answer under the short name counts for the member on the roster', () => {
        speaking(undefined);
        expect(resolveRosterName(['Ellen Ripley', 'Ash'], 'Ripley')).toBe('Ellen Ripley');
        expect(resolveRosterName(['Ash'], 'Ripley')).toBeNull();
        expect(resolveRosterName(['Ellen Ripley'], 'Amanda Ripley')).toBeNull();
        setFakeContextExtras({ groupId: null });
        expect(resolveRosterName(['Ellen Ripley'], 'Ripley')).toBeNull();
    });

    test('deletions and restrictions set under a short name still apply', () => {
        speaking(undefined);
        getFakeMeta().mwt_interiority = {
            ledger: [],
            deletedIntentions: [{ id: 'x', npc: 'ripley', displayNpc: 'Ripley', actions: ['search the quarters'], triggers: [] }],
            npcControls: { ripley: { privacyExcluded: true }, 'ellen ripley': { privacyExcluded: false, activeCap: 3 } },
        };
        unifyGroupNpcNames();
        expect(isIntentionDeleted('Ellen Ripley', 'Search the quarters')).toBe(true);
        expect(getNpcControl('Ellen Ripley')).toMatchObject({ privacyExcluded: true, activeCap: 3 });
        expect(Object.keys(getFakeMeta().mwt_interiority.npcControls)).toEqual(['ellen ripley']);
    });

    test('a solo chat keeps its names', () => {
        setFakeContextExtras({ groupId: null, characters: CARDS, characterId: 0 });
        getFakeMeta().mwt_interiority = { ledger: [plan('1', 'Ripley')] };
        unifyGroupNpcNames();
        expect(getFakeMeta().mwt_interiority.ledger[0].npc).toBe('Ripley');
    });
});

describe('a new book appears in SillyTavern\'s list', () => {
    const host = (names) => {
        const wi = { world_names: names, saveWorldInfo: vi.fn(async () => {}) };
        wi.updateWorldInfoList = vi.fn(async () => {});
        return wi;
    };

    test('the list is refreshed after the save, once per new book', async () => {
        const wi = host(['Known']);
        await saveBookNow(wi, 'Known', {});
        expect(wi.updateWorldInfoList).not.toHaveBeenCalled();
        await saveBookNow(wi, 'New one', {});
        await saveBookNow(wi, 'New one', {});
        expect(wi.updateWorldInfoList).toHaveBeenCalledTimes(1);
        expect(wi.saveWorldInfo.mock.invocationCallOrder[1]).toBeLessThan(wi.updateWorldInfoList.mock.invocationCallOrder[0]);
    });

    test('a failed refresh does not fail the save', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const wi = host([]);
        wi.updateWorldInfoList.mockRejectedValue(new Error('offline'));
        await expect(saveBookNow(wi, 'New two', {})).resolves.toBeUndefined();
    });
});

test('the root file connects both, plans before anything that could fail', () => {
    const root = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
    expect(root).toMatch(/mwtAmbientGenerationInterceptor = \(\.\.\.args\) => \{\s+\/\/[^\n]*\n\s+Interiority\.scopeIntentionsToSpeaker\(\);/);
    expect(root).toContain('eventSource.on(event_types.WORLDINFO_ENTRIES_LOADED, Knowledge.scopeLoreToSpeaker);');
});
