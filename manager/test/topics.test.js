import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTag, normalizeTags, hashtagsOf, topicsOf } from '../src/topics.js';

test('topic rules', () => {
  assert.equal(normalizeTag('#SEO'), 'seo');
  assert.equal(normalizeTag('a b'), null);
  assert.equal(normalizeTag('x'.repeat(33)), null);
  assert.deepEqual(normalizeTags(['#Seo', 'seo', 'bad tag', 'on-boarding']), ['seo', 'on-boarding']);
  assert.throws(() => normalizeTags(['bad tag'], true));
  assert.throws(() => normalizeTags('seo', true));
  assert.throws(() => normalizeTags(Array.from({ length: 13 }, (_, i) => `t${i}`), true));
  assert.equal(normalizeTags(Array.from({ length: 20 }, (_, i) => `t${i}`)).length, 12);
  assert.deepEqual(hashtagsOf('Ship #SEO page (#onboarding), see https://a.test/p#frag and x.test/#/route, issue #12, C# and ## heading'), ['seo', 'onboarding']);
  assert.deepEqual(topicsOf({ title: 'Fix #seo', notes: '#growth', tags: ['seo', 'ads'] }), ['seo', 'ads', 'growth']);
});
