import { describe, expect, it } from 'vitest';
import {
  SKUS,
  calculatePathSteps,
  createInitialState,
  dispatchAction,
  previewPutaway,
} from '../index.js';
import type { SkuId, SlotId } from '../index.js';
import { command, end, freezeDeep, player, rejected, step } from './helpers.js';

describe('标准采购与应急采购', () => {
  it.each([
    ['drink', 1],
    ['milk', 1],
    ['snack', 2],
    ['cherry', 3],
    ['oil', 3],
    ['appliance', 7],
  ] as const)('%s 经 %i 晚到货且仅收货一次', (skuId: SkuId, lead: number) => {
    let state = createInitialState(7);
    const price = state.market[skuId].purchasePrice;
    state = step(state, { type: 'BUY_STANDARD', payload: { skuId, quantity: 2 } });
    const order = player(state).inTransit[0]!;
    expect(order).toMatchObject({
      orderedDay: 1,
      arrivalDay: 1 + lead,
      quantity: 2,
      unitCost: price,
    });
    expect(player(state).cash).toBe(1500 - 2 * price);
    for (let night = 0; night < lead; night++) {
      expect(player(state).inTransit).toEqual([order]);
      expect(player(state).staging.some((b) => b.batchId === order.id)).toBe(false);
      state = step(state, end);
    }
    expect(state.day).toBe(1 + lead);
    expect(player(state).inTransit).toEqual([]);
    expect(player(state).staging.filter((b) => b.batchId === order.id)).toEqual([
      {
        batchId: order.id,
        skuId,
        quantity: 2,
        unitCost: price,
        receivedDay: 1 + lead,
        remainingDays: SKUS[skuId].shelfLifeDays,
      },
    ]);
    expect(
      player(step(state, end)).staging.filter((b) => b.batchId === order.id).length,
    ).toBeLessThanOrEqual(1);
  });

  it('现货立即按当日报价扣款并可拆分上架', () => {
    let state = createInitialState(1);
    const price = state.market.milk.spotPrice;
    state = step(state, { type: 'BUY_SPOT', payload: { skuId: 'milk', quantity: 5 } });
    const batch = player(state).staging.at(-1)!;
    expect(player(state).cash).toBe(1500 - 5 * price);
    expect(player(state).inTransit).toEqual([]);
    expect(batch).toMatchObject({
      skuId: 'milk',
      receivedDay: 1,
      remainingDays: 3,
      unitCost: price,
    });
    const shelfIds = new Set<string>();
    let remaining = batch.quantity;
    for (const [slotId, quantity] of [
      ['B-1-02', 2],
      ['B-1-03', 1],
      ['B-1-04', 2],
    ] as const) {
      state = step(state, {
        type: 'PUTAWAY',
        payload: { batchId: batch.batchId, slotId, quantity },
      });
      remaining -= quantity;
      const shelfBatch = player(state).slots[slotId].batch!;
      expect(shelfBatch).toEqual({ ...batch, batchId: expect.any(String), quantity });
      shelfIds.add(shelfBatch.batchId);
      if (remaining > 0) {
        expect(shelfBatch.batchId).not.toBe(batch.batchId);
        expect(player(state).staging).toContainEqual({ ...batch, quantity: remaining });
      } else {
        expect(shelfBatch.batchId).toBe(batch.batchId);
      }
    }
    expect(shelfIds.size).toBe(3);
    expect(player(state).staging).not.toContainEqual(
      expect.objectContaining({ batchId: batch.batchId }),
    );
  });

  it('拒绝非正整数采购和资金不足的采购', () => {
    const state = createInitialState(3);
    for (const type of ['BUY_STANDARD', 'BUY_SPOT'] as const) {
      rejected(
        state,
        { type, payload: { skuId: 'missing' as SkuId, quantity: 1 } },
        'ERR_SKU_NOT_FOUND',
      );
      for (const quantity of [0, -1, 0.5, NaN, Infinity]) {
        rejected(state, { type, payload: { skuId: 'oil', quantity } }, 'ERR_INVALID_QUANTITY');
      }
      rejected(state, { type, payload: { skuId: 'oil', quantity: 200 } }, 'ERR_INSUFFICIENT_CASH');
    }
  });
});

describe('上架与货架约束', () => {
  it('重型货拒入 A/B 架，放入 C 架按重型费率计费', () => {
    const state = step(createInitialState(2), {
      type: 'BUY_SPOT',
      payload: { skuId: 'oil', quantity: 2 },
    });
    const batchId = player(state).staging.at(-1)!.batchId;
    for (const slotId of ['A-2-02', 'B-1-02'] as const) {
      const payload = { slotId, batchId, quantity: 1 };
      rejected(state, { type: 'PUTAWAY', payload }, 'ERR_WEIGHT_EXCEEDS_RACK');
      expect(previewPutaway(state, payload)).toMatchObject({
        ok: false,
        error: { code: 'ERR_WEIGHT_EXCEEDS_RACK' },
      });
    }
    const preview = previewPutaway(state, { slotId: 'C-1-06', batchId, quantity: 2 });
    if (!preview.ok) throw new Error(preview.error.message);
    expect(preview).toEqual({
      ok: true,
      steps: 20,
      fee: 40,
      warnings: [],
      path: [
        { x: 4, y: 0 },
        { x: 4, y: 1 },
        { x: 10, y: 1 },
        { x: 10, y: 4 },
        { x: 10, y: 1 },
        { x: 4, y: 1 },
        { x: 4, y: 0 },
      ],
    });
    expect(calculatePathSteps(preview.path)).toBe(preview.steps);
  });

  it('非空货位即拒绝，拆分后同批次也不能叠放', () => {
    const state = createInitialState(71);
    const payload = { batchId: 'initial-snack', slotId: 'A-2-01', quantity: 1 } as const;
    rejected(state, { type: 'PUTAWAY', payload }, 'ERR_SLOT_OCCUPIED');
    const split = { ...payload, slotId: 'A-2-02' } as const;
    const next = step(state, { type: 'PUTAWAY', payload: split });
    rejected(next, { type: 'PUTAWAY', payload: split }, 'ERR_SLOT_OCCUPIED');
    expect(player(next).staging[0]!.quantity).toBe(7);
  });

  it('分别校验批次数量、货位容量与批次/货位存在性', () => {
    const state = step(createInitialState(3), {
      type: 'BUY_SPOT',
      payload: { skuId: 'drink', quantity: 21 },
    });
    const payload = {
      slotId: 'A-2-02',
      batchId: player(state).staging.at(-1)!.batchId,
      quantity: 21,
    } as const;
    rejected(state, { type: 'PUTAWAY', payload }, 'ERR_SLOT_CAPACITY_EXCEEDED');
    for (const quantity of [0, -1, 1.5, 22]) {
      rejected(
        state,
        { type: 'PUTAWAY', payload: { ...payload, quantity } },
        'ERR_INVALID_QUANTITY',
      );
    }
    rejected(
      state,
      { type: 'PUTAWAY', payload: { ...payload, batchId: 'missing' } },
      'ERR_BATCH_NOT_FOUND',
    );
    rejected(
      state,
      { type: 'PUTAWAY', payload: { ...payload, slotId: 'invalid' as SlotId } },
      'ERR_SLOT_NOT_FOUND',
    );
  });

  it.each(['A-2-02', 'C-1-02'] as const)(
    '生鲜错放 %s 时告警，第一晚减三天，第二晚报废',
    (slotId: SlotId) => {
      const state = createInitialState(3);
      const payload = { batchId: 'initial-cherry', slotId, quantity: 6 };
      freezeDeep(state);
      const preview = previewPutaway(state, payload);
      expect(preview).toMatchObject({ ok: true, warnings: ['WARN_CHILLED_MISPLACED'] });
      const result = dispatchAction(state, command(state, { type: 'PUTAWAY', payload }));
      if (!result.ok) throw new Error(result.error.message);
      expect(result.events).toContainEqual({
        type: 'WARN_CHILLED_MISPLACED',
        slotId,
        skuId: 'cherry',
      });
      const day2 = step(result.nextState, end);
      expect(player(day2).slots[slotId].batch!.remainingDays).toBe(1);
      expect(player(step(day2, end)).slots[slotId].batch).toBeNull();
    },
  );

  it.each([
    ['B-1-02', 16, 4],
    ['C-1-02', 8, 8],
  ] as const)(
    '常温货占用 %s 日结照收货架运维费',
    (slotId: SlotId, chilledFees: number, heavyFees: number) => {
      const state = createInitialState(8);
      const payload = { slotId, batchId: 'initial-snack', quantity: 8 };
      const result = dispatchAction(state, command(state, { type: 'PUTAWAY', payload }));
      if (!result.ok) throw new Error(result.error.message);
      expect(result.events).toContainEqual({
        type: 'WARN_RACK_COST_SUBOPTIMAL',
        slotId,
        skuId: 'snack',
      });
      const next = player(step(result.nextState, end));
      expect(next.summaries[0]).toMatchObject({ chilledFees, heavyFees });
      expect(next.slots[slotId].batch!.remainingDays).toBe(13);
    },
  );
});
