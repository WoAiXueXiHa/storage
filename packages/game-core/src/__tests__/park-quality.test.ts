import { describe, expect, it } from 'vitest';
import { createParkState, dispatchAction, randomInt, type InspectionMode } from '../index.js';
import { command, freezeDeep, player, rejected, step } from './helpers.js';
import { order, pass, settle, sleep, yard } from './park-fixtures.js';

const batchId = 'player-initial-snack';
const inspect = (mode: InspectionMode) =>
  ({ type: 'INSPECT_BATCH', payload: { batchId, mode } }) as const;
function risky(sampleDetects: boolean) {
  const state = yard('reciprocal');
  state.park.lotQuality[batchId] = {
    tag: 'bumpy',
    inspected: false,
    hiddenDefects: 3,
    sampleDetects,
  };
  return state;
}

describe('独立早班运单', () => {
  it.each([
    // 首日预报和次晨预报各占一次抽样，随后才抽第一个到货批次。
    [112, 'clean', 0, false],
    [15, 'clean', 0, true],
    [166, 'bumpy', 5, true],
    [11, 'bumpy', 1, true],
    [161, 'damp', 3, true],
    [288, 'damp', 1, false],
    [446, 'bumpy', 4, true], // 雨天 74
    [59, 'damp', 5, true], // 雨天 75
  ] as const)('seed %i 的次日首批运单', (seed, tag, hiddenDefects, sampleDetects) => {
    const start = createParkState(seed);
    const cursor = randomInt(((seed >>> 0) ^ 0x9e3779b9) >>> 0, 0, 99).rngState;
    expect(start.park.envRngState).toBe(cursor);
    expect(Object.keys(start.park.lotQuality)).toHaveLength(10);
    for (const q of Object.values(start.park.lotQuality))
      expect(q).toEqual({ tag: 'clean', hiddenDefects: 0, sampleDetects: false, inspected: false });
    const evening = step(step(start, pass), settle);
    const ordered = step(evening, {
      type: 'BUY_STANDARD',
      payload: { skuId: 'drink', quantity: 20 },
    });
    expect(ordered.park!.envRngState).toBe(cursor);
    const tomorrow = step(ordered, sleep);
    const batch = player(tomorrow).staging.find((b) => b.receivedDay === 2)!;
    expect(tomorrow.park!.lotQuality[batch.batchId]).toEqual({
      tag,
      hiddenDefects,
      sampleDetects,
      inspected: false,
    });
    const control = step(evening, sleep);
    expect(tomorrow.rngState).toBe(control.rngState);
    expect(tomorrow.park!.marketRngState).toBe(control.park!.marketRngState);
  });
  it('一件风险货无次品，应急现货是已检清洁批次', () => {
    const s = step(createParkState(166), pass);
    const spot = step(s, { type: 'BUY_SPOT', payload: { skuId: 'milk', quantity: 2 } });
    const id = player(spot).staging.at(-1)!.batchId;
    expect(spot.park!.lotQuality[id]).toEqual({
      tag: 'clean',
      hiddenDefects: 0,
      sampleDetects: false,
      inspected: true,
    });
    expect(spot.park!.envRngState).toBe(s.park!.envRngState);
    const next = step(
      step(step(spot, settle), { type: 'BUY_STANDARD', payload: { skuId: 'drink', quantity: 1 } }),
      sleep,
    );
    expect(next.park!.lotQuality[player(next).staging.at(-1)!.batchId]).toMatchObject({
      tag: 'bumpy',
      hiddenDefects: 0,
    });
  });
});

describe('入库检验与客户索赔', () => {
  it.each([
    ['full', false, 10],
    ['sample', true, 4],
  ] as const)('%s 检出后按原价退款并向上取整补偿', (mode, detects, fee) => {
    const state = risky(detects);
    freezeDeep(state);
    const result = dispatchAction(state, command(state, inspect(mode)));
    if (!result.ok) throw Error(result.error.message);
    expect(result.parkEvents).toEqual([
      { type: 'BATCH_INSPECTED', batchId, mode, defectsFound: 3, refund: 75, bonus: 19 },
    ]);
    const next = result.nextState;
    expect(player(next).cash).toBe(2000 + 94 - fee);
    expect(player(next).staging[0]!.quantity).toBe(5);
    expect(next.park!.activity.player).toMatchObject({
      inspectionSpend: fee,
      supplierCompensation: 94,
    });
    expect(next.park!.lotQuality[batchId]).toMatchObject({ hiddenDefects: 0, inspected: true });
    rejected(next, inspect('full'), 'ERR_ALREADY_INSPECTED');
  });
  it('全批剔除后清空月台批次', () => {
    const s = risky(false);
    player(s).staging[0]!.quantity = 3;
    expect(player(step(s, inspect('full'))).staging.some((b) => b.batchId === batchId)).toBe(false);
  });
  it('抽检漏检后部分上架按比例分摊，货架与月台混合发运分别向上取整，再扣客户索赔', () => {
    let s = step(risky(false), inspect('sample'));
    expect(player(s).cash).toBe(1996);
    expect(s.park!.lotQuality[batchId]).toMatchObject({ hiddenDefects: 3, inspected: true });
    rejected(s, inspect('full'), 'ERR_ALREADY_INSPECTED');
    s = step(s, { type: 'PUTAWAY', payload: { batchId, slotId: 'A-2-02', quantity: 4 } });
    const shelfId = player(s).slots['A-2-02'].batch!.batchId;
    expect(s.park!.lotQuality[shelfId]).toEqual({
      tag: 'bumpy',
      sampleDetects: false,
      inspected: true,
      hiddenDefects: 2,
    });
    expect(s.park!.lotQuality[batchId]!.hiddenDefects).toBe(1);
    s = step(s, pass);
    player(s).orders = [
      order('a', 'snack', 2),
      { ...order('b', 'snack', 1), items: [{ skuId: 'snack', quantity: 1, unitPrice: 40 }] },
    ];
    player(s).cash = 0;
    const next = step(s, {
      type: 'FULFILL_BATCH_ORDERS',
      payload: {
        orderIds: ['a', 'b'],
        picks: [{ slotId: 'A-2-02', quantity: 1 }],
        stagingPicks: [{ batchId, quantity: 2 }],
      },
    });
    // 2 defects, weighted price (2 × 25 + 40) / 3 = 30; fees 4 + 6 + 3.
    expect(next.park!.activity.player).toMatchObject({
      qualityPenalties: 150,
      crossDockBatches: 1,
      pickedUnits: 3,
    });
    expect(next.park!.lotQuality[shelfId]!.hiddenDefects).toBe(1);
    expect(next.park!.lotQuality[batchId]!.hiddenDefects).toBe(0);
    expect(player(next).cash).toBe(90 - 13 - 150);
  });
  it('免检直发也结算按单索赔', () => {
    const s = step(risky(false), pass);
    player(s).orders = [order('solo', 'snack', 2)];
    const next = step(s, {
      type: 'FULFILL_ORDER',
      payload: { orderId: 'solo', picks: [], stagingPicks: [{ batchId, quantity: 2 }] },
    });
    expect(next.park!.activity.player.qualityPenalties).toBe(63);
    expect(next.park!.fleets.player.usedWorkloadSlots).toBe(1);
  });
  it('非法模式、非暂存批次、现金不足和错误时段均原子拒绝', () => {
    const s = risky(false);
    rejected(s, inspect('x' as InspectionMode), 'ERR_INVALID_INSPECTION_MODE');
    rejected(
      s,
      { type: 'INSPECT_BATCH', payload: { batchId: 'player-initial-milk', mode: 'full' } },
      'ERR_BATCH_NOT_FOUND',
    );
    player(s).cash = 3;
    rejected(s, inspect('sample'), 'ERR_INSUFFICIENT_CASH');
    rejected(step(s, { type: 'ENTER_BIDDING', payload: {} }), inspect('full'), 'ERR_WRONG_PHASE');
    rejected(step(step(s, pass), settle), inspect('full'), 'ERR_WRONG_PHASE');
  });
});

describe('邻仓交易的次品和信任', () => {
  it.each(['sell_expiring', 'respond_request'] as const)(
    '%s 转移次品，林叔额外减 25 信任',
    (topic) => {
      const s = step(yard('reciprocal'), pass);
      const milk = player(s).slots['B-1-01'].batch!;
      milk.remainingDays = 1;
      s.park!.lotQuality[milk.batchId]!.hiddenDefects = 3;
      s.park!.neighbor.activeRequest = { topic: 'buy_stock', skuId: 'milk', quantity: 2 };
      const next =
        topic === 'sell_expiring'
          ? step(s, {
              type: 'NEGOTIATE_NEIGHBOR',
              payload: { topic, slotId: 'B-1-01', quantity: 2, askUnitPrice: 1 },
            })
          : step(s, {
              type: 'RESPOND_NEIGHBOR_REQUEST',
              payload: { accept: true, askPrice: 2, picks: [{ slotId: 'B-1-01', quantity: 2 }] },
            });
      expect(next.park!.neighbor.trust).toBe((topic === 'sell_expiring' ? 18 : 25) - 25);
      const received = next.warehouses['rival-b']!.staging.at(-1)!;
      expect(next.park!.lotQuality[received.batchId]!.hiddenDefects).toBe(1);
      expect(next.park!.lotQuality[milk.batchId]!.hiddenDefects).toBe(2);
    },
  );
});
