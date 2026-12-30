/**
 * interiority/group_names.js — one name per group member.
 *
 * The panel, the model and the registry can spell one member differently
 * ("Ripley", "Ellen Ripley"). Interiority keys everything by name, so each
 * spelling got a request, a plan list and controls of its own.
 */

import { getContextSafe } from '../core/index.js';
import { findGroupMember, getGroupSpeaker } from '../core/group_speaker.js';
import { getRegistry, resolveRegistryKey } from '../knowledge/registry.js';
import { getLedger, renameNpcs } from './data.js';

/**
 * The name to file a group member under: the registry's spelling, else the
 * card's. Any other name, and every name in a solo chat, is returned as it is.
 */
export function groupNpcName(name) {
    const raw = String(name ?? '').trim();
    const ctx = getContextSafe();
    if (!raw || !getGroupSpeaker(ctx)) return raw;
    const registry = getRegistry() ?? {};
    const known = resolveRegistryKey(registry, raw);
    if (known) return known;
    const population = [...Object.keys(registry), ...getLedger().map(entry => entry.npc)];
    return findGroupMember(ctx, raw, population)?.name ?? raw;
}

/** File everything stored under another spelling under the member's one name. */
export function unifyGroupNpcNames() {
    if (getGroupSpeaker(getContextSafe())) renameNpcs(groupNpcName);
}
