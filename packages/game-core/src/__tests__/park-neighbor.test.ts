import { describe, it, expect } from 'vitest';
import { dispatchAction, getNeighborObservation } from '../index.js';
import type { GameState, NeighborPersonality } from '../index.js';
import { command, player, step, rejected, freezeDeep } from './helpers.js';
import { dispatchYard, order, pass, settle, sleep, yard } from './park-fixtures.js';
const borrow = (offerPrice: number) =>
  ({ type: 'NEGOTIATE_NEIGHBOR', payload: { topic: 'borrow_forklift', offerPrice } }) as const;
const buy = (quantity: number, offerUnitPrice: number) =>
  ({
    type: 'NEGOTIATE_NEIGHBOR',
    payload: { topic: 'buy_stock', skuId: 'drink', quantity, offerUnitPrice },
  }) as const;
const sell = (quantity: number, askUnitPrice: number) =>
  ({
    type: 'NEGOTIATE_NEIGHBOR',
    payload: { topic: 'sell_expiring', slotId: 'B-1-01', quantity, askUnitPrice },
  }) as const;
const respond = (askPrice: number) =>
  ({ type: 'RESPOND_NEIGHBOR_REQUEST', payload: { accept: true, askPrice } }) as const;
const neighbor = (s: GameState) => s.park!.neighbor;
function borrowRequest() {
  const s = yard('reciprocal');
  s.warehouses['rival-b']!.orders = Array.from({ length: 5 }, (_, i) => order('due' + i));
  return step(s, pass);
}
// 构造次日 B 仓没有排车任务的报价窗口。
function quietNextDay(state: GameState) {
  const morning = step(step(state, settle), sleep);
  morning.warehouses['rival-b']!.orders = morning.warehouses['rival-b']!.orders.filter(
    (o) => o.status !== 'open',
  );
  return step(morning, {
    type: 'SUBMIT_RUSH_BID',
    payload: { pass: false, goodsBid: 1, serviceBid: 0 },
  });
}
describe('矮围栏与心理价', () => {
  it('围栏白名单只提供车位、占格、临期、心情和求助数量', () => {
    const s = borrowRequest(),
      b = s.warehouses['rival-b']!;
    b.slots['B-1-01'].batch!.remainingDays = 1;
    freezeDeep(s);
    expect(getNeighborObservation(s)).toStrictEqual({
      idleForklifts: 0,
      mood: 'neutral',
      rackFill: {
        ambient: { occupied: 1, total: 12, expiringFresh: false },
        chilled: { occupied: 1, total: 6, expiringFresh: true },
        heavy: { occupied: 1, total: 6, expiringFresh: false },
      },
      activeRequest: { topic: 'borrow_forklift', quantity: 1 },
    });
    expect(getNeighborObservation(s).activeRequest).not.toBe(neighbor(s).activeRequest);
  });
  it.each([
    ['rational', 78],
    ['reciprocal', 68],
    ['opportunistic', 66],
  ] as [NeighborPersonality, number][])('%s 的首轮借车还价为 %i', (personality, expected) => {
    const s = dispatchYard(personality);
    const result = dispatchAction(s, command(s, borrow(10)));
    expect(result).toMatchObject({
      ok: true,
      parkEvents: [{ type: 'NEIGHBOR_COUNTER', topic: 'borrow_forklift', price: expected }],
    });
    const next = step(s, borrow(10));
    expect(neighbor(next).todayTalks.borrow_forklift).toEqual({
      rounds: 1,
      lastCounter: expected,
      closed: false,
    });
    const closed = step(next, borrow(11));
    expect(neighbor(closed).todayTalks.borrow_forklift.closed).toBe(true);
    rejected(closed, borrow(100), 'ERR_NEGOTIATION_CLOSED');
    expect(closed.warehouses).toEqual(s.warehouses);
    expect(neighbor(closed).todayTalks.buy_stock.rounds).toBe(0);
  });
  it('周老板在发运压力超四格时抬价；老陈不受信任或压力影响', () => {
    for (const personality of ['opportunistic', 'rational'] as const) {
      const s = dispatchYard(personality);
      neighbor(s).trust = -85;
      player(s).orders.push(order('oil1', 'oil'), order('oil2', 'oil'));
      const next = step(s, borrow(20));
      expect(neighbor(next).todayTalks.borrow_forklift.lastCounter).toBe(
        personality === 'rational' ? 78 : 92,
      );
    }
  });
  it('无闲车、现金不足、非法报价均保持原状', () => {
    const s = dispatchYard();
    rejected(s, borrow(-1), 'ERR_INVALID_PRICE');
    rejected(s, borrow(2001), 'ERR_INSUFFICIENT_CASH');
    s.park!.fleets['rival-b'].usedWorkloadSlots = 3;
    rejected(s, borrow(100), 'ERR_NEIGHBOR_NO_FORKLIFT');
  });
});
describe('双方货物交易', () => {
  it('买货与匀鲜各自计轮，连续两轮未成原价退场，下一轮明确拒绝', () => {
    let s = dispatchYard();
    player(s).slots['B-1-01'].batch!.remainingDays = 1;
    const before = s.warehouses;
    for (const offer of [buy(1, 0), sell(1, 150)]) {
      s = step(s, offer);
      expect(neighbor(s).todayTalks[offer.payload.topic]).toMatchObject({
        rounds: 1,
        closed: false,
      });
      s = step(s, offer);
      expect(neighbor(s).todayTalks[offer.payload.topic]).toMatchObject({
        rounds: 2,
        closed: true,
      });
      rejected(s, offer, 'ERR_NEGOTIATION_CLOSED');
    }
    expect(s.warehouses).toEqual(before);
  });
  it('保留 B 当日履约数量；买余货收进月台，保留寿命并支付实际拣选费', () => {
    let s = dispatchYard();
    s.warehouses['rival-b']!.orders = [order('reserved', 'drink', 8)];
    rejected(s, buy(3, 25), 'ERR_NEIGHBOR_NO_STOCK');
    rejected(s, buy(1, 2001), 'ERR_INSUFFICIENT_CASH');
    rejected(s, buy(0, 30), 'ERR_INVALID_QUANTITY');
    s = step(s, buy(2, 1));
    const price = neighbor(s).todayTalks.buy_stock.lastCounter!;
    s = step(s, buy(2, price));
    expect(player(s).cash).toBe(2000 - 2 * price);
    expect(player(s).staging.at(-1)).toMatchObject({
      skuId: 'drink',
      quantity: 2,
      remainingDays: 28,
      unitCost: price,
    });
    const b = s.warehouses['rival-b']!;
    expect(b.slots['A-2-01'].batch!.quantity).toBe(8);
    expect(b.cash).toBe(2000 + price * 2 - 4);
    expect(b.dailyActivity).toMatchObject({ pickingFees: 4, totalSteps: 4, revenue: price * 2 });
    rejected(s, buy(1, price), 'ERR_NEGOTIATION_CLOSED');
  });
  it('月台余货交易保留来源余量，无货架拣选费', () => {
    const s = dispatchYard();
    const next = step(s, {
      type: 'NEGOTIATE_NEIGHBOR',
      payload: { topic: 'buy_stock', skuId: 'cherry', quantity: 2, offerUnitPrice: 100 },
    });
    expect(next.warehouses['rival-b']!.staging.find((b) => b.skuId === 'cherry')!.quantity).toBe(4);
    expect(next.warehouses['rival-b']!.dailyActivity.pickingFees).toBe(0);
    expect(player(next).staging.at(-1)).toMatchObject({
      quantity: 2,
      remainingDays: 4,
      unitCost: 100,
    });
  });
  it('跨仓转移保留受潮折损和来源余量', () => {
    const state = dispatchYard();
    const source = state.warehouses['rival-b']!.staging.find((b) => b.skuId === 'snack')!;
    source.humidityLossPercent = 10;
    const next = step(state, {
      type: 'NEGOTIATE_NEIGHBOR',
      payload: { topic: 'buy_stock', skuId: 'snack', quantity: 2, offerUnitPrice: 100 },
    });
    expect(player(next).staging.at(-1)).toMatchObject({
      skuId: 'snack',
      quantity: 2,
      humidityLossPercent: 10,
    });
    expect(
      next.warehouses['rival-b']!.staging.find((b) => b.batchId === source.batchId),
    ).toMatchObject({ quantity: source.quantity - 2, humidityLossPercent: 10 });
  });
  it('只匀剩一天鲜货，数量、折价空间、买家现金均受约束', () => {
    let s = dispatchYard();
    rejected(s, sell(1, 1), 'ERR_NOT_EXPIRING');
    player(s).slots['B-1-01'].batch!.remainingDays = 1;
    rejected(s, sell(7, 5), 'ERR_INSUFFICIENT_STOCK');
    rejected(s, sell(2, 1001), 'ERR_INSUFFICIENT_CASH');
    s = step(s, sell(2, 100));
    const limit = neighbor(s).todayTalks.sell_expiring.lastCounter!;
    s = step(s, sell(2, limit));
    expect(player(s).cash).toBe(2000 + 2 * limit - 10);
    expect(s.warehouses['rival-b']!.staging.at(-1)).toMatchObject({
      skuId: 'milk',
      remainingDays: 1,
      quantity: 2,
      unitCost: limit,
    });
    expect(player(s).slots['B-1-01'].batch!.quantity).toBe(4);
  });
});
describe('主动求助与跨日记忆', () => {
  it('己方车已全部占用时拒绝出借；明确让利可修复冷淡关系', () => {
    let s = borrowRequest();
    s.park!.fleets.player.usedWorkloadSlots = 3;
    rejected(s, respond(1), 'ERR_INSUFFICIENT_CAPACITY');
    s = borrowRequest();
    neighbor(s).trust = -50;
    s = step(s, respond(20));
    expect(neighbor(s).trust).toBe(-25);
    const next = step(quietNextDay(s), borrow(90));
    expect(next.park!.fleets.player.borrowedFromNeighbor).toBe(1);
  });
  it('高价成交降信任，次日计数归零、借价上升，反复狠宰后拒借', () => {
    let s = borrowRequest();
    expect(neighbor(s).activeRequest).toEqual({ topic: 'borrow_forklift', quantity: 1 });
    s = step(s, respond(150));
    const limit = neighbor(s).todayTalks.respond_request.lastCounter!;
    s = step(s, respond(limit));
    expect(neighbor(s).trust).toBe(-35);
    expect(s.park!.fleets.player.lentToNeighbor).toBe(1);
    expect(s.park!.fleets['rival-b'].borrowedFromNeighbor).toBe(1);
    expect(neighbor(s).memory[0]).toMatchObject({ day: 1, trustChange: -35, price: limit });
    rejected(s, respond(1), 'ERR_NEGOTIATION_CLOSED');
    const quoted = step(quietNextDay(s), borrow(60));
    expect(neighbor(quoted).todayTalks.borrow_forklift.lastCounter).toBe(92);
    s = step(step(s, settle), sleep);
    expect(neighbor(s).trust).toBe(-35);
    expect(neighbor(s).todayTalks.respond_request).toEqual({
      rounds: 0,
      closed: false,
      lastCounter: null,
    });
    s.warehouses['rival-b']!.orders = Array.from({ length: 5 }, (_, i) =>
      order('short' + i, 'drink', 1, 2),
    );
    s = step(s, pass);
    rejected(s, borrow(100), 'ERR_NEIGHBOR_NO_FORKLIFT');
    s = step(s, respond(150));
    s = step(s, respond(neighbor(s).todayTalks.respond_request.lastCounter!));
    expect(neighbor(s).trust).toBe(-70);
    s = step(quietNextDay(s), borrow(100));
    expect(neighbor(s).memory.at(-1)).toMatchObject({
      topic: 'borrow_forklift',
      outcome: 'refused',
    });
    expect(s.park!.fleets.player.borrowedFromNeighbor).toBe(0);
  });
  it('公道援助提高信任，随后按熟人底价借车', () => {
    const s = step(borrowRequest(), respond(40));
    expect(neighbor(s).trust).toBe(25);
    const next = step(quietNextDay(s), borrow(46));
    expect(next.park!.fleets.player.borrowedFromNeighbor).toBe(1);
  });
  it('求助卖货按整笔开价，校验清单，成交计费且命令保存拣选快照', () => {
    const initial = yard('reciprocal'),
      b = initial.warehouses['rival-b']!;
    b.orders = [order('milk-short', 'milk', 8)];
    initial.park.rushOrder.ceilingPrice = 1;
    let s = step(initial, pass);
    expect(neighbor(s).activeRequest).toEqual({ topic: 'buy_stock', quantity: 2, skuId: 'milk' });
    rejected(s, respond(30), 'ERR_EMPTY_PICKS');
    rejected(s, respond(9999), 'ERR_INSUFFICIENT_CASH');
    const ask = (picks: { slotId: 'A-2-01' | 'B-1-01'; quantity: number }[], askPrice = 30) =>
      ({ type: 'RESPOND_NEIGHBOR_REQUEST', payload: { accept: true, askPrice, picks } }) as const;
    rejected(s, ask([{ slotId: 'B-1-01', quantity: 1 }]), 'ERR_ORDER_MISMATCH');
    rejected(s, ask([{ slotId: 'A-2-01', quantity: 2 }]), 'ERR_ORDER_MISMATCH');
    const picks = [{ slotId: 'B-1-01' as const, quantity: 2 }];
    s = step(s, ask(picks, 150));
    s = step(s, ask(picks));
    picks[0]!.quantity = 6;
    expect(s.actionLog.at(-1)!.action.payload).toMatchObject({ picks: [{ quantity: 2 }] });
    expect(player(s).cash).toBe(2020);
    expect(player(s).dailyActivity).toMatchObject({ totalSteps: 10, pickingFees: 10, revenue: 30 });
    expect(s.warehouses['rival-b']!.cash).toBe(1970);
    expect(s.warehouses['rival-b']!.staging.at(-1)).toMatchObject({
      remainingDays: 2,
      quantity: 2,
      unitCost: 15,
    });
    expect(neighbor(s).trust).toBe(25);
    s = step(s, settle);
    expect(s.warehouses['rival-b']!.orders.find((o) => o.id === 'milk-short')!.status).toBe(
      'fulfilled',
    );
  });
  it('拒绝求助或连续两轮超价均关闭，该日不再开第三轮', () => {
    const s = borrowRequest();
    const none = dispatchYard();
    rejected(none, respond(1), 'ERR_NO_ACTIVE_REQUEST');
    const no = step(s, { type: 'RESPOND_NEIGHBOR_REQUEST', payload: { accept: false } });
    expect(neighbor(no).activeRequest).toBeNull();
    const done = step(step(s, respond(101)), respond(102));
    expect(neighbor(done).activeRequest).toBeNull();
    expect(neighbor(done).todayTalks.respond_request.rounds).toBe(2);
    rejected(done, respond(20), 'ERR_NEGOTIATION_CLOSED');
  });
});
