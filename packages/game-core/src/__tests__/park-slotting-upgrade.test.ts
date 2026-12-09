import { describe, expect, it } from 'vitest';
import {
  analyzeEiqSlotting,
  createParkState,
  createInitialState,
  compareBatchPicking,
  dispatchAction,
  previewOutbound,
  previewPutaway,
  SKU_IDS,
  slotEffectiveCapacity,
  type FacilityUpgradeId,
  type GameState,
  type SlotId,
} from '../index.js';
import { command, player, step, rejected } from './helpers.js';
import { yard, pass, settle, sleep, order, quick } from './park-fixtures.js';

const move = (fromSlotId: SlotId, toSlotId: SlotId, quantity: number) =>
  ({ type: 'RELOCATE_SLOT', payload: { fromSlotId, toSlotId, quantity } }) as const;
const upgrade = (facilityId: FacilityUpgradeId) =>
  ({ type: 'UPGRADE_FACILITY', payload: { facilityId } }) as const;

describe('移库的通道、批次与账本', () => {
  it.each([
    ['A-2-01', 'A-2-02', 0, 2],
    ['A-2-01', 'A-2-03', 1, 2],
    ['A-2-01', 'A-2-06', 2, 2],
    ['A-2-01', 'B-1-02', 5, 5],
    ['A-2-05', 'B-1-06', 5, 5],
    ['A-2-05', 'A-1-01', 7, 7],
    ['C-1-01', 'C-1-05', 2, 4],
  ] as const)('%s → %s：%i 步、%i 元', (from, to, steps, fee) => {
    const s = yard(),
      w = player(s);
    if (from === 'A-2-05') {
      w.slots[from].batch = w.slots['A-2-01'].batch;
      w.slots['A-2-01'].batch = null;
    }
    const next = step(s, move(from, to, 2));
    expect(player(next).dailyActivity).toMatchObject({ totalSteps: steps, putawayFees: fee });
    expect(player(next).cash).toBe(w.cash - fee);
    expect(next.park!.activity.player.handledUnits).toBe(2);
    expect(next.park!.fleets.player.usedWorkloadSlots).toBe(0);
  });
  it('拆分、整移保留次品总量及质检记录，拒绝带次品的任一方合并', () => {
    const s = yard(),
      id = 'player-initial-drink';
    s.park.lotQuality[id]!.hiddenDefects = 3;
    const a = step(s, move('A-2-01', 'A-2-05', 4));
    const split = player(a).slots['A-2-05'].batch!.batchId;
    expect(a.park!.lotQuality[split]).toEqual({ ...s.park.lotQuality[id], hiddenDefects: 1 });
    expect(a.park!.lotQuality[id]!.hiddenDefects).toBe(2);
    const b = step(a, move('A-2-05', 'A-1-06', 4));
    expect(player(b).slots['A-1-06'].batch!.batchId).toBe(split);
    expect(b.park!.lotQuality).toEqual(a.park!.lotQuality);
    b.park!.lotQuality[split]!.hiddenDefects = 0;
    rejected(b, move('A-2-01', 'A-1-06', 1), 'ERR_SLOT_OCCUPIED');
    rejected(b, move('A-1-06', 'A-2-01', 1), 'ERR_SLOT_OCCUPIED');
  });
  it('同质货可部分再整批并入，清除消失批号，保留目标质量记录', () => {
    let s = step(yard(), move('A-2-01', 'A-2-05', 4));
    const split = player(s).slots['A-2-05'].batch!.batchId;
    const original = player(s).slots['A-2-01'].batch!;
    s = step(s, move('A-2-05', 'A-2-01', 1));
    expect(player(s).slots['A-2-01'].batch?.quantity).toBe(7);
    s = step(s, move('A-2-05', 'A-2-01', 3));
    expect(player(s).slots['A-2-01'].batch).toEqual({ ...original, quantity: 10 });
    expect(s.park!.lotQuality[split]).toBeUndefined();
  });
  it('非法移库不扣费、不写日志、不改库存', () => {
    const s = yard(),
      w = player(s);
    rejected(s, move('A-2-01', 'A-2-01', 1), 'ERR_SAME_SLOT');
    rejected(s, move('A-2-01', 'missing' as SlotId, 1), 'ERR_SLOT_NOT_FOUND');
    rejected(s, move('A-2-05', 'A-1-05', 1), 'ERR_INSUFFICIENT_STOCK');
    for (const q of [0, 0.5, 11]) rejected(s, move('A-2-01', 'A-1-01', q), 'ERR_INVALID_QUANTITY');
    rejected(s, move('C-1-01', 'B-1-02', 1), 'ERR_WEIGHT_EXCEEDS_RACK');
    rejected(s, move('A-2-01', 'B-1-01', 1), 'ERR_SLOT_OCCUPIED');
    const target = w.slots['A-2-02'];
    target.batch = { ...w.slots['A-2-01'].batch!, batchId: 'target', quantity: 20 };
    rejected(s, move('A-2-01', target.id, 1), 'ERR_SLOT_CAPACITY_EXCEEDED');
    target.batch.quantity = 1;
    target.batch.unitCost++;
    rejected(s, move('A-2-01', target.id, 1), 'ERR_SLOT_OCCUPIED');
    target.batch.unitCost--;
    target.batch.remainingDays = 1;
    rejected(s, move('A-2-01', target.id, 1), 'ERR_SLOT_OCCUPIED');
    w.cash = 1;
    rejected(s, move('A-2-01', 'A-1-01', 1), 'ERR_INSUFFICIENT_CASH');
    rejected(
      step(s, { type: 'ENTER_BIDDING', payload: {} }),
      move('A-2-01', 'A-1-01', 1),
      'ERR_WRONG_PHASE',
    );
  });
  it('移入相邻冲突格告警，移走后日账仍保留该次操作', () => {
    const s = step(yard(), {
      type: 'PUTAWAY',
      payload: { slotId: 'A-2-02', batchId: 'player-initial-snack', quantity: 8 },
    });
    const r = dispatchAction(s, command(s, move('A-2-02', 'C-1-02', 8)));
    if (!r.ok) throw Error(r.error.message);
    expect(r.events).toContainEqual({
      type: 'WARN_INCOMPATIBLE_ADJACENT',
      slotId: 'C-1-02',
      skuId: 'snack',
    });
    const closed = step(step(step(r.nextState, move('C-1-02', 'A-1-05', 8)), pass), settle);
    expect(closed.park!.ledgers.player[0]!.compatibilityViolations).toBe(1);
  });
});

describe('设施改造', () => {
  it('拆单费用比较与实际发运共用每日雨棚额度', () => {
    const s = step(yard(), upgrade('dock_canopy')),
      w = player(s);
    w.orders = [order('first', 'snack', 1), order('second', 'snack', 3)];
    w.staging.push({ ...w.staging[0]!, batchId: 'second-lot' });
    expect(
      compareBatchPicking(s, ['first', 'second'], [], 'return', [
        { batchId: 'player-initial-snack', quantity: 2 },
        { batchId: 'second-lot', quantity: 2 },
      ]),
    ).toMatchObject({ soloSteps: 0, soloFee: 3, batchTotalFee: 6, savedFee: -3 });
  });
  it('三约束容量按仓、巷道和包装取值，经典单仓保持基础容量', () => {
    const s = step(yard(), upgrade('aisle_tier_A2'));
    expect(SKU_IDS.map((id) => slotEffectiveCapacity(s, 'player', 'A-2-01', id))).toEqual([
      30, 18, 18, 15, 15, 9,
    ]);
    for (const [state, owner, slot] of [
      [s, 'rival-b', 'A-2-01'],
      [s, 'player', 'A-1-01'],
      [createInitialState(2), 'player', 'A-2-01'],
    ] as const)
      expect(slotEffectiveCapacity(state, owner, slot, 'drink')).toBe(20);
    const w = player(s);
    w.staging[0]!.quantity = 19;
    const payload = { slotId: 'A-2-02' as const, batchId: w.staging[0]!.batchId, quantity: 19 };
    expect(previewPutaway(s, payload)).toMatchObject({
      ok: false,
      error: { code: 'ERR_SLOT_CAPACITY_EXCEEDED' },
    });
    const stored = step(s, { type: 'PUTAWAY', payload: { ...payload, quantity: 18 } });
    expect(player(stored).slots[payload.slotId].batch?.quantity).toBe(18);
    expect(player(step(s, quick)).slots[payload.slotId].batch?.quantity).toBe(18);
    expect(
      player(step(stored, move(payload.slotId, 'A-2-05', 18))).slots['A-2-05'].batch?.quantity,
    ).toBe(18);
    rejected(stored, move(payload.slotId, 'A-1-02', 18), 'ERR_SLOT_CAPACITY_EXCEEDED');
  });
  it('拒绝重复、非法设施、暗标与余额不足，晚间购买同步收盘', () => {
    const s = yard(),
      next = step(s, upgrade('aisle_tier_C1'));
    expect(player(next).cash).toBe(1250);
    rejected(next, upgrade('aisle_tier_C1'), 'ERR_ALREADY_UPGRADED');
    rejected(s, upgrade('unknown' as FacilityUpgradeId), 'ERR_INVALID_FACILITY');
    rejected(
      step(s, { type: 'ENTER_BIDDING', payload: {} }),
      upgrade('air_curtain'),
      'ERR_WRONG_PHASE',
    );
    const evening = step(step(s, pass), settle);
    const bought = step(evening, upgrade('air_curtain'));
    expect(bought.park!.ledgers.player.at(-1)!.summary).toMatchObject({
      closingCash: player(evening).cash - 650,
      purchaseSpend: 650,
    });
    player(s).cash = 549;
    rejected(s, upgrade('dock_canopy'), 'ERR_INSUFFICIENT_CASH');
  });
  it('雨棚按全天批数跨单抵扣，次日重置；过夜生鲜减两天，每批五元', () => {
    const start = yard(),
      w = player(start);
    const original = w.staging[0]!;
    w.staging.push({ ...original, batchId: 'snack2' }, { ...original, batchId: 'snack3' });
    w.orders = [order('first', 'snack', 1), order('second', 'snack', 2)];
    let s: GameState = step(step(start, upgrade('dock_canopy')), pass);
    for (const [id, batches, fee] of [
      ['first', [original.batchId], 0],
      ['second', ['snack2', 'snack3'], 3],
    ] as const) {
      const action = command(s, {
        type: 'FULFILL_ORDER',
        payload: {
          orderId: id,
          picks: [],
          stagingPicks: batches.map((batchId) => ({ batchId, quantity: 1 })),
        },
      });
      if (action.type !== 'FULFILL_ORDER') throw Error();
      expect(previewOutbound(s, action)).toMatchObject({
        ok: true,
        fee,
        crossDockFee: fee,
        tripSteps: 0,
      });
      s = step(s, action);
    }
    expect(s.park!.activity.player.crossDockBatches).toBe(3);
    expect(player(s).dailyActivity.pickingFees).toBe(3);
    s = step(s, settle);
    expect(player(s).summaries[0]!.stagingFees).toBe(20);
    expect(player(s).staging.find((b) => b.skuId === 'cherry')!.remainingDays).toBe(2);
    expect(step(s, sleep).park!.activity.player.crossDockBatches).toBe(0);
  });
  it.each([
    ['sunny', 58, 52],
    ['sunny', 95, 62],
    ['rainy', 80, 62],
    ['cloudy', 60, 61],
    ['rainy', 62, 62],
  ] as const)('风帘 %s · %i%% → %i%%，每个占用冷藏格耗电六元', (weather, current, expected) => {
    const s = yard();
    s.park.weather = weather;
    s.park.humidity.player = current;
    const next = step(step(step(s, upgrade('air_curtain')), pass), settle);
    expect(next.park!.humidity.player).toBe(expected);
    expect(player(next).summaries[0]!.chilledFees).toBe(6);
  });
});

it('近七日全状态订单和中标急单：IK/IQ 排序、EQ/EN 与两种错配', () => {
  const s = yard(),
    w = player(s);
  s.day = 8;
  w.orders = [
    order('too-old', 'oil', 100, 1),
    { ...order('rush-2', 'milk', 4, 2), status: 'fulfilled' },
    {
      ...order('old', 'milk', 3, 7),
      status: 'expired',
      items: [
        { skuId: 'milk', quantity: 3, unitPrice: 5 },
        { skuId: 'drink', quantity: 8, unitPrice: 2 },
      ],
    },
    order('fresh', 'snack', 6, 8),
  ];
  const deep = step(s, move('B-1-01', 'B-1-06', 6));
  const a = analyzeEiqSlotting(deep);
  expect(a.orderCount).toBe(3);
  expect(a.eq).toBe(7);
  expect(a.en).toBe(4 / 3);
  expect(a.rows.map((r) => [r.skuId, r.ik, r.iq, r.grade])).toEqual([
    ['milk', 2, 7, 'A'],
    ['drink', 1, 8, 'A'],
    ['snack', 1, 6, 'B'],
    ['cherry', 0, 0, 'B'],
    ['oil', 0, 0, 'C'],
    ['appliance', 0, 0, 'C'],
  ]);
  expect(a.misplacedSlots).toEqual(
    expect.arrayContaining([
      { slotId: 'B-1-06', skuId: 'milk', reason: 'fast-deep', candidates: ['B-1-01', 'B-1-02'] },
      { slotId: 'C-1-01', skuId: 'oil', reason: 'slow-front', candidates: [] },
    ]),
  );
  expect(analyzeEiqSlotting(deep, 1).orderCount).toBe(1);
  expect(analyzeEiqSlotting(yard())).toMatchObject({ eq: 0, en: 0, orderCount: 0 });
});

it('一元急单拆价两行：IK 加一、IQ 加五，按 SKU 合并前后储位分析相同', () => {
  const state = createParkState(42),
    before = analyzeEiqSlotting(state).rows.find((r) => r.skuId === 'snack')!;
  const won = step(state, {
    type: 'SUBMIT_RUSH_BID',
    payload: { pass: false, goodsBid: 1, serviceBid: 0 },
  });
  const rush = player(won).orders.find((o) => o.id.startsWith('rush-'))!;
  expect(rush.items.reduce((n, l) => n + l.unitPrice * l.quantity, 0)).toBe(1);
  expect(rush.items.filter((l) => l.skuId === 'snack')).toEqual([
    { skuId: 'snack', quantity: 4, unitPrice: 0 },
    { skuId: 'snack', quantity: 1, unitPrice: 1 },
  ]);
  const split = analyzeEiqSlotting(won);
  expect(split.rows.find((r) => r.skuId === 'snack')).toMatchObject({
    ik: before.ik + 1,
    iq: before.iq + 5,
  });
  const merged = JSON.parse(JSON.stringify(won)) as typeof won;
  player(merged).orders.find((o) => o.id === rush.id)!.items = [
    ...rush.items.filter((l) => l.skuId !== 'snack'),
    { skuId: 'snack', quantity: 5, unitPrice: 1 },
  ];
  expect(analyzeEiqSlotting(merged)).toEqual(split);
});
