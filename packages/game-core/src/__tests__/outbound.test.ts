import { describe, expect, it } from 'vitest';
import {
  calculatePathSteps,
  compareBatchPicking,
  createInitialState,
  dispatchAction,
  previewOutbound,
  recommendBatchFifoPicks,
} from '../index.js';
import type { OutboundAction, SlotId, Pick, SkuId } from '../index.js';
import { end, freezeDeep, player, rejected, step } from './helpers.js';
import { order } from './park-fixtures.js';

describe('订单与自由市场出库', () => {
  it('未配齐时显示已拣货物的路径、费用和订单净额，同时拒绝提交', () => {
    const state = createInitialState(1);
    const action: OutboundAction = {
      actionId: 'draft',
      type: 'FULFILL_ORDER',
      payload: { orderId: 'order-1-1', picks: [{ slotId: 'A-2-01', quantity: 2 }] },
    };
    expect(previewOutbound(state, action, 'draft')).toMatchObject({
      ok: true,
      complete: false,
      tripSteps: 4,
      fee: 4,
      revenue: 36,
      net: 32,
    });
    expect(dispatchAction(state, action)).toMatchObject({
      ok: false,
      error: { code: 'ERR_ORDER_MISMATCH' },
    });
    const excess = {
      ...action,
      payload: { ...action.payload, picks: [{ slotId: 'A-2-01' as const, quantity: 5 }] },
    };
    expect(previewOutbound(state, excess, 'draft')).toMatchObject({
      ok: false,
      error: { code: 'ERR_ORDER_MISMATCH' },
    });
  });
  it('组合订单跨区拣货，按最高搬运费率结算，清空取尽的货位', () => {
    const initial = createInitialState(10);
    const state = step(initial, {
      type: 'PUTAWAY',
      payload: { batchId: 'initial-snack', quantity: 2, slotId: 'A-2-02' },
    });
    const action: OutboundAction = {
      actionId: 'ship',
      type: 'FULFILL_ORDER',
      payload: {
        orderId: 'order-1-3',
        picks: [
          { slotId: 'A-2-02', quantity: 2 },
          { slotId: 'C-1-01', quantity: 2 },
        ],
      },
    };
    freezeDeep(state);
    // 2 + 2*6 + 2*(2-1) + 2*(2-1) = 18；两桶油与两盒零食收入 270。
    const preview = previewOutbound(state, action);
    if (!preview.ok) throw new Error(preview.error.message);
    expect(preview).toEqual({
      ok: true,
      tripSteps: 18,
      fee: 36,
      revenue: 270,
      fifoViolations: [],
      tripPath: [
        { x: 4, y: 0 },
        { x: 4, y: 1 },
        { x: 4, y: 2 },
        { x: 4, y: 1 },
        { x: 10, y: 1 },
        { x: 10, y: 2 },
        { x: 10, y: 1 },
        { x: 4, y: 1 },
        { x: 4, y: 0 },
      ],
    });
    expect(calculatePathSteps(preview.tripPath)).toBe(preview.tripSteps);
    const result = dispatchAction(state, action);
    if (!result.ok) throw new Error(result.error.message);
    const wh = player(result.nextState);
    expect(wh.cash).toBe(1500 - 4 + 270 - 36);
    expect(wh.orders[2]!.status).toBe('fulfilled');
    expect(wh.slots['A-2-02'].batch).toBeNull();
    expect(wh.slots['C-1-01'].batch!.quantity).toBe(2);
    expect(wh.dailyActivity).toMatchObject({
      revenue: 270,
      putawayFees: 4,
      pickingFees: 36,
      totalSteps: 22,
    });
    expect(result.events).toContainEqual({
      type: 'ORDER_FULFILLED',
      orderId: 'order-1-3',
      revenue: 270,
      fee: 36,
      tripSteps: 18,
    });
  });

  it('逐项校验缺货、多货、多余 SKU 及选错 SKU', () => {
    const state = createInitialState(1);
    for (const picks of [
      [{ slotId: 'A-2-01', quantity: 3 }],
      [{ slotId: 'A-2-01', quantity: 5 }],
      [
        { slotId: 'A-2-01', quantity: 4 },
        { slotId: 'B-1-01', quantity: 1 },
      ],
      [{ slotId: 'C-1-01', quantity: 4 }],
    ] as const) {
      rejected(
        state,
        { type: 'FULFILL_ORDER', payload: { orderId: 'order-1-1', picks } },
        'ERR_ORDER_MISMATCH',
      );
    }
    const partial = { orderId: 'order-1-3', picks: [{ slotId: 'C-1-01', quantity: 2 }] } as const;
    rejected(state, { type: 'FULFILL_ORDER', payload: partial }, 'ERR_ORDER_MISMATCH');
  });

  it('拒绝不存在、过期、已完成订单', () => {
    const state = createInitialState(1);
    const picks = [{ slotId: 'A-2-01', quantity: 4 }] as const;
    rejected(
      state,
      { type: 'FULFILL_ORDER', payload: { orderId: 'missing', picks } },
      'ERR_ORDER_NOT_FOUND',
    );
    const action = { type: 'FULFILL_ORDER', payload: { orderId: 'order-1-1', picks } } as const;
    rejected(step(state, action), action, 'ERR_ORDER_NOT_OPEN');
    rejected(step(state, end), action, 'ERR_ORDER_NOT_OPEN');
  });

  it('空清单、重复货位、非法数量、空格、无此货位及超卖均不扣货', () => {
    const state = createInitialState(8);
    const pick = { slotId: 'B-1-01', quantity: 1 } as const;
    for (const [picks, code] of [
      [[], 'ERR_EMPTY_PICKS'],
      [[pick, pick], 'ERR_DUPLICATE_SLOT'],
      [[{ ...pick, quantity: 0 }], 'ERR_INVALID_QUANTITY'],
      [[{ ...pick, quantity: 0.5 }], 'ERR_INVALID_QUANTITY'],
      [[{ ...pick, quantity: 7 }], 'ERR_INSUFFICIENT_STOCK'],
      [[pick, { slotId: 'A-1-01', quantity: 1 }], 'ERR_INSUFFICIENT_STOCK'],
      [[pick, { slotId: 'unknown' as SlotId, quantity: 1 }], 'ERR_SLOT_NOT_FOUND'],
    ] as const) {
      const action = { actionId: 'invalid', type: 'SELL_TO_MARKET', payload: { picks } } as const;
      expect(previewOutbound(state, action)).toEqual(dispatchAction(state, action));
      rejected(state, action, code);
    }
  });

  it('市场按当日收购价结算多 SKU，不消耗客户订单', () => {
    const state = createInitialState(11);
    const picks = [
      { slotId: 'B-1-01', quantity: 6 },
      { slotId: 'C-1-01', quantity: 1 },
    ] as const;
    const wh = player(step(state, { type: 'SELL_TO_MARKET', payload: { picks } }));
    const revenue = 6 * state.market.milk.marketPrice + state.market.oil.marketPrice;
    expect(wh.cash).toBe(1500 + revenue - 36);
    expect(wh.orders).toEqual(player(state).orders);
    expect(wh.slots['B-1-01'].batch).toBeNull();
    expect(wh.slots['C-1-01'].batch!.quantity).toBe(3);
  });
});

describe('FIFO 审计', () => {
  it('旧货冷藏、新货错放常温时优先拣临期新货', () => {
    let state = step(createInitialState(5), {
      type: 'PUTAWAY',
      payload: { batchId: 'initial-cherry', slotId: 'B-1-02', quantity: 6 },
    });
    state = step(state, end);
    state = step(state, { type: 'BUY_SPOT', payload: { skuId: 'cherry', quantity: 1 } });
    state = step(state, {
      type: 'PUTAWAY',
      payload: {
        batchId: player(state).staging.at(-1)!.batchId,
        slotId: 'A-2-02',
        quantity: 1,
      },
    });
    state = step(state, end);
    const slots = player(state).slots;
    expect(slots['B-1-02'].batch).toMatchObject({ receivedDay: 1, remainingDays: 2 });
    expect(slots['A-2-02'].batch).toMatchObject({ receivedDay: 2, remainingDays: 1 });
    for (const [slotId, violations] of [
      ['A-2-02', []],
      ['B-1-02', ['cherry']],
    ] as const) {
      const action: OutboundAction = {
        actionId: 'sell',
        type: 'SELL_TO_MARKET',
        payload: { picks: [{ slotId, quantity: 1 }] },
      };
      expect(previewOutbound(state, action)).toMatchObject({
        ok: true,
        fifoViolations: violations,
      });
      const result = dispatchAction(state, action);
      if (!result.ok) throw new Error(result.error.message);
      expect(result.events.filter((e) => e.type === 'FIFO_VIOLATION')).toEqual(
        violations.map((skuId) => ({ type: 'FIFO_VIOLATION', skuId })),
      );
    }
  });

  function withFreshDrinks() {
    const spot = step(createInitialState(7), {
      type: 'BUY_SPOT',
      payload: { skuId: 'drink', quantity: 5 },
    });
    return step(spot, {
      type: 'PUTAWAY',
      payload: { slotId: 'A-2-03', quantity: 5, batchId: player(spot).staging.at(-1)!.batchId },
    });
  }

  it.each(['FULFILL_ORDER', 'SELL_TO_MARKET'] as const)(
    '%s 从新批次拣货同时留下旧货时记一次违规',
    (type) => {
      const state = withFreshDrinks();
      const picks = [
        { slotId: 'A-2-01', quantity: 2 },
        { slotId: 'A-2-03', quantity: 2 },
      ] as const;
      const action =
        type === 'FULFILL_ORDER'
          ? { actionId: 'ship', type, payload: { orderId: 'order-1-1', picks } }
          : { actionId: 'sell', type, payload: { picks } };
      expect(previewOutbound(state, action)).toMatchObject({
        ok: true,
        fifoViolations: ['drink'],
        tripSteps: 6,
      });
      const result = dispatchAction(state, action);
      if (!result.ok) throw new Error(result.error.message);
      expect(result.events).toContainEqual({ type: 'FIFO_VIOLATION', skuId: 'drink' });
      const day2 = player(step(result.nextState, end));
      expect(day2.summaries[0]!.fifoViolations).toBe(1);
      expect(day2.dailyActivity.fifoViolations).toBe(0);
    },
  );

  it('同趟拣净最早到期批次，清单写新货在前也合规', () => {
    const state = withFreshDrinks();
    const picks = [
      { slotId: 'A-2-03', quantity: 1 },
      { slotId: 'A-2-01', quantity: 10 },
    ] as const;
    expect(
      previewOutbound(state, { actionId: 'sell', type: 'SELL_TO_MARKET', payload: { picks } }),
    ).toMatchObject({ ok: true, fifoViolations: [] });
  });

  it('不过期商品按到货日审计，跨日保质期仍为 null', () => {
    let state = createInitialState(21);
    for (const slotId of ['C-1-02', 'C-1-03'] as const) {
      state = step(state, { type: 'BUY_SPOT', payload: { skuId: 'appliance', quantity: 1 } });
      state = step(state, {
        type: 'PUTAWAY',
        payload: {
          batchId: player(state).staging.at(-1)!.batchId,
          quantity: 1,
          slotId,
        },
      });
      state = step(state, end);
    }
    expect(player(state).slots['C-1-02'].batch!.remainingDays).toBeNull();
    expect(
      previewOutbound(state, {
        actionId: 'sell',
        type: 'SELL_TO_MARKET',
        payload: { picks: [{ slotId: 'C-1-03', quantity: 1 }] },
      }),
    ).toMatchObject({ fifoViolations: ['appliance'] });
  });
});

describe('波次合单拣选', () => {
  it('按单摘果和自由市场均可读取零分拣费', () => {
    const state = createInitialState(1);
    const picks = [{ slotId: 'A-2-01', quantity: 4 }] as const;
    for (const action of [
      { actionId: 'order', type: 'FULFILL_ORDER', payload: { orderId: 'order-1-1', picks } },
      { actionId: 'market', type: 'SELL_TO_MARKET', payload: { picks } },
    ] as const) {
      const preview = previewOutbound(state, action);
      if (!preview.ok) throw new Error(preview.error.message);
      expect(preview.sortingFee).toBe(0);
      expect(preview.fee).toBe(4);
    }
  });
  function batch(orderIds: readonly string[], picks: readonly Pick[]) {
    return {
      actionId: 'wave',
      type: 'FULFILL_BATCH_ORDERS',
      payload: { orderIds, picks },
    } as const;
  }
  const ids = ['first', 'second'];
  function pair(first: SkuId, second = first) {
    const state = createInitialState(1);
    player(state).orders = [order(ids[0]!, first), order(ids[1]!, second)];
    return state;
  }

  it.each([
    ['milk', 'B-1-01', 10, 1, 4],
    ['drink', 'A-2-01', 4, 1, -2],
    ['oil', 'C-1-01', 16, 2, 26],
  ] as const)('%s 同格两单：共享往返路线并收 6 元分拣费', (sku, slotId, steps, rate, savedFee) => {
    const state = pair(sku);
    freezeDeep(state);
    const picks = [{ slotId, quantity: 2 }];
    expect(compareBatchPicking(state, ids, picks)).toEqual({
      soloSteps: 2 * steps,
      soloFee: 2 * steps * rate,
      batchSteps: steps,
      batchTravelFee: steps * rate,
      sortingFee: 6,
      batchTotalFee: steps * rate + 6,
      savedSteps: steps,
      savedFee,
    });
    const result = dispatchAction(state, batch(ids, picks));
    if (!result.ok) throw new Error(result.error.message);
    expect(result.events).toEqual([
      {
        type: 'BATCH_ORDERS_FULFILLED',
        orderIds: ids,
        revenue: 50,
        tripSteps: steps,
        fee: steps * rate + 6,
        sortingFee: 6,
      },
    ]);
    expect(player(result.nextState).orders.map((o) => o.status)).toEqual([
      'fulfilled',
      'fulfilled',
    ]);
    expect(player(result.nextState).cash).toBe(1500 + 50 - steps * rate - 6);
    expect(player(result.nextState).slots[slotId].batch!.quantity).toBe(
      player(state).slots[slotId].batch!.quantity - 2,
    );
  });

  it('重油与远端轻货混拣：单发 16×2 + 14，合单 28×2 + 6', () => {
    const state = pair('oil', 'drink');
    const slots = player(state).slots;
    slots['A-1-05'].batch = slots['A-2-01'].batch;
    slots['A-2-01'].batch = null;
    const picks = recommendBatchFifoPicks(state, player(state).orders);
    expect(compareBatchPicking(state, ids, picks)).toEqual({
      soloSteps: 30,
      soloFee: 46,
      batchSteps: 28,
      batchTravelFee: 56,
      sortingFee: 6,
      batchTotalFee: 62,
      savedSteps: 2,
      savedFee: -16,
    });
  });

  it('三单按指定顺序分摊草稿营收，单发基线逐单消耗旧批次，实测只取指定货位', () => {
    const state = pair('drink');
    const wh = player(state);
    wh.orders.push(order('rush-third', 'drink', 2));
    wh.orders[2]!.items = [
      { skuId: 'drink', quantity: 1, unitPrice: 9 },
      { skuId: 'drink', quantity: 1, unitPrice: 8 },
    ];
    const orderIds = ['rush-third', ...ids];
    const older = wh.slots['A-2-01'].batch!;
    older.quantity = 2;
    wh.slots['A-1-05'].batch = {
      ...older,
      batchId: 'fresh',
      receivedDay: 2,
      remainingDays: 30,
      quantity: 4,
    };
    freezeDeep(state);
    const partial = [{ slotId: 'A-1-05', quantity: 3 }] as const;
    expect(previewOutbound(state, batch(orderIds, partial), 'draft')).toMatchObject({
      complete: false,
      revenue: 42,
      sortingFee: 12,
    });
    expect(compareBatchPicking(state, orderIds, partial)).toBeNull();
    const recommended = recommendBatchFifoPicks(state, wh.orders);
    expect(recommended).toEqual([
      { slotId: 'A-2-01', quantity: 2 },
      { slotId: 'A-1-05', quantity: 2 },
    ]);
    const manual = [{ slotId: 'A-1-05', quantity: 4 }] as const;
    expect(previewOutbound(state, batch(orderIds, recommended))).toMatchObject({
      revenue: 67,
      fifoViolations: [],
      tripSteps: 16,
    });
    expect(compareBatchPicking(state, orderIds, manual)).toMatchObject({
      soloSteps: 4 + 14 + 14,
      batchSteps: 14,
      batchTotalFee: 26,
      savedFee: 6,
    });
    const result = dispatchAction(state, batch(orderIds, manual));
    if (!result.ok) throw new Error(result.error.message);
    expect(result.events.filter((e) => e.type === 'FIFO_VIOLATION')).toEqual([
      { type: 'FIFO_VIOLATION', skuId: 'drink' },
    ]);
    expect(player(result.nextState).dailyActivity.fifoViolations).toBe(1);
    orderIds.pop();
    expect(result.nextState.actionLog[0]!.action.payload).toMatchObject({
      orderIds: ['rush-third', ...ids],
    });
  });

  it('原样拒绝非法单号、状态及拣货清单，失败后库存、订单与流水不变', () => {
    const state = pair('milk');
    const pick = { slotId: 'B-1-01', quantity: 2 } as const;
    for (const badIds of [[], ['first'], [...ids, '3', '4'], ['first', 'first']]) {
      rejected(state, batch(badIds, [pick]), 'ERR_INVALID_BATCH');
    }
    rejected(state, batch(['missing', 'first'], [pick]), 'ERR_ORDER_NOT_FOUND');
    rejected(step(state, batch(ids, [pick])), batch(ids, [pick]), 'ERR_ORDER_NOT_OPEN');
    for (const [picks, code] of [
      [[], 'ERR_EMPTY_PICKS'],
      [[pick, pick], 'ERR_DUPLICATE_SLOT'],
      [[{ ...pick, quantity: -1 }], 'ERR_INVALID_QUANTITY'],
      [[{ ...pick, quantity: 7 }], 'ERR_INSUFFICIENT_STOCK'],
      [[{ ...pick, quantity: 1 }], 'ERR_ORDER_MISMATCH'],
      [[{ ...pick, quantity: 3 }], 'ERR_ORDER_MISMATCH'],
      [[{ slotId: 'A-2-01', quantity: 2 }], 'ERR_ORDER_MISMATCH'],
    ] as const) {
      rejected(state, batch(ids, picks), code);
      expect(compareBatchPicking(state, ids, picks)).toBeNull();
    }
    expect(previewOutbound(state, batch(ids, [{ ...pick, quantity: 3 }]), 'draft')).toMatchObject({
      ok: false,
      error: { code: 'ERR_ORDER_MISMATCH' },
    });
  });
});
