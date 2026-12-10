import { describe, expect, it } from 'vitest';
import {
  availableCapacitySlots,
  calculateFleetFees,
  calculateNetWorth,
  calculateOrderWorkload,
  createInitialState,
  createParkState,
  dispatchAction,
  orderRevenue,
  previewOutbound,
  purchaseQuote,
  replayParkActions,
  SKU_IDS,
} from '../index.js';
import type { GameAction, SkuId } from '../index.js';
import { command, freezeDeep, player, rejected, step } from './helpers.js';
import { dispatchYard, order, pass, quick, settle, sleep, yard } from './park-fixtures.js';

describe('园区波次发运', () => {
  const bid = {
    type: 'SUBMIT_RUSH_BID',
    payload: { pass: false, goodsBid: 13, serviceBid: 0 },
  } as const;
  const wave = {
    type: 'FULFILL_BATCH_ORDERS',
    payload: {
      orderIds: ['order-player-1-2', 'rush-1'],
      picks: [
        { slotId: 'A-2-01', quantity: 9 },
        { slotId: 'C-1-01', quantity: 2 },
      ],
    },
  } as const;

  it('老客小单和中标急单合走一趟，占 1+2 格，日结及重放包含整波流水', () => {
    const dispatch = step(createParkState(3), bid);
    const shipped = step(dispatch, wave);
    expect(shipped.park!.fleets.player.usedWorkloadSlots).toBe(3);
    expect(shipped.park!.activity.player).toMatchObject({
      handledUnits: 11,
      pickedUnits: 11,
      pickingTrips: 1,
    });
    const closed = step(shipped, settle);
    const ledger = closed.park!.ledgers.player[0]!;
    expect(ledger).toMatchObject({
      day: 1,
      pickingTrips: 1,
      fleet: { usedWorkloadSlots: 3 },
      workFees: 100,
      idleFees: 0,
      fulfilledDueOrders: 1,
      storageFees: 3,
      summary: { totalSteps: 18, pickingFees: 18 * 2 + 6, revenue: 90 + 13, closingCash: 1751 },
    });
    expect(ledger.summary).toEqual(player(closed).summaries[0]);
    expect(
      replayParkActions(
        3,
        {},
        closed.actionLog.map((e) => e.action),
      ),
    ).toMatchObject({ ok: true, nextState: closed });
  });

  it('阶段先于单号、单号先于运力校验，已有用量计入设备上限', () => {
    const morning = createParkState(3);
    rejected(morning, wave, 'ERR_WRONG_PHASE');
    rejected(step(morning, { type: 'ENTER_BIDDING', payload: {} }), wave, 'ERR_WRONG_PHASE');
    const dispatch = step(morning, bid);
    rejected(step(dispatch, settle), wave, 'ERR_WRONG_PHASE');
    dispatch.park!.fleets.player.usedWorkloadSlots = 2;
    rejected(dispatch, wave, 'ERR_INSUFFICIENT_CAPACITY');
    for (const [orderIds, code] of [
      [['rush-1', 'rush-1'], 'ERR_INVALID_BATCH'],
      [['missing', 'rush-1'], 'ERR_ORDER_NOT_FOUND'],
    ] as const)
      rejected(dispatch, { ...wave, payload: { ...wave.payload, orderIds } }, code);
    player(dispatch).orders.at(-1)!.status = 'expired';
    rejected(dispatch, wave, 'ERR_ORDER_NOT_OPEN');
  });
});

describe('B1 运力与现金账', () => {
  it.each([
    [['drink'], 9, false, 1],
    [['drink'], 10, false, 2],
    [['milk'], 1, true, 2],
    [['oil'], 1, false, 2],
    [['appliance'], 1, false, 2],
    [['milk', 'drink', 'snack'], 1, false, 2],
  ] as [SkuId[], number, boolean, number][])(
    '%j ×%i 急单 %s 占 %i 格',
    (ids, quantity, rush, expected) => {
      expect(
        calculateOrderWorkload(
          ids.map((skuId) => ({ skuId, quantity })),
          rush,
        ),
      ).toBe(expected);
    },
  );
  it.each([
    [0, 0, 0, 0, 0, 2],
    [1, 0, 0, 0, 1, 1],
    [3, 0, 0, 0, 2, 0],
    [3, 1, 0, 0, 1, 1],
    [5, 1, 1, 1, 2, 0],
    [0, 0, 0, 1, 1, 1],
  ])('用 %i 格，外租 %i、借入 %i、借出 %i', (used, external, borrowed, lent, working, idle) => {
    const fleet = {
      usedWorkloadSlots: used,
      ownedCount: 2,
      publicRented: external,
      borrowedFromNeighbor: borrowed,
      lentToNeighbor: lent,
    };
    expect(availableCapacitySlots(fleet)).toBe((2 + external + borrowed - lent) * 2);
    expect(calculateFleetFees(fleet)).toEqual({
      workingOwned: working,
      idleOwned: idle,
      workFees: working * 50,
      idleFees: idle * 30,
      publicRentalFees: external * 100,
    });
  });
  it('用满四格后拒发；自提不占格，外租立即扣费，晚间不重复扣费', () => {
    let s = dispatchYard();
    player(s).orders = Array.from({ length: 6 }, (_, i) => order('small' + i));
    const ship = (i: number) =>
      ({
        type: 'FULFILL_ORDER',
        payload: { orderId: 'small' + i, picks: [{ slotId: 'A-2-01', quantity: 1 }] },
      }) as const;
    for (let i = 0; i < 4; i++) s = step(s, ship(i));
    rejected(s, ship(4), 'ERR_INSUFFICIENT_CAPACITY');
    s = step(s, {
      type: 'SELL_TO_MARKET',
      payload: { picks: [{ slotId: 'A-2-01', quantity: 1 }] },
    });
    expect(s.park!.fleets.player.usedWorkloadSlots).toBe(4);
    const before = player(s).cash;
    rejected(s, { type: 'RENT_PUBLIC_FORKLIFT', payload: { count: 0 } }, 'ERR_INVALID_QUANTITY');
    rejected(s, { type: 'RENT_PUBLIC_FORKLIFT', payload: { count: 99 } }, 'ERR_INSUFFICIENT_CASH');
    s = step(s, { type: 'RENT_PUBLIC_FORKLIFT', payload: { count: 1 } });
    expect(player(s).cash).toBe(before - 100);
    s = step(s, ship(4));
    const cash = player(s).cash;
    s = step(s, settle);
    // 5 格需 3 辆整车，减 1 辆外租，2 台自备车均作业。违约 25×20%=5。
    expect(player(s).cash).toBe(cash - 100 - 5 - 30 - 8 - 4 - 20 - 3);
    expect(s.park!.ledgers.player[0]).toMatchObject({
      workFees: 100,
      idleFees: 0,
      publicRentalFees: 100,
      dueOrders: 6,
      fulfilledDueOrders: 5,
      stagingBatches: 2,
      summary: { penalties: 5, totalSteps: 24 },
    });
  });
  it('借入当场转账，借出车按作业收费；翌日归还', () => {
    let s = dispatchYard();
    s = step(s, {
      type: 'NEGOTIATE_NEIGHBOR',
      payload: { topic: 'borrow_forklift', offerPrice: 78 },
    });
    expect(player(s).cash).toBe(1922);
    expect(s.warehouses['rival-b']!.cash).toBe(2078);
    s = step(s, settle);
    expect(s.park!.ledgers.player[0]).toMatchObject({
      neighborRentSpend: 78,
      cooperationSavings: 22,
      workFees: 0,
      idleFees: 60,
    });
    expect(s.park!.ledgers['rival-b'][0]).toMatchObject({
      rentIncome: 78,
      cooperationSavings: 58,
      workFees: 50,
      idleFees: 30,
    });
    s = step(s, sleep);
    expect(availableCapacitySlots(s.park!.fleets.player)).toBe(4);
    expect(s.park!.fleets['rival-b'].lentToNeighbor).toBe(0);
  });
});

describe('四阶段闸门与收货', () => {
  it('经典状态无园区；晨、昼、晚均可标准订货，开标前锁住经营动作', () => {
    expect(createInitialState(3).park).toBeUndefined();
    rejected(createInitialState(3), pass, 'ERR_WRONG_PHASE');
    let s = step(createParkState(3), {
      type: 'BUY_STANDARD',
      payload: { skuId: 'drink', quantity: 1 },
    });
    rejected(s, { type: 'END_DAY', payload: {} }, 'ERR_WRONG_PHASE');
    rejected(s, { type: 'BUY_SPOT', payload: { skuId: 'drink', quantity: 1 } }, 'ERR_WRONG_PHASE');
    rejected(s, settle, 'ERR_WRONG_PHASE');
    rejected(s, sleep, 'ERR_WRONG_PHASE');
    s = step(s, { type: 'ENTER_BIDDING', payload: {} });
    for (const action of [
      quick,
      { type: 'PUTAWAY', payload: { batchId: 'x', slotId: 'A-1-01', quantity: 1 } },
      { type: 'FULFILL_ORDER', payload: { orderId: 'x', picks: [] } },
      { type: 'SELL_TO_MARKET', payload: { picks: [] } },
      { type: 'BUY_STANDARD', payload: { skuId: 'milk', quantity: 1 } },
      { type: 'RENT_PUBLIC_FORKLIFT', payload: { count: 1 } },
      { type: 'NEGOTIATE_NEIGHBOR', payload: { topic: 'borrow_forklift', offerPrice: 80 } },
      { type: 'RESPOND_NEIGHBOR_REQUEST', payload: { accept: false } },
      settle,
      sleep,
    ] as const)
      rejected(s, action, 'ERR_WRONG_PHASE');
    s = step(s, pass);
    expect(s.park!.phase).toBe('dispatch');
    rejected(s, pass, 'ERR_WRONG_PHASE');
    s = step(s, { type: 'BUY_STANDARD', payload: { skuId: 'drink', quantity: 2 } });
    s = step(s, settle);
    expect(s.day).toBe(1);
    expect(s.park!.phase).toBe('evening');
    rejected(s, settle, 'ERR_WRONG_PHASE');
    rejected(s, quick, 'ERR_WRONG_PHASE');
    const before = player(s).cash;
    s = step(s, { type: 'BUY_STANDARD', payload: { skuId: 'drink', quantity: 3 } });
    expect(player(s).inTransit.map((p) => p.unitCost)).toEqual([11, 11, 10]);
    expect(s.park!.ledgers.player[0]).toMatchObject({
      eveningPurchaseSpend: 30,
      summary: { closingCash: before - 30, purchaseSpend: 3 * 11 + 3 * 10 },
    });
    s = step(s, sleep);
    expect(s.park!.phase).toBe('morning');
    expect(s.day).toBe(2);
    expect(
      player(s)
        .staging.filter((b) => b.skuId === 'drink')
        .map((b) => b.quantity),
    ).toEqual([1, 2, 3]);
    expect(player(s).dailyActivity.purchaseSpend).toBe(0);
    expect(s.warehouses['rival-b']!.summaries).toHaveLength(1);
    expect(
      replayParkActions(
        3,
        {},
        s.actionLog.map((e) => e.action),
      ),
    ).toMatchObject({ ok: true, nextState: s });
  });
  it('快捷上架复用近月台手工动作，全部入架不报部分告警，空月台拒执行', () => {
    const s = createParkState(9);
    freezeDeep(s);
    let manual = step(s, {
      type: 'PUTAWAY',
      payload: { batchId: player(s).staging[0]!.batchId, slotId: 'A-2-02', quantity: 8 },
    });
    manual = step(manual, {
      type: 'PUTAWAY',
      payload: { batchId: player(s).staging[1]!.batchId, slotId: 'B-1-02', quantity: 6 },
    });
    const result = dispatchAction(s, command(s, quick));
    if (!result.ok) throw new Error(result.error.message);
    expect(result.events.some((e) => e.type === 'WARN_PUTAWAY_PARTIAL')).toBe(false);
    expect(player(result.nextState)).toEqual(player(manual));
    expect(result.nextState.park!.activity.player.handledUnits).toBe(14);
    freezeDeep(result.nextState);
    rejected(result.nextState, quick, 'ERR_STAGING_EMPTY');
  });
  it('重货仅用重型空格，部分上架保留余量并发出 WARN_PUTAWAY_PARTIAL，全满后原子拒绝', () => {
    const s = yard(),
      w = player(s),
      oil = w.slots['C-1-01'].batch!;
    w.staging = [{ ...oil, batchId: 'large', quantity: 57 }];
    freezeDeep(s);
    const result = dispatchAction(s, command(s, quick));
    if (!result.ok) throw new Error(result.error.message);
    expect(player(result.nextState).staging).toEqual([{ ...oil, batchId: 'large', quantity: 7 }]);
    expect(player(result.nextState).dailyActivity.putawayFees).toBe((8 + 9 + 9 + 10 + 10) * 4);
    expect(player(result.nextState).cash).toBe(2000 - (8 + 9 + 9 + 10 + 10) * 4);
    expect(result.events.filter((e) => e.type === 'PUTAWAY_COMPLETED')).toHaveLength(5);
    expect(result.events.at(-1)).toEqual({
      type: 'WARN_PUTAWAY_PARTIAL',
      remainingBatches: 1,
      remainingUnits: 7,
    });
    freezeDeep(result.nextState);
    rejected(result.nextState, quick, 'ERR_NO_SUITABLE_SLOT');
  });
  it('混批部分上架时精确汇总剩余批数与总件数', () => {
    const s = yard(),
      w = player(s),
      snack = w.staging[0]!,
      oil = w.slots['C-1-01'].batch!;
    w.staging = [
      snack,
      { ...oil, batchId: 'oil-a', quantity: 53 },
      { ...oil, batchId: 'oil-b', quantity: 4 },
    ];
    const result = dispatchAction(s, command(s, quick));
    if (!result.ok) throw new Error(result.error.message);
    expect(player(result.nextState).staging).toEqual([
      { ...oil, batchId: 'oil-a', quantity: 3 },
      { ...oil, batchId: 'oil-b', quantity: 4 },
    ]);
    expect(result.events.at(-1)).toEqual({
      type: 'WARN_PUTAWAY_PARTIAL',
      remainingBatches: 2,
      remainingUnits: 7,
    });
  });
  it('未完成当日傍晚结账时调用 SLEEP_NEXT_DAY 返回 ERR_WRONG_PHASE 而不抛 TypeError', () => {
    const day1Unsettled = createParkState(3);
    day1Unsettled.park.phase = 'evening';
    freezeDeep(day1Unsettled);
    rejected(day1Unsettled, sleep, 'ERR_WRONG_PHASE');

    const day2Unsettled = step(step(step(createParkState(3), pass), settle), sleep);
    expect(day2Unsettled.day).toBe(2);
    day2Unsettled.park!.phase = 'evening';
    freezeDeep(day2Unsettled);
    rejected(day2Unsettled, sleep, 'ERR_WRONG_PHASE');

    const oneSideMissing = step(step(createParkState(3), pass), settle);
    oneSideMissing.park!.ledgers['rival-b'] = [];
    freezeDeep(oneSideMissing);
    rejected(oneSideMissing, sleep, 'ERR_WRONG_PHASE');

    const missingWarehouse = step(step(createParkState(3), pass), settle);
    delete missingWarehouse.warehouses['rival-b'];
    freezeDeep(missingWarehouse);
    rejected(missingWarehouse, sleep, 'ERR_WRONG_PHASE');
  });
  it('Seed 3 晚间按次晨价订三件饮料，30 元同时记入现金、在途成本和次晨到货', () => {
    const settled = step(step(createParkState(3), pass), settle);
    expect(player(settled).cash).toBe(1730);
    const evening = step(settled, {
      type: 'BUY_STANDARD',
      payload: { skuId: 'drink', quantity: 3 },
    });
    expect(player(evening).cash).toBe(1700);
    expect(player(evening).inTransit[0]).toMatchObject({
      unitCost: 10,
      quantity: 3,
      arrivalDay: 2,
    });
    expect(evening.park!.ledgers.player[0]).toMatchObject({
      eveningPurchaseSpend: 30,
      summary: { closingCash: 1700, purchaseSpend: 30 },
    });
    const playerClosingNw = evening.park!.ledgers.player.at(-1)!.netWorth;
    expect(playerClosingNw).toBe(calculateNetWorth(player(evening)));
    expect(playerClosingNw).toBe(
      1700 + Math.round((10 * 10 + 4 * 60) * 0.85 + 6 * 18 * 0.3 + 30 * 0.95),
    );
    const morning = step(evening, sleep);
    expect(morning.day).toBe(2);
    expect(morning.park!.phase).toBe('morning');
    expect(morning.park!.openingNetWorth).toEqual({
      player: playerClosingNw,
      'rival-b': morning.park!.ledgers['rival-b'].at(-1)!.netWorth,
    });
    expect(player(morning).staging).toContainEqual(
      expect.objectContaining({ skuId: 'drink', quantity: 3, unitCost: 10 }),
    );
  });
  it('只读报价覆盖全品项，与次晨实际行情相符；余额不足按该报价原子拒绝', () => {
    const evening = step(step(createParkState(3), pass), settle);
    player(evening).cash = 30;
    freezeDeep(evening);
    const morning = step(evening, sleep);
    for (const skuId of SKU_IDS) {
      expect(purchaseQuote(evening, skuId, 'BUY_STANDARD')).toEqual({
        priceDay: 2,
        unitCost: morning.market[skuId].purchasePrice,
      });
    }
    const buy = { type: 'BUY_STANDARD', payload: { skuId: 'drink', quantity: 3 } } as const;
    expect(player(step(evening, buy)).cash).toBe(0); // 今日价 11 元，次晨价 10 元。
    rejected(
      evening,
      { ...buy, payload: { ...buy.payload, quantity: 4 } },
      'ERR_INSUFFICIENT_CASH',
    );
    const cherry = { type: 'BUY_STANDARD', payload: { skuId: 'cherry', quantity: 1 } } as const;
    const cash42 = {
      ...evening,
      warehouses: { ...evening.warehouses, player: { ...player(evening), cash: 42 } },
    };
    expect(evening.market.cherry.purchasePrice).toBe(42);
    expect(purchaseQuote(evening, 'cherry', 'BUY_STANDARD').unitCost).toBe(53);
    rejected(cash42, cherry, 'ERR_INSUFFICIENT_CASH');
  });
  it('旧价分界可落在两笔晚间采购之间，继续游玩与整段重放一致', () => {
    const options = { legacyPurchasePricingThroughSeq: 3 };
    const evening = step(step(createParkState(3, options), pass), settle);
    const buy = { type: 'BUY_STANDARD', payload: { skuId: 'drink', quantity: 3 } } as const;
    expect(purchaseQuote(evening, 'drink', buy.type)).toEqual({ unitCost: 11, priceDay: 1 });
    const old = step(evening, buy);
    expect(player(old).cash).toBe(1697);
    expect(purchaseQuote(old, 'drink', buy.type)).toEqual({ unitCost: 10, priceDay: 2 });
    const updated = step(old, buy);
    expect(player(updated).inTransit.map((p) => p.unitCost)).toEqual([11, 10]);
    expect(updated.park!.ledgers.player[0]).toMatchObject({
      eveningPurchaseSpend: 63,
      summary: { purchaseSpend: 63, closingCash: 1667 },
    });
    expect(
      replayParkActions(
        3,
        options,
        updated.actionLog.map((e) => e.action),
      ),
    ).toMatchObject({ ok: true, nextState: updated });
  });
  it.each([
    [2, 2, 10], // 打烊是分界后的第一条命令。
    [3, 1, 11], // 打烊本身仍在旧档分界内。
  ])('B 仓打烊预算、扣款和实收按同一价格，分界 seq=%i', (cutoff, quantity, unitCost) => {
    const evening = step(
      step(createParkState(3, { legacyPurchasePricingThroughSeq: cutoff }), pass),
      settle,
    );
    evening.warehouses['rival-b']!.cash = 220; // 预留 200 元，余下 20 元全部用于首选饮料。
    const morning = step(evening, sleep);
    const b = morning.warehouses['rival-b']!;
    const spend = quantity * unitCost;
    expect(b.cash).toBe(220 - spend);
    expect(b.staging).toContainEqual(
      expect.objectContaining({ skuId: 'drink', unitCost, quantity, receivedDay: 2 }),
    );
    expect(morning.park!.ledgers['rival-b'][0]).toMatchObject({
      eveningPurchaseSpend: spend,
      summary: {
        closingCash: b.cash,
        purchaseSpend: evening.warehouses['rival-b']!.dailyActivity.purchaseSpend + spend,
      },
    });
  });
});
describe('公告板暗标', () => {
  it('相同货单与行情下三种性格独立密封报价，玩家拆项不影响 B 仓底牌', () => {
    const prices = (['reciprocal', 'rational', 'opportunistic'] as const).map((personality) => {
      const s = yard(personality);
      const first = step(s, pass).park!.rushOrder.neighborBid!;
      const next = step(s, {
        type: 'SUBMIT_RUSH_BID',
        payload: { pass: false, goodsBid: 1, serviceBid: 9 },
      });
      expect(next.park!.rushOrder.neighborBid).toBe(first);
      return first;
    });
    expect(prices[0]!).toBeLessThan(prices[1]!);
    expect(prices[1]!).toBeLessThan(prices[2]!);
  });
  it.each([
    [-1, 2],
    [2, -1],
    [0, 0],
    [0.5, 1],
    [201, 0],
    [Infinity, 0],
    [Number.MAX_SAFE_INTEGER + 1, 0],
  ])('拒绝拆项 %s + %s', (goodsBid, serviceBid) => {
    rejected(
      yard(),
      { type: 'SUBMIT_RUSH_BID', payload: { pass: false, goodsBid, serviceBid } },
      'ERR_BID_INVALID',
    );
  });
  it('A 仓低价得标，保留拆项；各行按整元分摊，实收精确，违约金同口径', () => {
    const s = yard(),
      next = step(s, {
        type: 'SUBMIT_RUSH_BID',
        payload: { pass: false, goodsBid: 11, serviceBid: 2 },
      });
    expect(next.park!.rushOrder).toMatchObject({
      winner: 'player',
      playerBid: { goodsBid: 11, serviceBid: 2, totalBid: 13 },
    });
    const rush = player(next).orders.at(-1)!;
    expect(orderRevenue(rush)).toBe(13);
    const ship = {
      type: 'FULFILL_ORDER',
      payload: { orderId: rush.id, picks: [{ slotId: 'A-2-01', quantity: 4 }] },
    } as const;
    expect(
      previewOutbound(next, command(next, ship) as Extract<GameAction, { type: 'FULFILL_ORDER' }>),
    ).toMatchObject({ revenue: 13 });
    expect(player(step(next, ship)).cash).toBe(2000 + 13 - 4);
    expect(player(step(next, settle)).summaries[0]!.penalties).toBe(3);
  });
  it('B 低价或独家中标，双方放弃则流拍，平价先比历史履约率', () => {
    const s = yard();
    const b = step(s, pass);
    const bid = b.park!.rushOrder.neighborBid!;
    expect(bid).toBeGreaterThan(0);
    expect(b.park!.rushOrder.winner).toBe('rival-b');
    expect(orderRevenue(b.warehouses['rival-b']!.orders.at(-1)!)).toBe(bid);
    const offer = (total: number) =>
      ({
        type: 'SUBMIT_RUSH_BID',
        payload: { pass: false, goodsBid: total, serviceBid: 0 },
      }) as const;
    expect(step(s, offer(bid + 1)).park!.rushOrder.winner).toBe('rival-b');
    const tie = step(s, offer(bid));
    expect(tie.rngState).not.toBe(s.rngState);
    expect(step(s, offer(bid))).toEqual(tie);
    player(s).orders.push({ ...order('past'), status: 'fulfilled' });
    expect(step(s, offer(bid)).park!.rushOrder.winner).toBe('player');
    s.park.rushOrder.ceilingPrice = 1;
    const expired = step(s, pass);
    expect(expired.park!.rushOrder).toMatchObject({
      winner: null,
      playerBid: null,
      neighborBid: null,
    });
    expect(expired.warehouses['rival-b']!.orders).toHaveLength(0);
  });
});
