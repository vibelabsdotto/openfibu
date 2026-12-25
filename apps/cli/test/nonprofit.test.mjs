import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fixture } from './helpers.mjs';

const id = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';

test('spheres, fees and plans send the documented bodies', async (t) => {
  const f = await fixture(t);
  const seen = [];
  f.setHandler(({ method, url, body }) => {
    seen.push([method, url.pathname + url.search, body]);
    return { body: { ok: true } };
  });
  const ok = async (args) => {
    const result = await f.run([...args, '--json']);
    assert.equal(result.code, 0, result.stderr);
  };
  await ok(['sphere', 'assign', '--booking-ids', `${id},${other}`, '--sphere', 'none']);
  await ok(['fee', 'preview', '--kind', 'membership', '--from', '2026-01-01', '--to', '2026-12-31']);
  await ok(['fee', 'item', 'update', '--id', id, '--item-id', other, '--amount', '12,50']);
  await ok(['fee', 'pay', '--id', id, '--item-ids', other, '--coa-id', id, '--paid-on', '2026-02-01']);
  const file = path.join(f.configDir, 'plan.json');
  await writeFile(file, JSON.stringify({ positions: [], reserve_amount: 10 }));
  await ok(['plan', 'add', '--kind', 'budget', '--year', '2027', '--file', file]);
  await ok(['reserve', 'rm', '--id', id]);
  assert.deepEqual(seen.map(([method, target, body]) => [method, target, body ?? null]), [
    ['PUT', '/v1/spheres/bookings', { items: [{ booking_id: id, sphere: null }, { booking_id: other, sphere: null }] }],
    ['GET', '/v1/fee-runs/preview?kind=membership&period_from=2026-01-01&period_to=2026-12-31', null],
    ['PUT', `/v1/fee-runs/${id}/items/${other}`, { amount: 12.5 }],
    ['POST', `/v1/fee-runs/${id}/payments`, { item_ids: [other], paid_on: '2026-02-01', coa_id: id }],
    ['POST', '/v1/community-plans', { positions: [], reserve_amount: 10, kind: 'budget', year: 2027 }],
    ['DELETE', `/v1/charitable-reserves/${id}`, null],
  ]);
});
