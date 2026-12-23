import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewBriefs } from './brief-review.mjs';

const base = { id: 1, title: 'SaaS partnerships', status: 'active', type: 'fixed', budget: { maximum: 100 },
  seo_url: 'marketing/example', bidperiod: 7, submitdate: 1000 };
test('latest snapshot wins; existing bids stay out of the new opportunity queue', () => {
  const r = reviewBriefs([{result:{projects:[base, {...base,id:2}]}}, {result:{...base, status:'frozen'}},
    [{...base,id:3},{...base,id:4,title:'Software developer'}]], new Set([2]), 1001000);
  assert.equal(r.total, 5);
  assert.equal(r.unique, 4);
  assert.equal(r.skipped, 2);
  assert.deepEqual(r.followUp.map(x=>x.id),[2]);
  assert.deepEqual(r.review.map(x=>x.id),[3]);
  assert.equal(r.review[0].currency, null);
});
test('a missing snapshot does not close an existing bid', () => {
  const r = reviewBriefs([base], new Set([1, 2]), 1001000);
  assert.deepEqual(r.missingTracked, [2]);
  assert.equal(r.followUp.length, 1);
  assert.equal(r.review.length, 0);
});
test('a listed fixed budget is not proof of compensation or a fit for a first engagement', () => {
  const descriptions = ['Exclusively commission-based', 'No upfront payments.',
    'Verifiable customer acquisition results', 'Submit previous campaign\nresults', 'Fixed fee and optional referral bonus'];
  const r = reviewBriefs([descriptions.map((description, i) => ({...base,id:i+1,description}))], new Set(), 1001000);
  assert.deepEqual(r.hold.map(x => x.risks), [['verify fixed compensation'], ['verify fixed compensation'],
    ['prior results required'], ['prior results required']]);
  assert.deepEqual(r.review.map(x => x.id), [5]);
});
test('uncertain eligibility, source, terms, timing or promotion routes to hold, not a pitch', () => {
  const r = reviewBriefs([[{...base,description:'Trading app', local:true,seo_url:'../example', budget:null}]], new Set(), 700000000);
  assert.equal(r.review.length,0);
  assert.equal(r.hold[0].risks.length,5);
  assert.equal(r.hold[0].url,null);
  assert.throws(()=>reviewBriefs([{status:'error'}],new Set()));
});
