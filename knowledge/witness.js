/**
 * knowledge/witness.js — who heard which message of a group chat.
 *
 * In a group chat people leave and come back, but the models that write
 * dossiers and plans used to read every message for everybody: Ash could plan
 * around a talk that took place behind his back. Who was there is decided by
 * another extension (Harbinger Director) and read from
 * `globalThis.harbingerWitness.people()`: one `{ name, sawAll(from, to) }` per
 * group member, or null when there is no list.
 *
 *   - A request about ONE person gets only the messages that they heard.
 *   - A request about SEVERAL people keeps all messages, and each line says who
 *     heard it (presentLabeler + PRESENT_RULE). The model is then only asked to
 *     keep to it, and small models do not always do that. So the scan also has
 *     to name the message that each fact comes from, and the code drops facts
 *     from messages that the person did not hear (withFactSources, heardFacts).
 *
 * Without that extension, in solo chats, and for NPCs without a card in the
 * group, everything stays as it was.
 */

import { getContextSafe } from '../core/index.js';
import { findGroupMember } from '../core/group_speaker.js';
import { resolvesToSameRegistryRecord } from './registry.js';

const people = () => globalThis.harbingerWitness?.people?.() ?? null;

/** User-approved aliases ("The Vixen" for "Mara"). An unreadable registry links nothing. */
function isRegistryAlias(a, b) {
    try { return resolvesToSameRegistryRecord(a, b); } catch { return false; }
}

/**
 * Did this NPC hear the message at a chat index?
 *
 * @param {string} name — any spelling that the group's cards or the registry link to a member
 * @returns {((index: number) => boolean)|null} null when nothing is known about them
 */
export function witnessFor(name) {
    const list = people();
    if (!list) return null;
    const card = findGroupMember(getContextSafe(), name)?.name?.trim();
    const person = list.find(p => p.name === card) ?? list.find(p => isRegistryAlias(name, p.name));
    return person ? index => person.sawAll(index, index) : null;
}

/**
 * For a request about several people: the label in front of each line.
 * A chat in which nobody has missed anything needs none.
 *
 * @param {number} from @param {number} to — chat indices, `to` exclusive
 * @param {{ numbered?: boolean }} [options] — numbered: also give each message its number (chat index)
 * @returns {((index: number) => string)|null}
 */
export function presentLabeler(from, to, { numbered = false } = {}) {
    const list = people();
    if (!list?.length || to <= from || list.every(p => p.sawAll(from, to - 1))) return null;
    const player = String(getContextSafe()?.name1 ?? '').trim();
    return index => {
        const present = list.filter(p => p.sawAll(index, index)).map(p => p.name);
        return `[${numbered ? `#${index} ` : ''}Present: ${present.length === list.length ? 'everybody' : [...present, player].filter(Boolean).join(', ') || 'nobody'}] `;
    };
}

/** Goes with the labels, as the last rule of the system prompt. */
export const PRESENT_RULE =
    '- WHO HEARD WHAT: each message starts with a label such as "[Present: Mara, Jonah]". Only these people saw and heard that message. ' +
    'To everybody else it did not happen. Before you write down that somebody knows, thinks, wants, or plans something, check the label ' +
    'of the message that it comes from: if their name is not in it, leave it out. They learn about it only when somebody tells them ' +
    'in a message whose label names them. The label is not part of the story: never quote or mention it.';

/** Ask in the JSON example of a prompt, where models look, for the message that each fact comes from. */
export const withFactSources = (systemPrompt) => systemPrompt.replaceAll(
    '[{ "fact":', '[{ "message": "number of the message that this fact comes from, for example 12", "fact":');

/**
 * The facts of one NPC without those from messages that they did not hear. Somebody who
 * missed a part of the window also loses facts without a number: nobody can check those.
 *
 * @param {string} name @param {object[]} facts
 * @param {number} from @param {number} to — the messages that the model read, `to` exclusive
 */
export function heardFacts(name, facts, from, to) {
    const heard = witnessFor(name);
    let missed = false;
    for (let i = from; heard && i < to; i++) missed ||= !heard(i);
    return facts.flatMap(item => {
        if (!item || typeof item !== 'object') return missed ? [] : [item];
        const { message, ...fact } = item;
        const numbers = (String(message ?? '').match(/\d+/g) ?? []).map(Number);
        return !missed || (numbers.length > 0 && numbers.every(n => n >= from && n < to && heard(n))) ? [fact] : [];
    });
}
