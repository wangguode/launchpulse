// Node 22.18+: node --test scripts/channel-links.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { directorySharePath, directoryShareSearch, parseDirectoryShareSearch } from '../src/lib/diagnostic-share.ts';
import { CHANNELS, channelDraftHash, parseChannelDraft, channelUrl } from '../src/lib/channel-links.ts';

test('StatementFlow direct URLs use the same campaign across channels, without a pixel reference', () => {
  for (const medium of CHANNELS) {
    const url = new URL(channelUrl('https://statementflow.win/?utm_content=old&lp_ref=old&utm_source=x&utm_source=y', medium));
    assert.equal(url.search, `?utm_source=launchpulse&utm_medium=${medium}&utm_campaign=statementflow-win`);
  }
});

test('redirect keeps landing page state and replaces attribution with the saved code and placement', () => {
  const result = channelUrl('https://www.other.example/docs?q=a%20b&utm_campaign=old#faq', 'community', 'hn', 'abc');
  const url = new URL(result);
  assert.equal(url.pathname + url.hash, '/docs#faq');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    q: 'a b', utm_campaign: 'other-example', utm_medium: 'community', utm_source: 'launchpulse', utm_content: 'hn', lp_ref: 'abc',
  });
});

test('invalid destinations do not produce copyable URLs', () => {
  for (const url of ['http://example.com', 'https://127.0.0.1', 'https://localhost', 'https://user:pass@example.com', '']) {
    assert.equal(channelUrl(url, 'directory'), '');
  }
});

test('placement must be accepted by the destination tracker', () => {
  for (const bad of ['a@b.test', 'https://example.org', 'x'.repeat(49)]) {
    assert.equal(channelUrl('https://statementflow.win/', 'seo', bad), '');
  }
  assert.equal(new URL(channelUrl('https://statementflow.win/', 'seo', '专栏 1.0_a-b')).searchParams.get('utm_content'), '专栏 1.0_a-b');
});

test('a saved builder link keeps its placement without ref; explicit ref wins, direct links never inherit it', () => {
  const tagged = channelUrl('https://acme.example/pricing?plan=pro&lp_ref=old#faq', 'directory', 'd02');
  const redirect = new URL(channelUrl(tagged, 'directory', '', 'saved'));
  assert.equal(redirect.searchParams.get('utm_content'), 'd02');
  assert.equal(redirect.searchParams.get('lp_ref'), 'saved');
  assert.equal(redirect.pathname + redirect.hash, '/pricing#faq');
  assert.equal(redirect.searchParams.get('plan'), 'pro');
  assert.equal(new URL(channelUrl(tagged, 'directory', 'd01', 'saved')).searchParams.get('utm_content'), 'd01');
  const direct = new URL(channelUrl(redirect.href, 'directory'));
  assert.equal(direct.searchParams.has('utm_content'), false);
  assert.equal(direct.searchParams.has('lp_ref'), false);
  for (const stale of [tagged.replace('d02', 'bad%40label'), tagged.replace('launchpulse', 'other'), tagged.replace('directory', 'social')]) {
    assert.equal(new URL(channelUrl(stale, 'directory', '', 'saved')).searchParams.has('utm_content'), false);
  }
});

test('Finder filters stay separate from attribution, including after a login draft round trip', () => {
  const filters = parseDirectoryShareSearch('?q=soft&category=SaaS+Directory&dofollow=1&minDr=70&token=private&save=1');
  const landing = 'https://acme.example/pricing?plan=a%26b&utm_medium=old&lp_ref=stale#faq';
  const hash = channelDraftHash(landing, 'directory', 'd02', directoryShareSearch(filters));
  assert.ok(hash.startsWith('#'));
  assert.doesNotMatch(hash, /private|stale|save=/);
  const draft = parseChannelDraft(hash);
  assert.equal(draft.medium, 'directory');
  assert.equal(draft.placement, 'd02');
  assert.equal(directorySharePath(parseDirectoryShareSearch(draft.finder)), '/tools/directory-finder?q=soft&category=SaaS+Directory&dofollow=1&minDr=70');
  assert.deepEqual(parseChannelDraft(channelDraftHash(draft.destination, draft.medium, draft.placement, draft.finder)), draft);
  const direct = new URL(channelUrl(draft.destination, draft.medium, draft.placement));
  assert.equal(direct.href, channelUrl(landing, 'directory', 'd02'));
  assert.equal(direct.pathname + direct.hash, '/pricing#faq');
  assert.deepEqual(Object.fromEntries(direct.searchParams), {
    plan: 'a&b', utm_medium: 'directory', utm_source: 'launchpulse', utm_campaign: 'acme-example', utm_content: 'd02',
  });
});

test('invalid drafts cannot restore a landing page or a placement for saving', () => {
  for (const value of ['', '#site=https://acme.example', '#destination=http://localhost&medium=directory',
    '#destination=https://acme.example&medium=unknown', '#destination=https://acme.example&medium=directory&placement=bad%40label']) {
    assert.equal(parseChannelDraft(value), null);
  }
  assert.equal(channelDraftHash('http://acme.example', 'directory', 'd02'), '');
  assert.equal(channelDraftHash('https://acme.example', 'directory', 'x'.repeat(49)), '');
});
