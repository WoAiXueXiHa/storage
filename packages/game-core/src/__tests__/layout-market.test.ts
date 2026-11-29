import { describe, expect, it } from 'vitest';
import {
  DOCK,
  LAYOUT,
  SKUS,
  SKU_IDS,
  calculateSingleWaySteps,
  calculateTripPath,
  calculateTripSteps,
  createInitialState,
  generateDay,
  marketSaleTrends,
} from '../index.js';
import { player } from './helpers.js';

describe('货位布局和折返步数', () => {
  const slots = player(createInitialState(42)).slots;

  it('按通道、纵深、左右侧编码全部 24 个货位', () => {
    expect(DOCK).toEqual({ x: 4, y: 0 });
    expect(LAYOUT).toHaveLength(24);
    expect(new Set(LAYOUT.map((s) => s.id)).size).toBe(24);
    const aisles = [
      ['A-1', 1, 'ambient'],
      ['A-2', 4, 'ambient'],
      ['B-1', 7, 'chilled'],
      ['C-1', 10, 'heavy'],
    ] as const;
    for (const [prefix, x, rack] of aisles) {
      for (const n of [1, 2, 3, 4, 5, 6] as const) {
        const y = 2 + Math.floor((n - 1) / 2);
        expect(slots[`${prefix}-0${n}`]).toMatchObject({
          accessX: x,
          accessY: y,
          x: n % 2 ? x - 1 : x + 1,
          y,
          rackType: rack,
        });
      }
    }
  });

  it('单格单程、往返与同通道双格手算一致', () => {
    expect(calculateSingleWaySteps(slots['A-2-01'])).toBe(2);
    expect(calculateSingleWaySteps(slots['B-1-01'])).toBe(5);
    expect(calculateSingleWaySteps(slots['C-1-06'])).toBe(10);
    for (const slot of LAYOUT)
      expect(calculateTripSteps([slot])).toBe(2 * calculateSingleWaySteps(slot));
    expect(calculateTripSteps([slots['A-2-01'], slots['A-2-06']])).toBe(8);
    expect(calculateTripSteps([slots['A-2-01'], slots['A-2-02']])).toBe(4);
  });

  it('跨通道 20 步，折线从月台出发并沿前横通道返回', () => {
    const targets = [slots['B-1-03'], slots['A-1-01']];
    expect(calculateTripSteps(targets)).toBe(20);
    const path = calculateTripPath(targets);
    expect(path.map(({ x, y }) => [x, y])).toEqual([
      [4, 0],
      [4, 1],
      [1, 1],
      [1, 2],
      [1, 1],
      [7, 1],
      [7, 3],
      [7, 1],
      [4, 1],
      [4, 0],
    ]);
    expect(calculateTripPath([...targets].reverse())).toEqual(path);
    expect(() => calculateTripSteps([])).toThrow(RangeError);
  });
});

describe('开局与每日行情', () => {
  it('首日三单固定，底货覆盖三个区域和月台', () => {
    const state = createInitialState(9);
    const wh = player(state);
    expect(Object.keys(state.warehouses)).toEqual(['player']);
    expect([state.day, state.version, wh.cash]).toEqual([1, 0, 1500]);
    expect(wh.orders).toHaveLength(3);
    expect(wh.orders).toStrictEqual(player(createInitialState(91)).orders);
    expect(wh.slots['A-2-01'].batch).toMatchObject({
      skuId: 'drink',
      quantity: 10,
      remainingDays: 28,
    });
    expect(wh.slots['B-1-01'].batch).toMatchObject({
      skuId: 'milk',
      quantity: 6,
      remainingDays: 2,
    });
    expect(wh.slots['C-1-01'].batch).toMatchObject({
      skuId: 'oil',
      quantity: 4,
      remainingDays: 28,
    });
    expect(wh.staging.map((b) => [b.skuId, b.quantity])).toEqual([
      ['snack', 8],
      ['cherry', 6],
    ]);
    expect(wh.inTransit).toEqual([]);
  });

  it('每天报价使用 80%～125% 系数取整，趋势兑现为次日实际进价', () => {
    let current = generateDay(1, 123);
    const appliancePrices = new Set<number>();
    for (let day = 2; day <= 256; day++) {
      const next = generateDay(day, current.rngState);
      const saleTrends = marketSaleTrends(current);
      expect(Object.keys(next.market).sort()).toEqual([...SKU_IDS].sort());
      for (const sku of SKU_IDS) {
        const quote = next.market[sku];
        for (const [price, base] of [
          [quote.purchasePrice, SKUS[sku].basePurchasePrice],
          [quote.marketPrice, SKUS[sku].baseMarketPrice],
        ] as const) {
          expect(Number.isInteger(price)).toBe(true);
          expect(price).toBeGreaterThanOrEqual(Math.max(1, Math.round((base * 80) / 100)));
          expect(price).toBeLessThanOrEqual(Math.max(1, Math.round((base * 125) / 100)));
        }
        expect(quote.spotPrice).toBe(Math.ceil((quote.purchasePrice * 135) / 100));
        const change = quote.purchasePrice - current.market[sku].purchasePrice;
        expect(current.market[sku].trend).toBe(change > 0 ? 'up' : change < 0 ? 'down' : 'flat');
        const saleChange = next.market[sku].marketPrice - current.market[sku].marketPrice;
        expect(saleTrends[sku]).toBe(saleChange > 0 ? 'up' : saleChange < 0 ? 'down' : 'flat');
      }
      appliancePrices.add(next.market.appliance.purchasePrice);
      current = next;
    }
    expect(Math.min(...appliancePrices)).toBe(112);
    expect(Math.max(...appliancePrices)).toBe(175);
    expect(SKUS.appliance.shelfLifeDays).toBeNull();
    expect(generateDay(1, 123)).not.toEqual(generateDay(1, 124));
  });

  it('每日急单、普通单共 2～4 张，含组合单，前七天急单排除小家电', () => {
    const sizes = new Set<number>();
    let earlyRegularAppliance = false;
    let dayEightUrgentAppliance = false;
    for (let seed = 0; seed < 16; seed++) {
      let cursor = seed;
      for (let day = 1; day <= 8; day++) {
        const { orders, rngState } = generateDay(day, cursor);
        cursor = rngState;
        expect(orders.length).toBeGreaterThanOrEqual(2);
        expect(orders.length).toBeLessThanOrEqual(4);
        expect(new Set(orders.map((o) => o.dueDay))).toEqual(new Set([day, day + 1]));
        expect(orders.every((o) => o.status === 'open' && o.createdDay === day)).toBe(true);
        expect(orders.some((o) => o.items.length > 1)).toBe(true);
        for (const order of orders) {
          const ids = order.items.map((line) => line.skuId);
          expect(new Set(ids).size).toBe(ids.length);
          expect(ids.length).toBeGreaterThanOrEqual(1);
          expect(ids.length).toBeLessThanOrEqual(3);
          if (day >= 2) sizes.add(ids.length);
          if (day <= 7 && order.dueDay === day) expect(ids).not.toContain('appliance');
          if (ids.includes('appliance')) {
            if (day <= 7 && order.dueDay === day + 1) earlyRegularAppliance = true;
            if (day === 8 && order.dueDay === day) dayEightUrgentAppliance = true;
          }
        }
      }
    }
    expect(sizes).toEqual(new Set([1, 2, 3]));
    expect(earlyRegularAppliance).toBe(true);
    expect(dayEightUrgentAppliance).toBe(true);
  });
});
