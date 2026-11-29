import { describe, expect, it } from 'vitest';
import { createInitialState, dispatchAction, replayActions } from '../index.js';
import type { GameAction, GameState } from '../index.js';
import { command, end, freezeDeep, player, step } from './helpers.js';

describe('日结与流水账', () => {
  it('先结当夜滞留、违约、运维和报废，再生成汇总、到货及次日订单', () => {
    let state = createInitialState(36);
    const standard = state.market.milk.purchasePrice;
    const spot = state.market.milk.spotPrice;
    const oilRevenue = state.market.oil.marketPrice;
    state = step(state, { type: 'BUY_STANDARD', payload: { skuId: 'milk', quantity: 1 } });
    const inTransit = player(state).inTransit[0]!;
    state = step(state, { type: 'BUY_SPOT', payload: { skuId: 'milk', quantity: 2 } });
    state = step(state, {
      type: 'PUTAWAY',
      payload: { batchId: 'initial-snack', slotId: 'B-1-02', quantity: 2 },
    });
    state = step(state, {
      type: 'PUTAWAY',
      payload: { batchId: 'initial-cherry', slotId: 'A-2-03', quantity: 3 },
    });
    state = step(state, {
      type: 'SELL_TO_MARKET',
      payload: { picks: [{ slotId: 'C-1-01', quantity: 1 }] },
    });
    state = step(state, {
      type: 'FULFILL_ORDER',
      payload: { orderId: 'order-1-1', picks: [{ slotId: 'A-2-01', quantity: 4 }] },
    });
    freezeDeep(state);
    const result = dispatchAction(state, command(state, end));
    if (!result.ok) throw new Error(result.error.message);
    const day2 = result.nextState;
    const wh = player(day2);
    const purchaseSpend = standard + 2 * spot;
    const revenue = 72 + oilRevenue;
    const closingCash = 1500 + revenue - purchaseSpend - 16 - 36 - 30 - 16 - 4 - 30 - 19;
    const summary = {
      day: 1,
      revenue,
      purchaseSpend,
      putawayFees: 16,
      pickingFees: 36,
      totalSteps: 36,
      fifoViolations: 0,
      baseFee: 30,
      chilledFees: 16,
      heavyFees: 4,
      stagingFees: 30,
      penalties: 19,
      expiredUnits: 2,
      expiredValue: 2 * spot,
      slotUtilization: 5 / 24,
      closingCash,
    };
    expect(wh.summaries).toEqual([summary]);
    expect(wh.cash).toBe(closingCash);
    expect(wh.dailyActivity).toEqual(player(createInitialState(36)).dailyActivity);
    expect(wh.orders.slice(0, 3).map((o) => o.status)).toEqual(['fulfilled', 'expired', 'open']);
    expect(wh.staging.map((b) => [b.skuId, b.remainingDays])).toEqual([
      ['snack', 13],
      ['cherry', 1],
      ['milk', 3],
    ]);
    expect(result.events).toEqual([
      { type: 'DAY_ENDED', summary },
      {
        type: 'BATCH_RECEIVED',
        batch: expect.objectContaining({ batchId: inTransit.id, remainingDays: 3, receivedDay: 2 }),
      },
    ]);
    const day3 = player(step(day2, end));
    expect(day3.summaries[1]).toMatchObject({
      stagingFees: 30,
      chilledFees: 16,
      heavyFees: 4,
      slotUtilization: 3 / 24,
      expiredUnits: 13,
      expiredValue: 6 * 50 + 6 * 18 + standard,
    });
    expect(day3.slots['B-1-01'].batch).toBeNull();
    expect(day3.slots['A-2-03'].batch).toBeNull();
    expect(day3.orders[2]!.status).toBe('expired');
  });
});

describe('不可变派发、序列化与重放', () => {
  const actions: GameAction[] = [
    { actionId: '1', type: 'BUY_STANDARD', payload: { skuId: 'milk', quantity: 3 } },
    { actionId: '2', type: 'BUY_SPOT', payload: { skuId: 'oil', quantity: 1 } },
    {
      actionId: '3',
      type: 'PUTAWAY',
      payload: { batchId: 'purchase-2', slotId: 'C-1-06', quantity: 1 },
    },
    {
      actionId: '4',
      type: 'FULFILL_ORDER',
      payload: { orderId: 'order-1-1', picks: [{ slotId: 'A-2-01', quantity: 4 }] },
    },
    {
      actionId: '5',
      type: 'SELL_TO_MARKET',
      payload: { picks: [{ slotId: 'C-1-06', quantity: 1 }] },
    },
    { actionId: '6', ...end },
    { actionId: '7', ...end },
  ];

  it('每步均可冻结输入并 JSON 往返，与相同 seed 的日志重放严格相等', () => {
    const seed = 85;
    let state = createInitialState(seed);
    expect(replayActions(seed, [])).toStrictEqual({ ok: true, nextState: state, events: [] });
    for (const [index, action] of actions.entries()) {
      freezeDeep(state);
      freezeDeep(action);
      const result = dispatchAction(state, action);
      if (!result.ok) throw new Error(result.error.message);
      expect(result.nextState.version).toBe(index + 1);
      expect(result.nextState.actionLog.at(-1)).toEqual({
        seq: index + 1,
        day: state.day,
        warehouseId: 'player',
        action,
      });
      expect(result.nextState.actionLog).toHaveLength(index + 1);
      const restored: GameState = JSON.parse(JSON.stringify(result.nextState));
      expect(restored).toStrictEqual(result.nextState);
      expect(
        replayActions(
          seed,
          restored.actionLog.map((e) => e.action),
        ),
      ).toStrictEqual(result);
      state = restored;
    }
  });

  it('重放遇到非法动作立即返回同一错误', () => {
    const invalid: GameAction = {
      actionId: 'bad',
      type: 'BUY_STANDARD',
      payload: { skuId: 'oil', quantity: -1 },
    };
    const seed = 6;
    const state = step(createInitialState(seed), actions[0]!);
    expect(replayActions(seed, [actions[0]!, invalid, ...actions])).toStrictEqual(
      dispatchAction(state, invalid),
    );
  });

  it('调用方编辑旧清单不会改写成功动作的日志', () => {
    const picks = [{ slotId: 'A-2-01' as const, quantity: 1 }];
    const state = step(createInitialState(2), { type: 'SELL_TO_MARKET', payload: { picks } });
    picks[0]!.quantity = 9;
    expect(state.actionLog[0]!.action.payload).toEqual({
      picks: [{ slotId: 'A-2-01', quantity: 1 }],
    });
  });
});
