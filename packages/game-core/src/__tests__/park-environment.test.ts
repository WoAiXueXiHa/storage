import { describe, expect, it } from 'vitest';
import {
  areSlotsAdjacent,
  calculateNetWorth,
  previewOutbound,
  createInitialState,
  createParkState,
  dispatchAction,
  evaluatePerformance,
  isIncompatiblePair,
  LAYOUT,
  previewPutaway,
  randomInt,
  SKUS,
  type GameState,
  type SlotId,
  type SkuId,
  type VentilationMode,
} from '../index.js';
import { command, freezeDeep, player, rejected, step } from './helpers.js';
import { pass, settle, sleep, yard } from './park-fixtures.js';

const desiccate = { type: 'APPLY_DESICCANT', payload: {} } as const;
const windows = (mode: VentilationMode) =>
  ({ type: 'SET_VENTILATION', payload: { mode } }) as const;
function stock(state: GameState, slotId: SlotId, skuId: SkuId) {
  player(state).slots[slotId].batch = {
    batchId: slotId,
    skuId,
    quantity: 2,
    unitCost: SKUS[skuId].basePurchasePrice,
    remainingDays: SKUS[skuId].shelfLifeDays,
    receivedDay: 1,
  };
}

describe('同巷道互容隔离', () => {
  it('逐格核对同排正对和同列前后相邻矩阵', () => {
    for (const a of LAYOUT)
      for (const b of LAYOUT) {
        const adjacent =
          a.accessX === b.accessX &&
          ((a.x === b.x && Math.abs(a.y - b.y) === 1) || (a.x !== b.x && a.y === b.y));
        expect(areSlotsAdjacent(a.id, b.id)).toBe(adjacent);
      }
  });
  it.each([
    ['C-1-02', true],
    ['C-1-03', true],
    ['C-1-04', false],
    ['A-1-01', false],
  ] as const)('%s 的上架预览与实做警告一致', (slotId, conflict) => {
    const s = yard();
    const payload = { batchId: 'player-initial-snack', quantity: 1, slotId };
    const preview = previewPutaway(s, payload);
    const result = dispatchAction(s, command(s, { type: 'PUTAWAY', payload }));
    if (!preview.ok || !result.ok) throw Error('应允许应急上架');
    expect(preview.warnings.includes('WARN_INCOMPATIBLE_ADJACENT')).toBe(conflict);
    expect(preview.conflictingSlotIds).toEqual(conflict ? ['C-1-01'] : undefined);
    expect(result.events.some((e) => e.type === 'WARN_INCOMPATIBLE_ADJACENT')).toBe(conflict);
  });
  it('经典单仓保留错温预警和原衰减天数', () => {
    const s = createInitialState(3);
    const payload = { batchId: 'initial-cherry', quantity: 6, slotId: 'C-1-02' } as const;
    expect(previewPutaway(s, payload)).toMatchObject({ warnings: ['WARN_CHILLED_MISPLACED'] });
    const next = step(step(s, { type: 'PUTAWAY', payload }), { type: 'END_DAY', payload: {} });
    expect(player(next).slots['C-1-02'].batch!.remainingDays).toBe(1);
  });
  it('油脂串味与非冷藏生鲜结露为双向预警，冷藏鲜货、饮料可隔离', () => {
    for (const food of ['snack', 'milk', 'cherry'] as const) {
      expect(isIncompatiblePair('oil', 'heavy', food, 'heavy')).toBe(true);
      expect(isIncompatiblePair(food, 'heavy', 'oil', 'heavy')).toBe(true);
    }
    for (const fresh of ['milk', 'cherry'] as const)
      for (const sensitive of ['snack', 'appliance'] as const) {
        expect(isIncompatiblePair(fresh, 'ambient', sensitive, 'ambient')).toBe(true);
        expect(isIncompatiblePair(sensitive, 'heavy', fresh, 'heavy')).toBe(true);
        expect(isIncompatiblePair(fresh, 'chilled', sensitive, 'chilled')).toBe(false);
      }
    expect(isIncompatiblePair('oil', 'heavy', 'drink', 'heavy')).toBe(false);
  });
  it('串味按受罚格计一次，结露家电每格 8 元，报废仍按原价计损', () => {
    const s = step(yard(), pass);
    player(s).staging = [];
    stock(s, 'C-1-02', 'cherry'); // 对面粮油、后方家电
    stock(s, 'C-1-03', 'snack'); // 粮油后方
    stock(s, 'C-1-04', 'appliance');
    stock(s, 'B-1-02', 'snack'); // 冷藏鲜奶旁
    freezeDeep(s);
    const next = step(s, settle),
      w = player(next);
    expect(w.slots['C-1-02'].batch).toBeNull(); // 4 - 3 - 1
    expect(w.slots['C-1-03'].batch!.remainingDays).toBe(12);
    expect(w.slots['C-1-01'].batch!.remainingDays).toBe(27);
    expect(w.slots['B-1-02'].batch!.remainingDays).toBe(13);
    expect(w.cash).toBe(2000 - 60 - 30 - 2 * 8 - 4 * 4 - 8 - 7);
    expect(next.park!.ledgers.player[0]).toMatchObject({
      storageFees: 7,
      compatibilityViolations: 3,
      humidityViolations: 0,
      maintenanceFees: 8,
      summary: { expiredUnits: 2, expiredValue: 100, closingCash: w.cash },
    });
  });
  it('错温生鲜独立引起相邻礼盒返潮，隔格礼盒正常衰减', () => {
    const s = step(yard(), pass);
    stock(s, 'A-1-01', 'milk');
    stock(s, 'A-1-03', 'snack');
    stock(s, 'A-1-05', 'snack');
    const next = step(s, settle);
    expect(player(next).slots['A-1-03'].batch!.remainingDays).toBe(12);
    expect(player(next).slots['A-1-05'].batch!.remainingDays).toBe(13);
    expect(next.park!.activity.player.compatibilityViolations).toBe(2);
  });
  it('提前出库清除冲突，当晚免罚', () => {
    const s = step(yard(), pass);
    stock(s, 'C-1-02', 'snack');
    const sold = step(s, {
      type: 'SELL_TO_MARKET',
      payload: { picks: [{ slotId: 'C-1-01', quantity: 4 }] },
    });
    const next = step(sold, settle);
    expect(next.park!.activity.player.compatibilityViolations).toBe(0);
    expect(player(next).slots['C-1-02'].batch!.remainingDays).toBe(13);
  });
});

describe('园区天气、湿度与养护', () => {
  it.each([
    [27, 'sunny'],
    [230, 'cloudy'],
    [16, 'cloudy'],
    [33, 'rainy'],
  ] as const)('seed %i 首日预报边界及次晨兑现', (seed, forecast) => {
    const s = createParkState(seed);
    const first = randomInt(((seed >>> 0) ^ 0x9e3779b9) >>> 0, 0, 99);
    expect(s.park).toMatchObject({
      weather: 'sunny',
      tomorrowWeather: forecast,
      envRngState: first.rngState,
      humidity: { player: 58, 'rival-b': 58 },
      ventilation: { player: 'seal', 'rival-b': 'seal' },
    });
    const evening = step(step(s, pass), settle);
    expect(evening.park!.humidity).toEqual({ player: 60, 'rival-b': 60 });
    const next = step(evening, sleep),
      second = randomInt(first.rngState, 0, 99);
    expect(next.park!.weather).toBe(forecast);
    expect(next.park!.tomorrowWeather).toBe(
      second.value < 45 ? 'sunny' : second.value < 75 ? 'cloudy' : 'rainy',
    );
  });
  it.each([
    ['sunny', 'ventilate', 58, 52],
    ['cloudy', 'ventilate', 58, 63],
    ['rainy', 'ventilate', 58, 76],
    ['rainy', 'seal', 70, 75],
    ['rainy', 'seal', 90, 92],
  ] as const)('%s / %s 时 %i%% 结算为 %i%%', (weather, mode, current, humidity) => {
    const s = yard();
    s.park.weather = weather;
    s.park.humidity.player = current;
    player(s).staging = [];
    stock(s, 'A-1-01', 'snack');
    stock(s, 'B-1-03', 'snack');
    stock(s, 'C-1-03', 'appliance');
    const next = step(step(step(s, windows(mode)), pass), settle);
    const high = humidity > 75;
    expect(next.park!.humidity.player).toBe(humidity);
    expect(player(next).slots['A-1-01'].batch!.remainingDays).toBe(high ? 12 : 13);
    expect(player(next).slots['B-1-03'].batch!.remainingDays).toBe(13);
    expect(player(next).slots['B-1-03'].batch!.humidityLossPercent).toBeUndefined();
    expect(player(next).slots['A-1-01'].batch!.humidityLossPercent).toBe(high ? 5 : undefined);
    expect(player(next).cash).toBe(2000 - 60 - 30 - 2 * 8 - 2 * 4 - (high ? 10 : 0) - 6);
    expect(next.park!.activity.player).toMatchObject({
      humidityViolations: high ? 2 : 0,
      maintenanceFees: high ? 10 : 0,
    });
  });
  it('超湿与相邻结露分别计罚，晚间采购及打烊保留养护账目', () => {
    const s = yard();
    s.park.weather = 'rainy';
    stock(s, 'C-1-02', 'snack'); // 邻油桶和错放的鲜奶
    stock(s, 'C-1-04', 'milk');
    stock(s, 'C-1-06', 'appliance');
    const evening = step(step(step(s, windows('ventilate')), pass), settle);
    expect(player(evening).slots['C-1-02'].batch!.remainingDays).toBe(11); // 14 - 1 - 1 - 1
    expect(evening.park!.activity.player).toMatchObject({
      compatibilityViolations: 3,
      humidityViolations: 2,
      maintenanceFees: 18,
    });
    const bought = step(evening, {
      type: 'BUY_STANDARD',
      payload: { skuId: 'drink', quantity: 1 },
    });
    const next = step(bought, sleep);
    expect(next.park!.ledgers.player[0]).toMatchObject({
      compatibilityViolations: 3,
      humidityViolations: 2,
      maintenanceFees: 18,
    });
    expect(next.park!.activity.player).toMatchObject({
      compatibilityViolations: 0,
      humidityViolations: 0,
      maintenanceFees: 0,
    });
    expect(next.park!.humidity.player).toBe(76);
    expect(next.park!.ventilation.player).toBe('ventilate');
  });
  it('养护违规计入库存养护评分', () => {
    const s = step(step(yard(), pass), settle);
    const ledger = s.park!.ledgers.player[0]!;
    const clean = evaluatePerformance(s).scores.inventory;
    ledger.compatibilityViolations = 1;
    expect(evaluatePerformance(s).scores.inventory).toBe(clean - 25);
    ledger.compatibilityViolations = 0;
    ledger.humidityViolations = 1;
    expect(evaluatePerformance(s).scores.inventory).toBe(clean - 25);
  });
  it('通风免费且拒绝吸潮剂，密封每次付 12 元并立即降湿至最低 40%', () => {
    const s = yard();
    s.park.humidity.player = 62;
    const open = step(s, windows('ventilate'));
    expect(player(open).cash).toBe(2000);
    rejected(open, desiccate, 'ERR_VENTILATION_OPEN');
    const first = step(step(open, windows('seal')), desiccate);
    expect(first.park!.humidity).toEqual({ player: 44, 'rival-b': 58 });
    const second = step(step(first, pass), desiccate);
    expect(second.park!.humidity.player).toBe(40);
    expect(player(second).cash).toBe(1976);
    expect(second.park!.activity.player.desiccantSpend).toBe(24);
    expect(second.park!.activity['rival-b'].desiccantSpend).toBe(0);
    expect(step(second, settle).park!.ledgers.player[0]!.desiccantSpend).toBe(24);
  });
  it('余额、门窗模式与时段校验均原子拒绝', () => {
    const s = yard();
    player(s).cash = 11;
    rejected(s, desiccate, 'ERR_INSUFFICIENT_CASH');
    rejected(s, windows('invalid' as VentilationMode), 'ERR_INVALID_VENTILATION_MODE');
    for (const state of [
      step(s, { type: 'ENTER_BIDDING', payload: {} }),
      step(step(s, pass), settle),
    ]) {
      rejected(state, windows('ventilate'), 'ERR_WRONG_PHASE');
      rejected(state, desiccate, 'ERR_WRONG_PHASE');
    }
  });
});

describe('仓储保管费与批次折损', () => {
  it.each([
    [1, 3],
    [2, 6],
  ])('同批占 %i 格三晚收费 %i 元，两仓独立计费', (slots, total) => {
    let state: GameState = yard();
    for (const warehouse of Object.values(state.warehouses))
      for (const slot of Object.values(warehouse.slots)) slot.batch = null;
    stock(state, 'A-1-01', 'snack');
    if (slots === 2) {
      stock(state, 'A-1-02', 'snack');
      player(state).slots['A-1-02'].batch!.quantity = 1;
      player(state).slots['A-1-01'].batch!.quantity = 1;
    }
    for (let night = 0; night < 3; night++) {
      state = step(state, pass);
      for (const warehouse of Object.values(state.warehouses)) {
        warehouse.orders = [];
        warehouse.staging = [];
      }
      const legacy = {
        ...state,
        park: { ...state.park!, legacyEconomyThroughSeq: state.version + 1 },
      };
      const closed = step(state, settle);
      expect(player(closed).cash).toBe(player(step(legacy, settle)).cash - slots);
      expect(closed.park!.ledgers['rival-b'].at(-1)!.storageFees).toBe(0);
      state = night === 2 ? closed : step(closed, sleep);
    }
    expect(state.park!.ledgers.player.reduce((sum, d) => sum + d.storageFees!, 0)).toBe(total);
  });

  it('干燥夜保留折损，连续受潮达到上限，自提成交与预览一致', () => {
    let state: GameState = yard();
    stock(state, 'C-1-04', 'appliance');
    const original = player(state).slots['C-1-04'].batch!;
    original.quantity = 1;
    original.unitCost = 94; // 94 × 85% = 79.9，按元记账为 80。
    const factor = [5, 10, 10, 15, 15];
    for (const [night, expected] of factor.entries()) {
      state.park!.weather = night === 2 ? 'sunny' : 'rainy';
      state.park!.humidity.player = night === 2 ? 73 : 71;
      state = step(step(state, pass), settle);
      expect(player(state).slots['C-1-04'].batch!.humidityLossPercent).toBe(expected);
      if (night === 1) {
        const warehouse = player(state);
        const batch = warehouse.slots['C-1-04'].batch!;
        const slots = { ...warehouse.slots, 'C-1-04': { ...warehouse.slots['C-1-04'], batch } };
        for (const slot of Object.values(slots)) {
          if (slot.id !== 'C-1-04') slots[slot.id] = { ...slot, batch: null };
        }
        expect(calculateNetWorth({ ...warehouse, cash: 0, slots, inTransit: [] })).toBe(72);
        const trading = step(step(state, sleep), pass);
        trading.market.appliance = { ...trading.market.appliance, marketPrice: 100 };
        const sale = command(trading, {
          type: 'SELL_TO_MARKET',
          payload: { picks: [{ slotId: 'C-1-04', quantity: 1 }] },
        });
        if (sale.type !== 'SELL_TO_MARKET') throw Error('预期市集自提');
        const preview = previewOutbound(trading, sale);
        expect(preview).toMatchObject({ ok: true, revenue: 90 });
        const result = dispatchAction(trading, sale);
        if (!result.ok || !preview.ok) throw Error('应允许市集自提');
        expect(result.events).toContainEqual(
          expect.objectContaining({ type: 'MARKET_SALE', revenue: 90 }),
        );
        expect(player(result.nextState).cash).toBe(player(trading).cash + 90 - preview.fee);
      }
      if (night < factor.length - 1) state = step(state, sleep);
    }
  });

  it('部分移库保留两边折损，拒绝混合不同折损的货位', () => {
    const state = yard();
    stock(state, 'A-1-01', 'snack');
    player(state).slots['A-1-01'].batch!.humidityLossPercent = 10;
    const next = step(state, {
      type: 'RELOCATE_SLOT',
      payload: { fromSlotId: 'A-1-01', toSlotId: 'A-1-02', quantity: 1 },
    });
    expect(player(next).slots['A-1-01'].batch!.humidityLossPercent).toBe(10);
    expect(player(next).slots['A-1-02'].batch!.humidityLossPercent).toBe(10);
    stock(next, 'A-1-03', 'snack');
    rejected(
      next,
      {
        type: 'RELOCATE_SLOT',
        payload: { fromSlotId: 'A-1-02', toSlotId: 'A-1-03', quantity: 1 },
      },
      'ERR_SLOT_OCCUPIED',
    );
  });
});
