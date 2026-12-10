import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import {
  createParkState,
  dispatchAction,
  recommendBatchFifoPicks,
  type GameAction,
} from '@storage/game-core';
import { Bill, useTransactions } from '../../Ledger';
import { ParkStorageAdapter, type SaveFileV2 } from '../../persistence/parkStorageAdapter';

function DayOne({ state }: Pick<SaveFileV2, 'state'>) {
  const rows = useTransactions(state).get(1);
  return createElement(Bill, { ledger: state.park.ledgers.player[0]!, transactions: rows });
}

it.each([
  {
    seed: 1501946049,
    ids: ['order-player-1-1', 'order-player-1-2'],
    amounts: [540, 280],
    channels: ['老单', '老单'],
    bid: 550,
  },
  {
    seed: 3,
    ids: ['order-player-1-2', 'rush-1'],
    amounts: [90, 13],
    channels: ['老单', '急单'],
    bid: 13,
  },
])(
  'Seed $seed 波次逐单对账，晚间、次日及重新导入后的日账一致',
  ({ seed, ids, amounts, channels, bid }) => {
    let state = createParkState(seed);
    function act(action: GameAction) {
      const r = dispatchAction(state, action);
      if (!r.ok) throw Error(r.error.message);
      state = r.nextState as typeof state;
    }
    act({ type: 'QUICK_PUTAWAY', actionId: 'put', payload: {} });
    act({
      type: 'SUBMIT_RUSH_BID',
      actionId: 'bid',
      payload: { pass: false, goodsBid: bid, serviceBid: 0 },
    });
    const picks = recommendBatchFifoPicks(
      state,
      ids.map((id) => state.warehouses.player!.orders.find((o) => o.id === id)!),
    );
    act({ type: 'FULFILL_BATCH_ORDERS', actionId: 'wave', payload: { orderIds: ids, picks } });
    act({ type: 'SETTLE_EVENING', actionId: 'close', payload: {} });
    const markup = () => renderToStaticMarkup(createElement(DayOne, { state }));
    const evening = markup();
    for (const [index, id] of ids.entries()) {
      const channelMarkup = evening.split(`<b>${channels[index]}</b>`)[1]!.split('</div>')[0];
      expect(channelMarkup).toContain(`${id} · 波次 #3 · 收入 ¥${amounts[index]}`);
    }
    const ledger = state.park.ledgers.player[0]!;
    expect(ledger.summary.revenue).toBe(amounts[0]! + amounts[1]!);
    expect(ledger.pickingTrips).toBe(1);
    if (seed === 1501946049) expect(ledger.summary.pickingFees).toBe(46);
    act({ type: 'SLEEP_NEXT_DAY', actionId: 'sleep', payload: {} });
    expect(markup()).toBe(evening);
    const adapter = new ParkStorageAdapter(() => ({
      setItem() {},
      getItem() {
        return null;
      },
      removeItem() {},
    }));
    state = adapter.importJson(adapter.exportJson({ formatVersion: 2, seed, state })).state;
    expect(markup()).toBe(evening);
  },
);
