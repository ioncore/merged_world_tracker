/**
 * interiority/injection.js — NPC intentions injection back to the narrator.
 *
 * Uses the standard `applyExtensionPromptInjection` pattern with wrapper
 * tag `mwt_npc_intentions`, honoring `structuralBoundaries`, global
 * depth/role settings (default depth 1 / system — same neighborhood as
 * world state).
 *
 * Ledger lines only. Reactions are never injected — the narrator can't
 * leak what it can't see.
 */

import {
    applyExtensionPromptInjection, getContextSafe, getGlobalSettings, injectionAllowed,
} from '../core/index.js';
import { belongsToSpeaker, getGroupSpeaker } from '../core/group_speaker.js';
// Part 6 injection pause guard. Direct import (not the barrel) so the REAL
// pause singleton is read even under the test barrel→stub alias.
import { isStorePausedForCurrentScope } from '../core/schema_status.js';
// Direct import (not the barrel) so the event reaches the real ring, as in
// lifecycle.js.
import { record } from '../core/diagnostics.js';

import { INJECTION_HEADER, buildGroupInjectionHeader, formatLedgerForInjection, selectInjectedIntentions } from './prompts.js';
import { INJECTION_KEY, INJECTION_TAG, getLedger, getInteriorityData, getActiveLedger, getDormantLedger } from './data.js';

/** Last omitted count reported to diagnostics (see applyIntentionsInjection). */
let _lastReportedOmitted = 0;

/**
 * Resolve the depth/role this module's injection will use, WITH provenance —
 * the exact precedence applyIntentionsInjection() hands to
 * applyExtensionPromptInjection():
 *   depth — global `interiorityDepth` (Settings tab; a present, finite value
 *           wins) → built-in 1 (no module-level setting exists)
 *   role  — global `interiorityRole` (truthy wins) → built-in 'system'
 *
 * Phase 9 (diagnostics design §I.4.6, §I.5 Tab 4): the apply path and the 💉
 * Injection tab call the SAME function, so what the tab reports and what the
 * applier registers cannot drift. `source` strings are stable API —
 * 'global' | 'module' | 'builtin' (rendered via PLACEMENT_SOURCE_LABELS,
 * diagnostics_panel/injection.js); do not rename.
 *
 * @returns {{depth: {value: number, source: string}, role: {value: string, source: string}}}
 */
export function resolveInjectionPlacement() {
    const globalSettings = getGlobalSettings();
    const gd = globalSettings.interiorityDepth;
    const globalDepthWins = gd != null && Number.isFinite(Number(gd));
    return {
        depth: {
            value: globalDepthWins ? Number(gd) : 1,
            source: globalDepthWins ? 'global' : 'builtin',
        },
        role: {
            value: globalSettings.interiorityRole || 'system',
            source: globalSettings.interiorityRole ? 'global' : 'builtin',
        },
    };
}

/**
 * Apply (or clear) the NPC intentions injection.
 *
 * Called after each turn's interiority generation, on CHAT_CHANGED, and
 * when the module is toggled on/off. In a group chat also before every
 * request (scopeIntentionsToSpeaker): each member gets only their own plans,
 * and nobody's while no member is speaking.
 *
 * Dormant entries (§20) are filtered out by formatLedgerForInjection — the
 * narrator never spends attention on a trigger that cannot be met yet.
 */
export function applyIntentionsInjection() {
    // Part 6: a store paused by the runtime schema gate is never read — the
    // ledger IS the unprepared store (or its legacy per-message keys are the
    // pending conversion), so a paused Interiority injects nothing and clears
    // whatever a pre-pause state left registered (§7.4).
    const paused = isStorePausedForCurrentScope('interiority');
    if (paused) {
        console.log('[MWT:Interiority] Injection cleared — the store is paused for this chat (schema preparation).');
        const placement = resolveInjectionPlacement();
        const globalSettings = getGlobalSettings();
        applyExtensionPromptInjection({
            key: INJECTION_KEY,
            header: INJECTION_HEADER,
            body: '',
            enabled: false,
            fallbackDepth: placement.depth.value,
            globalRole: placement.role.value,
            wrapperTag: INJECTION_TAG,
            useTags: globalSettings.structuralBoundaries !== false,
        });
        return;
    }
    const data = getInteriorityData();
    const enabled = data.enabled !== false && injectionAllowed('Interiority');
    const globalSettings = getGlobalSettings();

    const speaker = getGroupSpeaker(getContextSafe());
    const everyone = getLedger();
    const ledger = speaker ? selectSpeakerLedger(everyone, speaker) : everyone;
    const activeCount = speaker ? ledger.filter(e => e.status !== 'dormant').length : getActiveLedger().length;
    const dormantCount = speaker ? ledger.length - activeCount : getDormantLedger().length;
    const body = formatLedgerForInjection(ledger);

    // Placement comes fully resolved from resolveInjectionPlacement() (Phase 9)
    // — one resolver, two consumers (this apply + the 💉 Injection tab).
    const placement = resolveInjectionPlacement();

    applyExtensionPromptInjection({
        key: INJECTION_KEY,
        header: speaker ? buildGroupInjectionHeader(speaker.name) : INJECTION_HEADER,
        body,
        enabled: enabled && !!body,
        fallbackDepth: placement.depth.value,
        globalRole: placement.role.value,
        wrapperTag: INJECTION_TAG,
        useTags: globalSettings.structuralBoundaries !== false,
    });

    const dormantNote = dormantCount > 0 ? ` (${dormantCount} dormant, filtered)` : '';
    // M5-6: over the cap, the lowest-priority / oldest intentions are left out
    // of the narrator block. Tell the user through diagnostics (and the panel
    // note in render.js), never through the prompt. Recorded when the count
    // changes, so the Log tab isn't flooded on every turn.
    const omitted = enabled && body ? selectInjectedIntentions(ledger).omitted : 0;
    if (omitted !== _lastReportedOmitted) {
        _lastReportedOmitted = omitted;
        if (omitted > 0) {
            record({
                level: 'warn',
                module: 'interiority',
                event: 'intentions_injection_capped',
                detail: { active: activeCount, injected: activeCount - omitted, omitted },
            });
        }
    }
    const speakerNote = speaker ? ` (group chat: only ${speaker.name ? `${speaker.name}'s own` : 'the speaker\'s own, nobody is speaking'})` : '';
    const cappedNote = omitted > 0 ? ` (${omitted} over the narrator cap, not injected)` : '';
    console.log(`[MWT:Interiority] Injection ${enabled && body ? 'applied' : 'cleared'} — ${activeCount} active of ${ledger.length} ledger entries${dormantNote}${cappedNote}${speakerNote}, depth ${placement.depth.value}.`);
}

/** The plans that belong to one group member; none when the speaker is unknown. */
export function selectSpeakerLedger(ledger, speaker) {
    const names = ledger.map(entry => entry.npc);
    return ledger.filter(entry => belongsToSpeaker(entry.npc, speaker, names));
}

/**
 * Re-point the injection at whoever is about to speak. SillyTavern calls the
 * root interceptor right before it collects extension prompts, when the drafted
 * member is already the active character. Solo chats keep what is registered.
 *
 * On any failure the slot is cleared: what it holds may be the plans of the
 * member who spoke last.
 */
export function scopeIntentionsToSpeaker() {
    if (!getGroupSpeaker(getContextSafe())) return;
    try {
        applyIntentionsInjection();
    } catch (err) {
        console.error('[MWT:Interiority] Could not select the speaker\'s plans — none are injected for this reply.', err);
        applyExtensionPromptInjection({ key: INJECTION_KEY, header: '', body: '', enabled: false, fallbackDepth: 1 });
    }
}
