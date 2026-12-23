import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { buildSync } from 'esbuild';
import { hnCronSearchUrl, qualifyRadarLead, parseRadarList } from '../src/lib/radar-cron.ts';

const now = Date.parse('2026-12-23T04:00:00Z');
const today = new Date(now).toISOString();
const check = (title, props = {}, exclude = []) => qualifyRadarLead(
  { title, excerpt: '', postedAt: today, ...props }, ['first customers'], exclude, now / 1000 - 86400, now);

test('时间窗、关键词、排除词与来源参数', () => {
  const q = 'How did you find your first customer?';
  for (const postedAt of ['', 'bad', '2020-12-23', '2027-01-01']) assert.equal(check(q, { postedAt }), null);
  assert.equal(check(q, {}, ['FIND']), null);
  assert.equal(check('How did you find your first car?'), null);
  assert.deepEqual(parseRadarList('{oops'), []);
  assert.equal(check(q).intentScore, 45);
  const url = new URL(hnCronSearchUrl('first customers & trials', 123));
  assert.equal(url.searchParams.get('numericFilters'), 'created_at_i>123');
  assert.equal(url.searchParams.get('query'), 'first customers & trials');
  assert.ok(!url.href.includes('>'));
});

test('拒绝自推、经验分享、招聘、无预算及否定意图', () => {
  for (const prefix of ['Our pricing', 'Show HN: I need help', 'Hiring: budget $50', 'How do I know',
    'I am not willing to pay', 'Commission-only: looking to hire', 'I built a tool, budget $50',
    'Budget is uncertain', 'I need help but have no budget', 'An open source alternative to']) {
    assert.equal(check(`${prefix} first customers`), null, prefix);
  }
});

test('问题、替代、明确需求、支付措辞分开；评论不继承主帖意图', () => {
  assert.equal(check('Any alternatives to First Customers?').intentScore, 70);
  assert.equal(check('I need help getting my first customers').intentScore, 80);
  const title = 'First customers: budget $250';
  assert.equal(check(title).intentScore, 95);
  assert.equal(check(title, { isComment: true, excerpt: 'First customers are hard.' }), null);
});

// 仅在测试内导出 Worker 内部函数，真实执行 SQL，不绑定生产 D1 或外部通知。
const bundle = buildSync({ stdin: { contents: readFileSync('worker.ts', 'utf8') +
  '\nexport { runCronStep, runScheduledBuyerRadar, handleRunRadarScan };', resolveDir: process.cwd(), loader: 'ts' },
  platform: 'node', format: 'esm', bundle: true, write: false });
const worker = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
function setup(t) {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  sql.exec(readFileSync('db/schema.sql', 'utf8'));
  sql.exec(`INSERT INTO campaigns (id,user_email,slug,product_name,target_url) VALUES(1,'a@example.test','app','app','https://example.test');
    INSERT INTO radar_monitors (campaign_id,user_email,keywords_json,exclude_words_json,sources_json,webhook_url)
    VALUES (1,'a@example.test','["first customers"]','broken','["hn"]','https://hook.example.test');`);
  const pay = () => sql.exec(`INSERT INTO customers_orders(order_id,customer_email,plan,magic_token) VALUES('test','a@example.test','radar','test')`);
  const prepare = (query, args = []) => {
    const stmt = sql.prepare(query.replace(/\?\d+/g, '?'));
    return { bind: (...params) => prepare(query, params), first: () => stmt.get(...args), all: () => ({ results: stmt.all(...args) }),
      run: () => ({ meta: stmt.run(...args) }) };
  };
  const env = { DB: { prepare, batch: statements => statements.map(s => s.run()) }, RESEND_API_KEY: 'test' };
  const manual = () => worker.handleRunRadarScan(new Request('https://example.test', {method:'POST', body:'{"campaignId":1}'}), env, {email:'a@example.test'});
  const cron = () => worker.runCronStep(env, 'buyer_radar', {}, () => worker.runScheduledBuyerRadar(env));
  const hit = { story_title: 'Ask HN: bringing products to market', comment_text: 'Looking to hire for my first customers', created_at: new Date().toISOString() };
  const hits = ['1','1','2'].map(objectID => ({ ...hit, objectID }));
  const sent = [];
  const source = t.mock.method(globalThis, 'fetch', async url => {
    if (url.startsWith('https://hn.algolia.com/')) return Response.json({hits});
    sent.push(url);
    return Response.json({});
  });
  return { pay, manual, cron, sent, source, sql };
}

test('无付费监控跳过；来源错误不消耗首次预览，不伪造扫描时间', async t => {
  const { cron, manual, pay, source, sql } = setup(t);
  assert.equal((await cron()).record.status, 'skipped');
  source.mock.mockImplementation(async () => Response.json({ error: 'missing hits' }));
  assert.equal((await manual()).status, 503);
  pay();
  source.mock.mockImplementation(async () => new Response('', {status: 429}));
  assert.equal((await cron()).record.status, 'error');
  assert.equal(sql.prepare('SELECT last_scanned_at AS t FROM radar_monitors').get().t, '');
});

test('同标题不同评论均保留，重复定时扫描不重复计数或发日报', async t => {
  const { cron, pay, sent, manual } = setup(t);
  pay();
  assert.equal((await cron()).value.leadsInserted, 2);
  assert.equal((await cron()).value.leadsInserted, 0);
  assert.equal((await (await manual()).json()).inserted, 0);
  assert.deepEqual(sent, ['https://api.resend.com/emails']);
});

test('手动扫描只对新增付款措辞推一次，随后定时不重发', async t => {
  const { manual, cron, pay, sent } = setup(t);
  pay();
  for (const expected of [2, 0]) assert.equal((await (await manual()).json()).inserted, expected);
  assert.equal((await cron()).value.leadsInserted, 0);
  assert.deepEqual(sent, ['https://hook.example.test']);
});
