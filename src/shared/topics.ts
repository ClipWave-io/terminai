/**
 * Topics of a To-do task (#seo, #onboarding): the `tags` the task carries plus the #hashtags in its title and notes.
 * A topic on a task with a product is a topic inside that product; there is no other scoping.
 * The manager (manager/src/topics.js) and resources/terminai.cjs repeat these rules; keep the three the same.
 */
export const MAX_TAGS = 12, MAX_TAG_LENGTH = 32

/** "#SEO" → "seo"; null when what is left is empty, too long or has other characters than a-z 0-9 - _. */
export function normalizeTag(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const tag = value.trim().replace(/^#+/, '').toLowerCase()
  return /^[a-z0-9_-]+$/.test(tag) && tag.length <= MAX_TAG_LENGTH ? tag : null
}

/** Lowercased, without '#', valid ones only, each once, at most MAX_TAGS. A comma or space separated string works too. */
export function normalizeTags(value: unknown): string[] {
  const list = typeof value === 'string' ? value.split(/[\s,]+/) : Array.isArray(value) ? value : []
  return [...new Set(list.map(normalizeTag).filter((tag): tag is string => !!tag))].slice(0, MAX_TAGS)
}

/** The #hashtags of a text, lowercased: '#' then [A-Za-z0-9_-], not inside a word, a URL (…/page#section) or a path. */
export function hashtagsOf(text: string): string[] {
  const found: string[] = []
  for (const [, tag] of (text || '').matchAll(/(?<![\w/#&?=.:-])#([A-Za-z0-9_-]+)/g)) {
    const t = normalizeTag(tag)
    if (t && /[a-z_-]/.test(t)) found.push(t) // "#12" is a number (an issue, a place), not a topic
  }
  return [...new Set(found)]
}

/** A task's effective topics: its tags first, then the hashtags of its title and notes. */
export function topicsOf(task: { title?: string; notes?: string; tags?: string[] }): string[] {
  return [...new Set([...normalizeTags(task.tags), ...hashtagsOf(`${task.title ?? ''}\n${task.notes ?? ''}`)])]
}
