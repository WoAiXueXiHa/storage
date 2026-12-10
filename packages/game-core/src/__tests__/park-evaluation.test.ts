import { describe, it, expect } from 'vitest';
import {
  calculateNetWorth,
  calculateOrderWorkload,
  createParkState,
  evaluatePerformance,
  reportNetWorth,
  summarizeTripCompliance,
  generateParkDay,
  marketSaleTrends,
  previewOutbound,
  recommendFifoPicks,
  replayParkActions,
  runBaselineAgent,
  SKUS,
} from '../index.js';
import { freezeDeep, player, step } from './helpers.js';
import { dispatchYard, order, pass, settle, sleep } from './park-fixtures.js';

describe('行情与周内波峰', () => {
  it('第 6、7 天及次周周末同时放大批量与大单占比，前七天无当日小家电', () => {
    let peakLarge = 0,
      peakCount = 0,
      weekdayLarge = 0,
      weekdayCount = 0;
    for (let seed = 1; seed <= 25; seed++) {
      let cursor = seed;
      for (let day = 1; day <= 14; day++) {
        const generated = generateParkDay(day, cursor);
        cursor = generated.marketRngState;
        const peak = [6, 7, 13, 14].includes(day);
        for (const orders of Object.values(generated.orders)) {
          expect(orders.length).toBeGreaterThanOrEqual(peak ? 3 : 2);
          expect(orders.length).toBeLessThanOrEqual(peak ? 4 : 3);
          for (const o of orders) {
            const large = Number(calculateOrderWorkload(o.items, false) === 2);
            if (peak) {
              peakLarge += large;
              peakCount++;
            } else {
              weekdayLarge += large;
              weekdayCount++;
            }
            expect(new Set(o.items.map((l) => l.skuId)).size).toBe(o.items.length);
            for (const l of o.items) {
              const heavy = SKUS[l.skuId].storageClass === 'heavy';
              expect(l.quantity).toBeGreaterThanOrEqual(heavy ? 2 : 4);
              expect(l.quantity).toBeLessThanOrEqual(heavy ? 4 : 8);
              if (day <= 7 && o.dueDay === day) expect(l.skuId).not.toBe('appliance');
            }
          }
        }
        const rush = generated.rushOrder;
        expect(rush.ceilingPrice).toBe(
          Math.round(
            rush.items.reduce((n, i) => n + i.quantity * SKUS[i.skuId].baseOrderPrice, 0) * 1.28,
          ) + 60,
        );
        expect(rush.items.length).toBeGreaterThanOrEqual(peak ? 2 : 1);
        expect(rush.items.length).toBeLessThanOrEqual(2);
        if (day <= 7) expect(rush.items.every((i) => i.skuId !== 'appliance')).toBe(true);
      }
    }
    expect(peakLarge / peakCount).toBeGreaterThan(weekdayLarge / weekdayCount);
  });
  it('独立行情游标使采购与收购趋势在次晨兑现', () => {
    const s = createParkState(45),
      sale = marketSaleTrends(s);
    const next = step(step(step(s, pass), settle), sleep);
    for (const id of Object.keys(s.market) as (keyof typeof s.market)[]) {
      const trend = (a: number, b: number) => (b > a ? 'up' : b < a ? 'down' : 'flat');
      expect(sale[id]).toBe(trend(s.market[id].marketPrice, next.market[id].marketPrice));
      expect(s.market[id].trend).toBe(
        trend(s.market[id].purchasePrice, next.market[id].purchasePrice),
      );
    }
  });
});
describe('拣选与安全指标', () => {
  it('无保质期库存按收货日优先；货不足时只推荐实际余量', () => {
    const s = dispatchYard(),
      w = player(s);
    const batch = {
      ...w.slots['C-1-01'].batch!,
      skuId: 'appliance' as const,
      remainingDays: null,
      quantity: 2,
    };
    w.slots['C-1-02'].batch = { ...batch, batchId: 'later', receivedDay: 1 };
    w.slots['C-1-03'].batch = { ...batch, batchId: 'earlier', receivedDay: 0 };
    const target = order('heavy', 'appliance', 3);
    w.orders = [target];
    const picks = recommendFifoPicks(s, target);
    expect(picks).toEqual([
      { slotId: 'C-1-03', quantity: 2 },
      { slotId: 'C-1-02', quantity: 1 },
    ]);
    expect(
      player(step(s, { type: 'FULFILL_ORDER', payload: { orderId: target.id, picks } }))
        .dailyActivity.fifoViolations,
    ).toBe(0);
    expect(
      recommendFifoPicks(s, order('short', 'appliance', 8)).reduce((n, p) => n + p.quantity, 0),
    ).toBe(4);
  });
  it('推荐先按保质期再按到货日，覆盖同 SKU 多行且无 FIFO 违规', () => {
    const s = dispatchYard(),
      w = player(s),
      milk = w.slots['B-1-01'].batch!;
    w.slots['B-1-02'].batch = { ...milk, batchId: 'older', quantity: 2, receivedDay: 0 };
    w.slots['B-1-03'].batch = { ...milk, batchId: 'soon', quantity: 1, remainingDays: 1 };
    const target = order('milk', 'milk', 3);
    target.items.push({ skuId: 'milk', quantity: 1, unitPrice: 26 });
    w.orders = [target];
    freezeDeep(s);
    const picks = recommendFifoPicks(s, target);
    expect(picks).toEqual([
      { slotId: 'B-1-03', quantity: 1 },
      { slotId: 'B-1-02', quantity: 2 },
      { slotId: 'B-1-01', quantity: 1 },
    ]);
    const ship = {
      type: 'FULFILL_ORDER',
      actionId: 'ship',
      payload: { orderId: target.id, picks },
    } as const;
    expect(previewOutbound(s, ship)).toMatchObject({ fifoViolations: [] });
    expect(player(step(s, ship)).dailyActivity.fifoViolations).toBe(0);
  });
  it('晚账记录错温、月台滞留与损耗，翌日保留历史并清零活动计数', () => {
    let s = dispatchYard();
    const w = player(s),
      cherry = w.staging.find((b) => b.skuId === 'cherry')!;
    s = step(s, {
      type: 'PUTAWAY',
      payload: { batchId: cherry.batchId, slotId: 'A-2-02', quantity: 3 },
    });
    s = step(s, { type: 'BUY_SPOT', payload: { skuId: 'milk', quantity: 2 } });
    s = step(s, settle);
    const daily = s.park!.ledgers.player[0]!;
    expect(daily).toMatchObject({
      temperatureViolations: 1,
      stagingBatches: 3,
      spotSpend: s.market.milk.spotPrice * 2,
      summary: { stagingFees: 30, expiredUnits: 2 },
    });
    expect(player(s).slots['A-2-02'].batch!.remainingDays).toBe(1);
    s = step(s, sleep);
    expect(s.park!.activity.player.temperatureViolations).toBe(0);
    expect(s.park!.ledgers.player[0]).toEqual(daily);
  });
});
describe('双季评估与基准重放', () => {
  it('按批次进价合计后取整，临期折价、月台零残值，在途计 95%', () => {
    const s = dispatchYard(),
      w = player(s);
    w.slots['B-1-01'].batch!.remainingDays = 1;
    w.inTransit = [
      { id: 'road', skuId: 'drink', quantity: 3, unitCost: 11, orderedDay: 1, arrivalDay: 2 },
    ];
    // 健康 10×10+4×60；临期 6×18；在途 3×11；月台零食及车厘子均不计值。
    expect(calculateNetWorth(w)).toBe(2000 + Math.round(340 * 0.85 + 108 * 0.3 + 33 * 0.95));
    const before = calculateNetWorth(w);
    s.market.drink.marketPrice = 8;
    const sold = player(
      step(s, { type: 'SELL_TO_MARKET', payload: { picks: [{ slotId: 'A-2-01', quantity: 10 }] } }),
    );
    expect(sold.cash).toBe(w.cash + 76);
    expect(calculateNetWorth(sold)).toBe(before - 9);
  });
  it('14 / 28 天出成绩，42 天滚动至最近双季；按五维权重和同种子净资产评分', () => {
    const state = runBaselineAgent(13, { personality: 'reciprocal' }, 42);
    const { reports, ledgers } = state.park!;
    expect(reports.map((r) => [r.fromDay, r.throughDay])).toEqual([
      [1, 14],
      [1, 28],
      [15, 42],
    ]);
    const report = reports[2]!,
      scores = report.scores;
    expect(Object.keys(scores)).toHaveLength(5);
    expect(report.openingNetWorth).toBe(ledgers.player[13]!.netWorth);
    expect(report.closingNetWorth).toBe(ledgers.player[41]!.netWorth);
    expect(report.baselineNetWorth).toBe(report.closingNetWorth);
    expect(report.baselineNetWorth).toBeLessThan(0);
    expect(report.relativeToBaseline).toBeNull();
    const selected = ledgers.player.slice(-28);
    const due = selected.reduce((n, d) => n + d.dueOrders, 0),
      done = selected.reduce((n, d) => n + d.fulfilledDueOrders, 0);
    expect(scores.service).toBe(Math.round((100 * done) / due));
    expect(report.totalScore).toBeCloseTo(
      0.35 * scores.profitability +
        0.2 * scores.service +
        0.15 * (scores.efficiency + scores.inventory + scores.coordination),
    );
    expect(evaluatePerformance(state)).toEqual(report);
    expect(ledgers['rival-b']).toHaveLength(42);
    expect(state.warehouses['rival-b']!.summaries).toHaveLength(42);
  });
  it.each([
    [0, 4, 22], // 次日白天截止，基准只需复现第一天的旧价打烊。
    [2, 7, 24], // 次日晚间保存两笔，基准同晚也按旧价订两笔。
    [8, 13, 26], // 玩家已订八笔，基准只需订四笔。B 的打烊仍按新价。
  ])(
    '第 14 天按玩家分界所在营业日重建基准：次日晚间 %i 笔旧单',
    (orders, playerCutoff, baselineCutoff) => {
      const options = { legacyPurchasePricingThroughSeq: playerCutoff };
      let state: ReturnType<typeof step> = createParkState(3, options);
      for (let day = 1; day <= 14; day++) {
        state = step(step(state, pass), settle);
        if (day === 2) {
          for (let i = 0; i < orders; i++)
            state = step(state, { type: 'BUY_STANDARD', payload: { skuId: 'drink', quantity: 1 } });
        }
        state = step(state, sleep);
      }
      // 基准第 1 天 14 条命令。第 2 天 seq 22 结账，23~26 订货，27 打烊。
      const baseline = runBaselineAgent(3, { legacyPurchasePricingThroughSeq: baselineCutoff }, 14);
      expect(baseline.actionLog.slice(21, 27).map((e) => e.action.type)).toEqual([
        'SETTLE_EVENING',
        ...Array(4).fill('BUY_STANDARD'),
        'SLEEP_NEXT_DAY',
      ]);
      expect(state.park!.reports[0]).toMatchObject({
        fromDay: 1,
        throughDay: 14,
        baselineNetWorth: baseline.park!.ledgers.player[13]!.netWorth,
      });
    },
  );
  it('同 Seed 28 天的完整命令流可重放，两个仓、记忆、快照与评分逐项一致', () => {
    const options = { personality: 'opportunistic' } as const;
    const state = runBaselineAgent(23, options);
    expect(runBaselineAgent(23, options)).toStrictEqual(state);
    const replay = replayParkActions(
      23,
      options,
      state.actionLog.map((e) => e.action),
    );
    expect(replay.ok).toBe(true);
    if (replay.ok) expect(replay.nextState).toStrictEqual(state);
    expect(runBaselineAgent(24, options, 2).market).not.toEqual(
      runBaselineAgent(23, options, 2).market,
    );
  });
});

it('按期初绝对值说明净资产变化，负或零基准只比较差额', () => {
  const result = reportNetWorth({
    openingNetWorth: -3762,
    closingNetWorth: -15686,
    baselineNetWorth: -12393,
  });
  expect(result).toMatchObject({ change: -11924, baselineDifference: -3293, baselineRatio: null });
  expect(result.relativeChange).toBeCloseTo(-3.16959, 4);
  expect(
    reportNetWorth({ openingNetWorth: -100, closingNetWorth: -50, baselineNetWorth: 0 })
      .relativeChange,
  ).toBe(0.5);
  expect(
    reportNetWorth({ openingNetWorth: 100, closingNetWorth: 50, baselineNetWorth: 25 }),
  ).toMatchObject({ relativeChange: -0.5, baselineRatio: 2 });
  expect(
    reportNetWorth({ openingNetWorth: 0, closingNetWorth: 3, baselineNetWorth: 0 }).relativeChange,
  ).toBeNull();
});
it('一趟三个 SKU 违规只扣一趟，混合期按覆盖日取样', () => {
  let s = dispatchYard();
  const w = player(s);
  const slots = ['A-2-01', 'B-1-01', 'C-1-01'] as const;
  for (const id of slots) {
    const b = w.slots[id].batch!;
    const dup = ({ 'A-2-01': 'A-2-02', 'B-1-01': 'B-1-02', 'C-1-01': 'C-1-02' } as const)[id];
    w.slots[dup]!.batch = { ...b, batchId: 'earlier-' + id, receivedDay: b.receivedDay - 1 };
  }
  s = step(s, {
    type: 'SELL_TO_MARKET',
    payload: { picks: slots.map((slotId) => ({ slotId, quantity: 1 })) },
  });
  for (let i = 0; i < 2; i++)
    s = step(s, {
      type: 'SELL_TO_MARKET',
      payload: { picks: [{ slotId: 'B-1-02', quantity: 1 }] },
    });
  s = step(s, settle);
  const day = s.park!.ledgers.player[0]!;
  expect(day.summary.fifoViolations).toBe(3);
  expect(summarizeTripCompliance([day, { pickingTrips: 12 }])).toEqual({
    coveredDays: 1,
    trips: 3,
    violatingTrips: 1,
    rate: 2 / 3,
  });
  expect(summarizeTripCompliance([{ pickingTrips: 0, violatingTrips: 0 }]).rate).toBeNull();
});
