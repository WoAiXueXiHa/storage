import { createParkState } from '../index.js';
import type { CustomerOrder, GameState, NeighborPersonality, SkuId } from '../index.js';
import { step } from './helpers.js';
export const pass = { type: 'SUBMIT_RUSH_BID', payload: { pass: true } } as const;
export const settle = { type: 'SETTLE_EVENING', payload: {} } as const;
export const sleep = { type: 'SLEEP_NEXT_DAY', payload: {} } as const;
export const quick = { type: 'QUICK_PUTAWAY', payload: {} } as const;
export function order(id: string, skuId: SkuId = 'drink', quantity = 1, day = 1): CustomerOrder {
  return {
    id,
    createdDay: day,
    dueDay: day,
    status: 'open',
    items: [{ skuId, quantity, unitPrice: 25 }],
  };
}
export function yard(personality: NeighborPersonality = 'rational') {
  const state = createParkState(31, { personality });
  for (const w of Object.values(state.warehouses)) w.orders = [];
  state.park.rushOrder = {
    ...state.park.rushOrder,
    items: [{ skuId: 'drink', quantity: 4 }],
    ceilingPrice: 200,
  };
  return state;
}
export function dispatchYard(personality: NeighborPersonality = 'rational'): GameState {
  return step(yard(personality), {
    type: 'SUBMIT_RUSH_BID',
    payload: { pass: false, goodsBid: 1, serviceBid: 0 },
  });
}
