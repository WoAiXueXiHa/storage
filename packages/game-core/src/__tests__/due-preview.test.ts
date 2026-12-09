import { expect, it } from 'vitest';
import { previewDuePenalties, type CustomerOrder } from '../index.js';
import { freezeDeep, player, rejected, step } from './helpers.js';
import { order, pass, settle, yard } from './park-fixtures.js';

it('预览不写状态；逐单取整，与真实发运和结账共用口径', () => {
  let s = step(yard(), pass);
  const batch = player(s).staging[0]!;
  const invoice = (id: string, dueDay: number): CustomerOrder => ({
    ...order(id, batch.skuId),
    dueDay,
    items: [{ skuId: batch.skuId, quantity: 1, unitPrice: 27 }],
  });
  player(s).orders = [invoice('first', 1), invoice('second', 1), invoice('tomorrow', 2)];
  const preview = () => previewDuePenalties(player(s).orders, s.day);
  freezeDeep(s);
  expect(preview()).toEqual({
    rows: [
      { orderId: 'first', penalty: 5 },
      { orderId: 'second', penalty: 5 },
    ],
    total: 10,
  });
  expect(player(step(s, settle)).summaries.at(-1)?.penalties).toBe(10);
  s = step(s, {
    type: 'FULFILL_ORDER',
    payload: {
      orderId: 'first',
      picks: [],
      stagingPicks: [{ batchId: batch.batchId, quantity: 1 }],
    },
  });
  expect(preview()).toEqual({ rows: [{ orderId: 'second', penalty: 5 }], total: 5 });
  const closed = step(s, settle);
  expect(player(closed).summaries.at(-1)?.penalties).toBe(5);
  expect(player(closed).orders.map((o) => o.status)).toEqual(['fulfilled', 'expired', 'open']);
  rejected(closed, settle, 'ERR_WRONG_PHASE');
});
