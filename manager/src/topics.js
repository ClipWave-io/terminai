// Topics of a To-do task (#seo, #onboarding): `tags` (a string array on the task) plus the #hashtags of its title and notes.
// Same rules as src/shared/topics.ts in the app and resources/terminai.cjs; keep the three the same.
export const MAX_TAGS = 12, MAX_TAG_LENGTH = 32;

/** "#SEO" → "seo"; null when what is left is empty, too long or has other characters than a-z 0-9 - _. */
export function normalizeTag(value) {
  if (typeof value !== 'string') return null;
  const tag = value.trim().replace(/^#+/, '').toLowerCase();
  return /^[a-z0-9_-]+$/.test(tag) && tag.length <= MAX_TAG_LENGTH ? tag : null;
}

/**
 * `strict`: what an API caller sent (POST/PATCH): an error for anything that is not a valid tag, more than MAX_TAGS, or not a list.
 * Otherwise (a Mac's full PUT) the bad ones are dropped, so one odd tag never stops a sync.
 */
export function normalizeTags(value, strict = false) {
  if (strict && !Array.isArray(value)) throw new Error('tags must be a list of words, e.g. ["seo","onboarding"].');
  const list = Array.isArray(value) ? value : [], out = [];
  for (const raw of list) {
    const tag = normalizeTag(raw);
    if (!tag) { if (strict) throw new Error(`Invalid tag ${JSON.stringify(String(raw).slice(0, 40))}: letters, digits, - and _ only, up to ${MAX_TAG_LENGTH} characters.`); continue; }
    if (!out.includes(tag)) out.push(tag);
  }
  if (strict && out.length > MAX_TAGS) throw new Error(`At most ${MAX_TAGS} tags on a task.`);
  return out.slice(0, MAX_TAGS);
}

/** The #hashtags of a text, lowercased: '#' then [A-Za-z0-9_-], not inside a word, a URL (…/page#section) or a path. */
export function hashtagsOf(text) {
  const found = [];
  for (const [, tag] of String(text || '').matchAll(/(?<![\w/#&?=.:-])#([A-Za-z0-9_-]+)/g)) {
    const t = normalizeTag(tag);
    if (t && /[a-z_-]/.test(t) && !found.includes(t)) found.push(t); // "#12" is a number, not a topic
  }
  return found;
}

/** A task's effective topics: its tags first, then the hashtags of its title and notes. */
export function topicsOf(task) {
  return [...new Set([...normalizeTags(task?.tags), ...hashtagsOf(`${task?.title ?? ''}\n${task?.notes ?? ''}`)])];
}
