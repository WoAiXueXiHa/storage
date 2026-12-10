import { describe, expect, it } from 'vitest';
import {
  createInitialState,
  createParkState,
  dispatchAction,
  replayParkActions,
  type GameAction,
} from '@storage/game-core';
import { ParkStorageAdapter, type SaveFileV2 } from '../parkStorageAdapter';
import { LEGACY_V1_KEY, LocalStorageAdapter, type SaveFile } from '../storageAdapter';
import oldPricingEvening from './fixtures/775ff8b-evening.json.save?raw';

function setup() {
  const data = new Map<string, string>();
  const adapter = new ParkStorageAdapter(() => ({
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  }));
  const seed = 2026;
  let state = createParkState(seed, { personality: 'reciprocal' });
  const actions: GameAction[] = [
    { actionId: 'a1', type: 'QUICK_PUTAWAY', payload: {} },
    { actionId: 'a2', type: 'ENTER_BIDDING', payload: {} },
    { actionId: 'a3', type: 'SUBMIT_RUSH_BID', payload: { pass: true } },
    { actionId: 'a4', type: 'RENT_PUBLIC_FORKLIFT', payload: { count: 1 } },
    { actionId: 'a5', type: 'SETTLE_EVENING', payload: {} },
    { actionId: 'a6', type: 'BUY_STANDARD', payload: { skuId: 'drink', quantity: 4 } },
    { actionId: 'a7', type: 'SLEEP_NEXT_DAY', payload: {} },
  ];
  for (const action of actions) {
    const res = dispatchAction(state, action);
    if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
    state = res.nextState as typeof state;
  }
  const file: SaveFileV2 = { formatVersion: 2, seed, state };
  return { adapter, file, data };
}

describe('双仓园区存档边界（ParkStorageAdapter）', () => {
  it('用旧规则核验历史，续玩启用保管费，混合历史再次导入一致', () => {
    const { adapter, file } = setup();
    const actions = file.state.actionLog.map((entry) => entry.action);
    const replay = replayParkActions(
      file.seed,
      {
        personality: 'reciprocal',
        legacyEconomyThroughSeq: actions.length,
      },
      actions,
    );
    if (!replay.ok) throw Error(replay.error.message);
    const { legacyEconomyThroughSeq: _, ...oldPark } = replay.nextState.park!;
    expect(oldPark.ledgers.player[0]).not.toHaveProperty('storageFees');
    const raw = JSON.stringify({ ...file, state: { ...replay.nextState, park: oldPark } });
    const migrated = adapter.importJson(raw);
    expect(migrated.state).toStrictEqual(replay.nextState);
    expect(migrated.state.park.legacyEconomyThroughSeq).toBe(actions.length);
    let state = migrated.state;
    const continuation: GameAction[] = [
      { actionId: 'new-pass', type: 'SUBMIT_RUSH_BID', payload: { pass: true } },
      { actionId: 'new-close', type: 'SETTLE_EVENING', payload: {} },
    ];
    for (const action of continuation) {
      const result = dispatchAction(state, action);
      if (!result.ok) throw Error(result.error.message);
      state = result.nextState as SaveFileV2['state'];
    }
    expect(state.park.ledgers.player[0]).toStrictEqual(oldPark.ledgers.player[0]);
    expect(state.park.ledgers.player[1]!.storageFees).toBeGreaterThan(0);
    expect(adapter.importJson(adapter.exportJson({ ...migrated, state })).state).toStrictEqual(
      state,
    );
    const forged = JSON.parse(raw);
    forged.state.warehouses.player.cash++;
    expect(() => adapter.importJson(JSON.stringify(forged))).toThrow('warehouses.player.cash');
  });
  it('两次切换门窗、投放生石灰与冲突过夜后，次晨快照逐字段重放', () => {
    const { adapter } = setup();
    const seed = 59;
    const actions: GameAction[] = [
      { actionId: 'open', type: 'SET_VENTILATION', payload: { mode: 'ventilate' } },
      { actionId: 'seal', type: 'SET_VENTILATION', payload: { mode: 'seal' } },
      { actionId: 'dry', type: 'APPLY_DESICCANT', payload: {} },
      {
        actionId: 'store',
        type: 'PUTAWAY',
        payload: { batchId: 'player-initial-snack', quantity: 8, slotId: 'C-1-02' },
      },
      { actionId: 'pass', type: 'SUBMIT_RUSH_BID', payload: { pass: true } },
      { actionId: 'close', type: 'SETTLE_EVENING', payload: {} },
      { actionId: 'buy', type: 'BUY_STANDARD', payload: { skuId: 'drink', quantity: 20 } },
      { actionId: 'sleep', type: 'SLEEP_NEXT_DAY', payload: {} },
    ];
    const file: SaveFileV2 = { formatVersion: 2, seed, state: createParkState(seed) };
    for (const action of actions) {
      const res = dispatchAction(file.state, action);
      if (!res.ok) throw Error(res.error.message);
      file.state = res.nextState as SaveFileV2['state'];
    }
    expect(file.state.park.weather).toBe('rainy');
    expect(file.state.park.humidity.player).toBe(42);
    expect(file.state.park.ledgers.player[0]).toMatchObject({
      compatibilityViolations: 1,
      desiccantSpend: 12,
    });
    const loaded = adapter.importJson(adapter.exportJson(file));
    expect(loaded).toStrictEqual(file);
    const replay = replayParkActions(
      seed,
      {},
      loaded.state.actionLog.map((e) => e.action),
    );
    if (!replay.ok) throw Error(replay.error.message);
    expect(replay.nextState).toStrictEqual(file.state);
    for (const [actionIndex, payload] of [
      [0, { mode: 'ajar' }],
      [1, { mode: 'seal', extra: true }],
      [2, { fee: 0 }],
    ] as const) {
      const bad = structuredClone(file);
      Object.assign(bad.state.actionLog[actionIndex]!.action, { payload });
      expect(() => adapter.importJson(adapter.exportJson(bad))).toThrow('存档结构无效');
    }
    const forged = structuredClone(file);
    forged.state.park.humidity.player = 40;
    expect(() => adapter.importJson(adapter.exportJson(forged))).toThrow('存档结构无效');
    expect(adapter.load()).toStrictEqual(file);
  });
  it('质检、混合波次、气象养护、设施与移库跨日完整往返重放', () => {
    const { adapter } = setup();
    const actions: GameAction[] = [
      {
        actionId: 'inspect',
        type: 'INSPECT_BATCH',
        payload: { batchId: 'player-initial-snack', mode: 'sample' },
      },
      {
        actionId: 'bid',
        type: 'SUBMIT_RUSH_BID',
        payload: { pass: false, goodsBid: 13, serviceBid: 0 },
      },
      { actionId: 'spot', type: 'BUY_SPOT', payload: { skuId: 'drink', quantity: 4 } },
      {
        actionId: 'wave',
        type: 'FULFILL_BATCH_ORDERS',
        payload: {
          orderIds: ['order-player-1-2', 'rush-1'],
          picks: [
            { slotId: 'A-2-01', quantity: 5 },
            { slotId: 'C-1-01', quantity: 2 },
          ],
          stagingPicks: [{ batchId: 'purchase-3', quantity: 4 }],
          routing: 's-shape',
        },
      },
      {
        actionId: 'market',
        type: 'SELL_TO_MARKET',
        payload: { picks: [{ slotId: 'B-1-01', quantity: 2 }], routing: 'return' },
      },
      { actionId: 'seal', type: 'SET_VENTILATION', payload: { mode: 'seal' } },
      { actionId: 'dry', type: 'APPLY_DESICCANT', payload: {} },
      { actionId: 'tier', type: 'UPGRADE_FACILITY', payload: { facilityId: 'aisle_tier_A2' } },
      {
        actionId: 'move',
        type: 'RELOCATE_SLOT',
        payload: { fromSlotId: 'A-2-01', toSlotId: 'A-2-06', quantity: 2 },
      },
      { actionId: 'close', type: 'SETTLE_EVENING', payload: {} },
      { actionId: 'buy', type: 'BUY_STANDARD', payload: { skuId: 'drink', quantity: 6 } },
      { actionId: 'sleep', type: 'SLEEP_NEXT_DAY', payload: {} },
    ];
    const result = replayParkActions(3, {}, actions);
    if (!result.ok) throw Error(result.error.message);
    const file: SaveFileV2 = {
      formatVersion: 2,
      seed: 3,
      state: result.nextState as SaveFileV2['state'],
    };
    const loaded = adapter.importJson(adapter.exportJson(file));
    expect(loaded).toStrictEqual(file);
    expect(
      replayParkActions(
        3,
        {},
        loaded.state.actionLog.map((e) => e.action),
      ),
    ).toStrictEqual(result);
    for (const [key, bad] of [
      ['mode', 'other'],
      ['routing', 's'],
      ['stagingPicks', [{ batchId: 'purchase-3', quantity: 4, extra: true }]],
    ] as const) {
      expect(() =>
        adapter.importJson(JSON.stringify(file, (k, v) => (k === key ? bad : v))),
      ).toThrow('存档结构无效');
    }
  });
  it('重放波次命令，逐字段验证已发订单、运力、日账与拣货清单', () => {
    const { adapter } = setup();
    const file: SaveFileV2 = { formatVersion: 2, seed: 3, state: createParkState(3) };
    const orderIds = ['order-player-1-2', 'rush-1'];
    const actions: GameAction[] = [
      {
        actionId: 'bid',
        type: 'SUBMIT_RUSH_BID',
        payload: { pass: false, goodsBid: 13, serviceBid: 0 },
      },
      {
        actionId: 'wave',
        type: 'FULFILL_BATCH_ORDERS',
        payload: {
          orderIds,
          picks: [
            { slotId: 'A-2-01', quantity: 9 },
            { slotId: 'C-1-01', quantity: 2 },
          ],
        },
      },
      { actionId: 'settle', type: 'SETTLE_EVENING', payload: {} },
    ];
    for (const action of actions) {
      const result = dispatchAction(file.state, action);
      if (!result.ok) throw new Error(result.error.message);
      file.state = result.nextState as SaveFileV2['state'];
    }
    expect(adapter.importJson(adapter.exportJson(file))).toEqual(file);
    expect(adapter.load()).toEqual(file);
    const tampered = JSON.stringify(file, (key, value) =>
      key === 'orderIds' ? ['rush-1', 'rush-1'] : value,
    );
    expect(() => adapter.importJson(tampered)).toThrow('ERR_INVALID_BATCH');
  });
  it('读写、清除与跨实例 JSON 导出导入完整保留双仓状态与流水', () => {
    const { adapter, file } = setup();
    expect(adapter.load()).toBeNull();
    adapter.save(file);
    expect(adapter.load()).toEqual(file);

    const other = setup().adapter;
    expect(other.importJson(adapter.exportJson(file))).toEqual(file);
    expect(other.load()).toEqual(file);

    adapter.clear();
    expect(adapter.load()).toBeNull();
  });

  it('只有经营页会复制旧键，升级前未关闭的旧页无法覆盖已迁移存档', () => {
    const { adapter, data } = setup();
    const oldKey = 'storage.park.v2',
      current = 'storage.park.v2.locked';
    data.set(oldKey, oldPricingEvening);
    expect(adapter.load()!.state.version).toBe(3);
    expect(data.has(current)).toBe(false);
    const migrated = adapter.loadForWriter()!;
    expect(migrated.state.park.legacyPurchasePricingThroughSeq).toBe(3);
    expect(data.get(oldKey)).toBe(oldPricingEvening);
    expect(JSON.parse(data.get(current)!)).toEqual(migrated);
    const r = dispatchAction(migrated.state, {
      type: 'BUY_STANDARD',
      actionId: 'new',
      payload: { skuId: 'drink', quantity: 3 },
    });
    if (!r.ok) throw Error(r.error.message);
    adapter.save({ ...migrated, state: r.nextState as SaveFileV2['state'] });
    data.set(oldKey, oldPricingEvening);
    expect(adapter.loadForWriter()!.state.version).toBe(4);
    expect(adapter.load()!.state.warehouses.player!.cash).toBe(1667);
    data.set(current, '{broken');
    expect(() => adapter.loadForWriter()).toThrow('存档 JSON 语法错误');
    expect(data.get(current)).toBe('{broken');
  });

  it('迁移 M8 空设施清单，拒绝非法、重复或与流水不符的升级', () => {
    const { adapter, file } = setup();
    expect(
      adapter.importJson(JSON.stringify(file, (k, v) => (k === 'upgrades' ? undefined : v))),
    ).toStrictEqual(file);
    for (const ids of [['bogus'], ['dock_canopy', 'dock_canopy'], ['dock_canopy']])
      expect(() =>
        adapter.importJson(
          JSON.stringify(file, (k, v) => (k === 'upgrades' ? { player: ids, 'rival-b': [] } : v)),
        ),
      ).toThrow('存档结构无效');
    expect(adapter.load()).toStrictEqual(file);
  });
  it('损坏 JSON 报错并保留本地原存档', () => {
    const { adapter, file, data } = setup();
    adapter.save(file);
    const key = [...data.keys()][0]!;
    data.set(key, '{broken');
    expect(() => adapter.load()).toThrow('存档 JSON 语法错误');
    expect(data.get(key)).toBe('{broken');
  });

  it('拒绝错误版本、篡改现金/好感、非法性格或伪造动作，且不覆盖旧档', () => {
    const { adapter, file } = setup();
    adapter.save(file);

    const wrongVersion = JSON.stringify({ ...file, formatVersion: 1 });
    expect(() => adapter.importJson(wrongVersion)).toThrow('存档结构无效');

    const tamperedCash = JSON.stringify({
      ...file,
      state: {
        ...file.state,
        warehouses: {
          ...file.state.warehouses,
          player: { ...file.state.warehouses.player!, cash: 999999 },
        },
      },
    });
    expect(() => adapter.importJson(tamperedCash)).toThrow('存档结构无效');

    const badPersonality = JSON.stringify({
      ...file,
      state: {
        ...file.state,
        park: {
          ...file.state.park,
          neighbor: { ...file.state.park.neighbor, personality: 'hacker' },
        },
      },
    });
    expect(() => adapter.importJson(badPersonality)).toThrow('存档结构无效');

    expect(adapter.load()).toEqual(file);
  });

  it('存储介质拒绝写入时向上层抛出异常', () => {
    const denied = new ParkStorageAdapter(() => {
      throw new Error('存储受限');
    });
    expect(() => denied.load()).toThrow('存储受限');
    expect(() => denied.save(setup().file)).toThrow('存储受限');
  });

  it('检测到有效 v1 旧档时不自动覆盖、完整保留旧档并支持导出', async () => {
    const { adapter, file, data } = setup();
    const v1State = dispatchAction(createInitialState(99), {
      actionId: 'end-1',
      type: 'END_DAY',
      payload: {},
    });
    if (!v1State.ok) throw new Error(v1State.error.message);
    const v1File: SaveFile = { formatVersion: 1, seed: 99, state: v1State.nextState };
    data.set(LEGACY_V1_KEY, JSON.stringify(v1File));

    expect(adapter.load()).toBeNull();
    expect(data.has('storage.park.v2')).toBe(false);

    const legacy = adapter.detectLegacyV1();
    expect(legacy).not.toBeNull();
    if (!legacy || !legacy.valid) throw new Error('expected valid legacy v1 save');
    expect(legacy.file).toStrictEqual(v1File);

    const v1Adapter = new LocalStorageAdapter(() => ({
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => {
        data.set(key, value);
      },
      removeItem: (key) => {
        data.delete(key);
      },
    }));
    expect(await v1Adapter.importJson(legacy.json)).toStrictEqual(v1File);

    adapter.save(file);
    expect(JSON.parse(data.get(LEGACY_V1_KEY)!)).toStrictEqual(v1File);
  });

  it('检测到损坏 v1 旧档时安全返回错误与原始文本，导入 v1 JSON 返回明确提示且不覆盖 v2', () => {
    const { adapter, file, data } = setup();
    data.set(LEGACY_V1_KEY, '{corrupted-v1');
    const legacy = adapter.detectLegacyV1();
    expect(legacy).toEqual({
      valid: false,
      raw: '{corrupted-v1',
      error: '存档 JSON 语法错误',
    });
    expect(data.get(LEGACY_V1_KEY)).toBe('{corrupted-v1');

    adapter.save(file);
    const v1Raw = JSON.stringify({
      formatVersion: 1,
      seed: 1,
      state: createInitialState(1),
    });
    expect(() => adapter.importJson(v1Raw)).toThrow(/存档结构无效.*v1/);
    expect(adapter.load()).toStrictEqual(file);
  });
});

const frozenFixtures = import.meta.glob('./fixtures/efe7930-*.save', {
  eager: true,
  query: '?raw',
  import: 'default',
});
it.each(['morning', 'evening', 'season'])('efe7930 原版 %s 存档严格重放、续日并再导入', (name) => {
  const raw = frozenFixtures[`./fixtures/efe7930-${name}.json.save`] as string;
  const original = JSON.parse(raw) as SaveFileV2;
  const { adapter } = setup();
  const file = adapter.importJson(raw);
  let state = file.state;
  const { legacyStatisticsThroughSeq, legacyPurchasePricingThroughSeq, ...park } = state.park;
  expect({ ...state, park }).toStrictEqual(original.state);
  expect(legacyPurchasePricingThroughSeq).toBe(state.actionLog.length);
  expect(legacyStatisticsThroughSeq).toBe(state.actionLog.length);
  function act(action: GameAction) {
    const r = dispatchAction(state, action);
    if (!r.ok) throw Error(r.error.message);
    state = r.nextState as SaveFileV2['state'];
  }
  if (state.park.phase === 'evening')
    act({ actionId: 'continue-sleep', type: 'SLEEP_NEXT_DAY', payload: {} });
  act({ actionId: 'continue-pass', type: 'SUBMIT_RUSH_BID', payload: { pass: true } });
  act({ actionId: 'continue-settle', type: 'SETTLE_EVENING', payload: {} });
  expect(state.park.ledgers.player.at(-1)!.violatingTrips).toBe(0);
  act({ actionId: 'complete-day', type: 'SLEEP_NEXT_DAY', payload: {} });
  expect(adapter.importJson(adapter.exportJson({ ...file, state })).state).toStrictEqual(state);
});

it('775ff8b 的晚间旧单保留 11 元，续订按次晨 10 元，跨季后仍能严格重放', () => {
  const { adapter } = setup();
  const file = adapter.importJson(oldPricingEvening);
  let state = file.state;
  expect(state.park.legacyPurchasePricingThroughSeq).toBe(3);
  expect(state.warehouses.player!.cash).toBe(1697);
  function act(action: GameAction) {
    const r = dispatchAction(state, action);
    if (!r.ok) throw Error(r.error.message);
    state = r.nextState as SaveFileV2['state'];
  }
  act({ actionId: 'new-buy', type: 'BUY_STANDARD', payload: { skuId: 'drink', quantity: 3 } });
  expect(state.warehouses.player!.inTransit.map((p) => p.unitCost)).toEqual([11, 10]);
  expect(state.park.ledgers.player[0]).toMatchObject({
    eveningPurchaseSpend: 63,
    summary: { closingCash: 1667 },
  });
  for (let day = 1; day <= 14; day++) {
    if (day > 1) {
      act({ actionId: `pass-${day}`, type: 'SUBMIT_RUSH_BID', payload: { pass: true } });
      act({ actionId: `close-${day}`, type: 'SETTLE_EVENING', payload: {} });
    }
    act({ actionId: `sleep-${day}`, type: 'SLEEP_NEXT_DAY', payload: {} });
  }
  expect(state.park.reports).toHaveLength(1);
  const mixed = adapter.exportJson({ ...file, state });
  expect(adapter.importJson(mixed).state).toStrictEqual(state);
  for (const cutoff of [-1, 0, 2.5, state.version + 1]) {
    const tampered = JSON.parse(mixed);
    tampered.state.park.legacyPurchasePricingThroughSeq = cutoff;
    expect(() => adapter.importJson(JSON.stringify(tampered))).toThrow('存档结构无效');
  }
});

it('旧档在白天迁移不把当日未知违规趟数记为零；新旧窗口只统计完整新日', () => {
  const { adapter } = setup();
  let state = createParkState(42, { legacyStatisticsThroughSeq: 1 });
  function act(action: GameAction) {
    const r = dispatchAction(state, action);
    if (!r.ok) throw Error(r.error.message);
    state = r.nextState as typeof state;
  }
  act({ actionId: 'old-pass', type: 'SUBMIT_RUSH_BID', payload: { pass: true } });
  const { legacyStatisticsThroughSeq: _, ...oldPark } = state.park;
  state = adapter.importJson(
    JSON.stringify({ formatVersion: 2, seed: 42, state: { ...state, park: oldPark } }),
  ).state;
  for (let day = 1; day <= 14; day++) {
    if (day > 1) act({ actionId: 'pass-' + day, type: 'SUBMIT_RUSH_BID', payload: { pass: true } });
    act({ actionId: 'settle-' + day, type: 'SETTLE_EVENING', payload: {} });
    act({ actionId: 'sleep-' + day, type: 'SLEEP_NEXT_DAY', payload: {} });
  }
  expect(state.park.ledgers.player[0]).not.toHaveProperty('violatingTrips');
  expect(state.park.reports[0]!.tripCompliance).toEqual({
    coveredDays: 13,
    trips: 0,
    violatingTrips: 0,
    rate: null,
  });
  expect(
    adapter.importJson(adapter.exportJson({ formatVersion: 2, seed: 42, state })).state,
  ).toStrictEqual(state);
});
