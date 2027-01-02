/**
 * test/witness.test.js — group chats: the models that write plans and dossiers
 * do not learn for a character what that character never heard.
 *
 * The chat: Ash is there for messages 0-1, Ripley and Elias talk alone in 2-3,
 * and 4-5 are in front of Ash again.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { resetCoreStubs, setFakeApi, setFakeChat, setFakeContextExtras, getFakeMeta } from './stubs/core.js';
import { runBatchedCall, runStrictCalls, validateAndApply } from '../interiority/generation.js';
import { getLedger, saveSettings as saveInteriority } from '../interiority/data.js';
import { state } from '../knowledge/state.js';
import { saveSettings } from '../knowledge/settings.js';
import { _clearCacheForTests, _setCacheForTests } from '../knowledge/store.js';
import { getEvidenceFile } from '../knowledge/evidence.js';
import { captureEvidence, runContinuousCapture } from '../knowledge/growth.js';
import { runNpcUpdate, runScan } from '../knowledge/lorebook.js';
import { runRelationshipExtract } from '../knowledge/relationships.js';
import { PRESENT_RULE, presentLabeler, witnessFor } from '../knowledge/witness.js';
import { installCleanupFetch } from './stubs/cleanup-fetch.js';

const CARDS = [{ name: 'Ellen Ripley', avatar: 'r.png' }, { name: 'Ash', avatar: 'a.png' }, { name: 'Joan Lambert', avatar: 'l.png' }];
const BOOK = 'Knowledge Tracker';
const WORDS = ['Morning rounds.', 'The scanner is clean.', 'Watch Ash for me.', 'I will read his logs.', 'Ash, report.', 'All systems nominal.'];
/** '1' = heard it. */
const HEARD = { 'Ellen Ripley': '111111', Ash: '110011', 'Joan Lambert': '100000' };

const setWitness = (heard = HEARD) => {
    globalThis.harbingerWitness = { people: () => heard && Object.entries(heard).map(([name, row]) => ({
        name, sawAll(from, to) { for (let i = from; i <= to; i++) if (row[i] !== '1') return false; return true; },
    })) };
};
let sent;
const answer = (reply) => setFakeApi(async (request) => { sent.push(request); return JSON.stringify(typeof reply === 'function' ? reply(request) : reply); });
const windowOf = (request) => /<(?:recent_)?messages>\n?([\s\S]*?)\n?<\/(?:recent_)?messages>/.exec(request.userContent)[1];
const sees = (request) => WORDS.map(word => Number(windowOf(request).includes(word))).join('');

beforeEach(() => {
    sent = [];
    resetCoreStubs();
    _clearCacheForTests();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    setFakeContextExtras({ groupId: 'g', groups: [{ id: 'g', members: CARDS.map(c => c.avatar) }], characters: CARDS, name1: 'Elias Ward' });
    setFakeChat(WORDS.map((mes, i) => ({ mes, name: ['Ellen Ripley', 'Ash', 'Elias Ward', 'Ellen Ripley', 'Elias Ward', 'Ash'][i], is_user: i === 2 || i === 4,
        send_date: `2026-12-30T10:0${i}:00.000Z` })));
    setWitness();
});
afterEach(() => { delete globalThis.harbingerWitness; delete globalThis.toastr; vi.restoreAllMocks(); });

describe('who heard it', () => {
    test('a short name finds the group member; others are not judged', () => {
        expect(witnessFor('Ripley')(3)).toBe(true);
        expect(witnessFor('Science Officer Ash')(3)).toBe(false);
        expect(witnessFor('Dallas')).toBeNull();
    });

    test('labels name who was there, and are only used if somebody missed something', () => {
        const label = presentLabeler(0, 6);
        expect([0, 1, 2].map(label)).toEqual(['[Present: everybody] ', '[Present: Ellen Ripley, Ash, Elias Ward] ', '[Present: Ellen Ripley, Elias Ward] ']);
        expect(presentLabeler(0, 1)).toBeNull();
        setWitness(null);
        expect(presentLabeler(0, 6)).toBeNull();
        expect(witnessFor('Ash')).toBeNull();
        delete globalThis.harbingerWitness;
        expect(presentLabeler(0, 6)).toBeNull();
    });
});

describe('plans (Interiority)', () => {
    beforeEach(() => saveInteriority({ apiUrl: 'https://example.test', modelName: 'm', mode: 'strict', messageWindow: 6, generateThoughts: false, generateIntentions: true }));
    const plan = (evidence) => ({ npcs: [{ name: 'Ash', new_intentions: [{ action: 'wipe the logs', trigger: 'Ripley leaves', horizon: 'immediate', evidence }] }] });

    test('strict: each request holds only what this person heard', async () => {
        answer({ npcs: [] });
        await runStrictCalls(['Ripley', 'Ash', 'Dallas']);
        expect(sent.map(sees)).toEqual(['111111', '110011', '111111']);
        expect(sent[1].userContent).not.toContain('Present:');
    });

    test('strict: who heard nothing of the window costs no request and counts as not evaluated', async () => {
        saveInteriority({ messageWindow: 2 });
        setWitness({ ...HEARD, Ash: '111100' });
        answer(req => ({ npcs: [{ name: /npc name="([^"]+)"/.exec(req.userContent)[1] }] }));
        const result = await runStrictCalls(['Ellen Ripley', 'Ash']);
        expect(sent).toHaveLength(1);
        expect(result.intentionsEvaluatedRoster).toEqual(['Ellen Ripley']);
        globalThis.toastr = { info: vi.fn() };
        expect(await runStrictCalls(['Ash'])).toEqual({ npcs: [], intentionsEvaluatedRoster: [] });
        expect(globalThis.toastr.info).toHaveBeenCalledOnce();
    });

    test('batched: everything stays, with labels and the rule', async () => {
        answer({ npcs: [] });
        await runBatchedCall(['Ellen Ripley', 'Ash']);
        expect(sees(sent[0])).toBe('111111');
        expect(windowOf(sent[0])).toContain('[Present: Ellen Ripley, Elias Ward] Elias Ward: Watch Ash for me.');
        expect(sent[0].systemPrompt).toContain(PRESENT_RULE);
        await runBatchedCall(['Ash']);
        expect(sees(sent[1])).toBe('110011');
        expect(sent[1].systemPrompt).not.toContain(PRESENT_RULE);
    });

    test('a plan that quotes a message they did not hear is refused, also from a shared request', async () => {
        getFakeMeta().mwt_interiority = { ledger: [] };
        await validateAndApply(plan('I will read his logs.'), ['Ash'], 5);
        expect(getLedger()).toHaveLength(0);
        await validateAndApply(plan('All systems nominal.'), ['Ash'], 5);
        expect(getLedger().map(e => e.action)).toEqual(['wipe the logs']);
    });
});

describe('dossiers (Knowledge)', () => {
    beforeEach(() => {
        saveSettings({ scope: 'global', apiUrl: 'https://example.test', modelName: 'm', trackMainCharAsNpc: true });
        setFakeContextExtras({ extensionSettings: { merged_world_tracker: { recentHistoryExclude: 0 } } });
        _setCacheForTests(BOOK, { registry: { Ash: { uid: 7, type: 'major', aliases: [] }, 'Joan Lambert': { uid: 8, type: 'major', aliases: [] } } });
        const entry = (uid, comment) => ({ uid, comment, key: [comment], content: `[NPC] ${comment} | Human | crew\nTone: calm` });
        const books = new Map([[BOOK, { entries: { 7: entry(7, 'Ash'), 8: entry(8, 'Joan Lambert') } }]]);
        state.wiScript = {
            books,
            async loadWorldInfo(name) { return structuredClone(books.get(name) || null); },
            async saveWorldInfo(name, wi, immediately) { if (immediately) books.set(name, structuredClone(wi)); },
        };
        installCleanupFetch(state.wiScript);
        // The stub keeps the last two messages back.
        setFakeChat([...WORDS.map((mes, i) => ({ mes, name: 'X', is_user: false, send_date: `2026-12-30T10:0${i}:00.000Z` })), { mes: 'In flight.' }, { mes: 'In flight too.' }]);
    });

    test('an update of one dossier holds only what this person heard', async () => {
        answer({ fields: {}, new_knowledge: [] });
        await runNpcUpdate('Ash', 7);
        expect(sees(sent[0])).toBe('110011');
        setWitness({ ...HEARD, Ash: '000000' });
        await expect(runNpcUpdate('Ash', 7)).rejects.toThrow('Ash did not hear any of the recent messages.');
        expect(sent).toHaveLength(1);
    });

    test('a scan labels each message and keeps only facts from messages that the person heard', async () => {
        const learned = (name, ...messages) => ({ name, fields: { tone: 'tense' }, new_knowledge: messages.map(message => ({ message, fact: `from ${message}`, source: 'witness' })) });
        const scan = async (...entries) => {
            answer({ new_minor: [], new_major: [], update_minor: [], update_major: entries });
            return (await runScan()).update_major.map(e => [e.name, e.fields.tone, e.new_knowledge.map(f => f.fact)]);
        };
        setWitness({ ...HEARD, 'Joan Lambert': '000000' });
        expect(await scan(
            learned('Ash', 1, 2, '#4', '[1, 3]', '1 and 4', 99, undefined),
            learned('Joan Lambert', 4),
            learned('Ellen Ripley', 2, undefined),
            learned('The Stranger', 2, undefined),
        )).toEqual([
            ['Ash', 'tense', ['from 1', 'from #4', 'from 1 and 4']],
            ['Joan Lambert', 'tense', []],
            ['Ellen Ripley', 'tense', ['from 2', 'from undefined']],
            ['The Stranger', 'tense', ['from 2', 'from undefined']],
        ]);
        expect(sent[0].systemPrompt).toContain(PRESENT_RULE);
        expect(sent[0].systemPrompt.match(/"message": "number of the message/g)).toHaveLength(2);
        expect(windowOf(sent[0])).toContain('[#3 Present: Ellen Ripley, Elias Ward] X: I will read his logs.');
    });

    test('the number of the message does not reach the dossier', async () => {
        answer({ new_minor: [], new_major: [], update_minor: [], update_major: [{ name: 'Ash', fields: {}, new_knowledge: [{ message: 0, fact: 'a', source: 'witness' }] }] });
        expect((await runScan()).update_major[0].new_knowledge).toEqual([{ fact: 'a', source: 'witness' }]);
    });

    test('a scan of a chat in which everybody heard everything is the same as before', async () => {
        answer({ new_minor: [], new_major: [], update_minor: [], update_major: [] });
        setWitness({ 'Ellen Ripley': '111111', Ash: '111111' });
        await runScan();
        const withList = sent[0];
        delete globalThis.harbingerWitness;
        await runScan();
        expect([withList.systemPrompt, withList.userContent]).toEqual([sent[1].systemPrompt, sent[1].userContent]);
    });

    test('relationships are read from labelled messages', async () => {
        answer({ edges: [], stances: [] });
        await runRelationshipExtract();
        expect(sent[0].systemPrompt).toContain(PRESENT_RULE);
        expect(windowOf(sent[0])).toContain('[Present: Ellen Ripley, Elias Ward] X: Watch Ash for me.');
    });

    test('growth evidence comes from heard messages, and the cursor still moves past the others', async () => {
        answer({ observations: [] });
        await captureEvidence('Ash', 7);
        expect(sees(sent[0])).toBe('110011');
        setWitness({ ...HEARD, Ash: '110000' });
        await runContinuousCapture('Ash');
        expect(sees(sent[1])).toBe('110000');
        expect(getEvidenceFile('Ash', false).meta.lastCaptureTs).toBe(Date.parse('2026-12-30T10:05:00.000Z'));
    });
});
