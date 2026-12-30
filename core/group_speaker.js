/**
 * core/group_speaker.js — who is about to speak in a group chat, and which
 * private records are theirs.
 *
 * In a solo chat one model plays every NPC, so it needs all of their private
 * records. In a group chat every member has a prompt of their own: anything
 * private that lands in another member's prompt is a leak. Interiority (hidden
 * plans) and Knowledge (dossiers) both ask here before they let a record into
 * a group member's prompt.
 *
 * Every unclear case answers "not theirs": a missing record costs one reply
 * some flavour, a wrong one tells a character somebody else's secret.
 *
 * LEAF module: no SillyTavern or core imports; the caller passes the context.
 */

/** Ranks and forms of address: they never identify a person on their own. */
const TITLES = new Set([
    'mr', 'mrs', 'ms', 'miss', 'dr', 'doctor', 'prof', 'professor',
    'captain', 'capt', 'commander', 'lieutenant', 'lt', 'sergeant', 'sgt',
    'officer', 'warrant', 'science', 'medical', 'chief', 'engineer', 'the',
]);

function tokenize(text) {
    return text.split(/[^\p{L}\p{N}]+/u).filter(token => token && !TITLES.has(token));
}

/** `Katherine "Danny" Daniels` → katherine, danny, daniels. Titles and a
 *  trailing "(…)" are dropped, unless nothing else would be left. */
function nameTokens(name) {
    const text = String(name ?? '').normalize('NFKC').toLowerCase().replace(/[/'’]/g, '');
    const main = tokenize(text.replace(/\([^)]*\)/g, ' '));
    return new Set(main.length > 0 ? main : tokenize(text));
}

const isSubset = (small, big) => small.size > 0 && [...small].every(token => big.has(token));

/** One name is a shorter form of the other ("Ripley" ↔ "Ellen Ripley"). */
const isRelated = (a, b) => isSubset(a, b) || isSubset(b, a);

/**
 * Does a record filed under `recordName` belong to the group member `speaker`?
 *
 * @param {string} recordName — the NPC name on the record
 * @param {{ name: string|null, others: string[] }} speaker — see getGroupSpeaker()
 * @param {Iterable<string>} [population] — every name in the same store. A
 *   short form that also fits somebody else here ("Ripley" beside "Amanda
 *   Ripley") is ambiguous and belongs to nobody.
 * @returns {boolean}
 */
export function belongsToSpeaker(recordName, speaker, population = []) {
    if (!speaker?.name) return false;
    const record = nameTokens(recordName);
    const own = nameTokens(speaker.name);
    if (!isRelated(record, own)) return false;
    if (record.size === own.size) return true;
    const [short, long] = record.size < own.size ? [record, own] : [own, record];
    return ![...speaker.others, ...population].map(nameTokens)
        .some(other => isRelated(other, short) && !isRelated(other, long));
}

/** The cards of the open group; null in a solo chat. */
function getGroupCards(ctx) {
    const groupId = ctx?.groupId;
    if (groupId === null || groupId === undefined || groupId === '') return null;
    const group = Array.isArray(ctx.groups)
        ? ctx.groups.find(candidate => String(candidate?.id) === String(groupId))
        : null;
    const members = Array.isArray(group?.members) ? group.members : [];
    const characters = Array.isArray(ctx.characters) ? ctx.characters : [];
    return characters.filter(character => character && members.includes(character.avatar));
}

/** One card as a speaker: its name, and everybody it must not be mistaken for. */
function asSpeaker(ctx, cards, card) {
    const others = cards.filter(other => other !== card).map(other => String(other.name ?? ''));
    if (ctx.name1) others.push(String(ctx.name1));
    return { name: card?.name ? String(card.name) : null, others };
}

/**
 * The group member a name refers to ("Ripley" → "Ellen Ripley").
 *
 * @param {object|null} ctx — SillyTavern context
 * @param {string} name
 * @param {Iterable<string>} [population] — see belongsToSpeaker()
 * @returns {{ name: string, others: string[] }|null} null in a solo chat, and
 *   when no member or more than one fits
 */
export function findGroupMember(ctx, name, population = []) {
    const cards = getGroupCards(ctx);
    if (!cards) return null;
    const names = [...population];
    const matches = cards.map(card => asSpeaker(ctx, cards, card))
        .filter(member => belongsToSpeaker(name, member, names));
    return matches.length === 1 ? matches[0] : null;
}

/**
 * The group member whose reply is being generated.
 *
 * @param {object|null} ctx — SillyTavern context
 * @returns {{ name: string|null, others: string[] }|null} null in a solo chat.
 *   In a group chat `name` is null whenever the speaker is not certain:
 *   between replies SillyTavern has no active character.
 */
export function getGroupSpeaker(ctx) {
    const cards = getGroupCards(ctx);
    if (!cards) return null;
    const chid = ctx.characterId;
    const active = chid === null || chid === undefined || chid === '' ? null : ctx.characters?.[chid];
    return asSpeaker(ctx, cards, cards.includes(active) ? active : null);
}
