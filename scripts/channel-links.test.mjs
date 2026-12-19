// Node 22.18+: node --test scripts/channel-links.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { CHANNELS, channelUrl } from '../src/lib/channel-links.ts';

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
