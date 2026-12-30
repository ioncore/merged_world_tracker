/**
 * knowledge/group_lore.js — keep each NPC's dossier inside that NPC's own
 * prompt in group chats.
 *
 * Dossiers are lorebook entries that SillyTavern opens by keyword, whoever is
 * speaking: "Ash" in the chat opened Ash's entry, secrets and goals included,
 * for every other member of the group. SillyTavern hands over the loaded
 * entries (WORLDINFO_ENTRIES_LOADED) before it looks for keywords, so entries
 * of other NPCs are taken out there. Nothing saved is changed, entries written
 * by older versions are covered, and solo chats are left alone.
 *
 * The speaker's own dossier is opened without a keyword: SillyTavern looks for
 * keywords in the last few messages only, and the others rarely say the full
 * name of whoever speaks next. Entries without keywords (NPC Profiles) are
 * never meant to be injected and stay that way.
 */

import { getContextSafe } from '../core/index.js';
import { belongsToSpeaker, getGroupSpeaker } from '../core/group_speaker.js';
import { LOREBOOK_NAME, PROFILE_LOREBOOK_NAME, TRACKER_SENTINEL } from './state.js';
import { isStoreEntry } from './store.js';
import { resolvesToSameRegistryRecord } from './registry.js';

const isBookName = (world, base) => world === base || world.startsWith(`${base} - `);

/** User-approved aliases ("The Vixen" for "Mara"). An unreadable registry links nothing. */
function isRegistryAlias(a, b) {
    try { return resolvesToSameRegistryRecord(a, b); } catch { return false; }
}

/**
 * Remove other NPCs' dossiers from the entries SillyTavern is about to scan,
 * and open the speaker's own.
 *
 * @param {Object<string, object[]>} lore — the event payload; its arrays are
 *   edited in place, which is how SillyTavern picks the change up
 * @returns {number} how many entries were removed
 */
export function scopeLoreToSpeaker(lore) {
    const speaker = getGroupSpeaker(getContextSafe());
    if (!speaker) return 0;

    const lists = Object.values(lore ?? {}).filter(Array.isArray);
    const entries = lists.flat().filter(Boolean);
    // The bookkeeping entry marks a book as MWT's even after a rename.
    const marked = new Set(entries.filter(isStoreEntry).map(entry => entry.world));
    const isDossier = (entry) => {
        const world = String(entry?.world ?? '');
        if (!marked.has(entry?.world) && !isBookName(world, LOREBOOK_NAME) && !isBookName(world, PROFILE_LOREBOOK_NAME)) return false;
        return !isStoreEntry(entry) && !String(entry.comment ?? '').startsWith(TRACKER_SENTINEL);
    };
    const labels = entries.filter(isDossier).map(entry => String(entry.comment ?? ''));

    let removed = 0;
    for (const list of lists) {
        for (let i = list.length - 1; i >= 0; i--) {
            if (!isDossier(list[i])) continue;
            const label = String(list[i].comment ?? '');
            if (belongsToSpeaker(label, speaker, labels) || (speaker.name && isRegistryAlias(label, speaker.name))) {
                // A copy: the entry must not be saved as always-on.
                if (list[i].key?.length > 0) list[i] = { ...list[i], constant: true };
                continue;
            }
            list.splice(i, 1);
            removed++;
        }
    }
    if (removed > 0) {
        console.log(`[MWT:Knowledge] Group chat — ${removed} dossier(s) of other NPCs kept out of ${speaker.name ? `${speaker.name}'s` : 'an unknown speaker\'s'} prompt.`);
    }
    return removed;
}
