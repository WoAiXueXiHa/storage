import { PARK_ECONOMY } from '../config/park.js';
import { initializePark, executePark } from './park/rules.js';
import { evaluatePerformance } from './park/evaluation.js';
import { ECONOMY } from '../config/economy.js';
import { LAYOUT } from '../config/layout.js';
import { SKUS } from '../config/skus.js';
import { generateDay } from './market.js';
import { endDay } from './rules/dayEnd.js';
import { outbound } from './rules/outbound.js';
import { purchase } from './rules/purchase.js';
import { putaway } from './rules/storage.js';
import { emptyActivity, failure } from './state.js';
import type {
  ActionResult,
  GameAction,
  GameState,
  InventoryBatch,
  ParkOptions,
  SkuId,
  WarehouseState,
} from './types.js';

export function createInitialState(seed: number): GameState {
  const day = 1;
  const { market, orders, rngState } = generateDay(day, seed >>> 0);
  const slots = Object.fromEntries(
    LAYOUT.map((slot) => [slot.id, { ...slot, batch: null }]),
  ) as WarehouseState['slots'];
  function initialBatch(
    skuId: SkuId,
    quantity: number,
    remainingDays = SKUS[skuId].shelfLifeDays,
  ): InventoryBatch {
    return {
      batchId: `initial-${skuId}`,
      skuId,
      quantity,
      unitCost: SKUS[skuId].basePurchasePrice,
      remainingDays,
      receivedDay: day,
    };
  }
  slots['A-2-01'].batch = initialBatch('drink', 10, 28);
  slots['B-1-01'].batch = initialBatch('milk', 6, 2);
  slots['C-1-01'].batch = initialBatch('oil', 4, 28);
  return {
    day,
    version: 0,
    rngState,
    activeWarehouseId: 'player',
    market,
    actionLog: [],
    warehouses: {
      player: {
        cash: ECONOMY.initialCash,
        slots,
        staging: [initialBatch('snack', 8), initialBatch('cherry', 6)],
        inTransit: [],
        orders,
        dailyActivity: emptyActivity(),
        summaries: [],
      },
    },
  };
}

export function createParkState(seed: number, options: ParkOptions = {}) {
  return initializePark(createInitialState(seed), seed, options);
}

function execute(state: GameState, action: GameAction): ActionResult {
  if (state.park) return executePark(state, action);
  switch (action.type) {
    case 'BUY_STANDARD':
    case 'BUY_SPOT':
      return purchase(state, action);
    case 'PUTAWAY':
      return putaway(state, action.payload);
    case 'FULFILL_ORDER':
    case 'FULFILL_BATCH_ORDERS':
    case 'SELL_TO_MARKET':
      return outbound(state, action);
    case 'END_DAY':
      return endDay(state);
    default:
      return failure('ERR_WRONG_PHASE', '该动作仅适用于双仓园区');
  }
}

// 保存命令的值快照，调用方后续编辑原拣货清单不会改写历史。
function copyCommand(action: GameAction): GameAction {
  const copy = { ...action };
  copy.payload = { ...action.payload };
  if (
    copy.type === 'FULFILL_BATCH_ORDERS' ||
    copy.type === 'FULFILL_ORDER' ||
    copy.type === 'SELL_TO_MARKET'
  ) {
    const shelf = {
      picks: copy.payload.picks.map((p) => ({ ...p })),
      ...(copy.payload.routing !== undefined && { routing: copy.payload.routing }),
    };
    if (copy.type === 'SELL_TO_MARKET') return { ...copy, payload: shelf };
    const lots = copy.payload.stagingPicks;
    const shipment = {
      ...shelf,
      ...(lots !== undefined && { stagingPicks: lots.map((p) => ({ ...p })) }),
    };
    return copy.type === 'FULFILL_ORDER'
      ? { ...copy, payload: { ...shipment, orderId: copy.payload.orderId } }
      : { ...copy, payload: { ...shipment, orderIds: [...copy.payload.orderIds] } };
  }
  if (copy.type === 'RESPOND_NEIGHBOR_REQUEST' && copy.payload.accept && copy.payload.picks) {
    copy.payload = { ...copy.payload, picks: copy.payload.picks.map((p) => ({ ...p })) };
  }
  return copy;
}

export function applyCommand(state: GameState, action: GameAction): ActionResult {
  const result = execute(state, action);
  if (!result.ok) return result;
  const seq = state.version + 1;
  const entry = {
    seq,
    day: state.day,
    warehouseId: state.activeWarehouseId,
    action: copyCommand(action),
  };
  return {
    ...result,
    nextState: { ...result.nextState, version: seq, actionLog: [...state.actionLog, entry] },
  };
}

export function dispatchAction(state: GameState, action: GameAction): ActionResult {
  const result = applyCommand(state, action);
  if (result.ok && action.type === 'SLEEP_NEXT_DAY' && state.day % PARK_ECONOMY.seasonDays === 0) {
    const next = result.nextState,
      park = next.park!;
    return {
      ...result,
      nextState: {
        ...next,
        park: { ...park, reports: [...park.reports, evaluatePerformance(next)] },
      },
    };
  }
  return result;
}
// 重放返回最后一步的完整结果；遇到失败则在该动作停止。
export function replayActions(seed: number, actions: readonly GameAction[]): ActionResult {
  return replay(createInitialState(seed), actions);
}
export function replayParkActions(
  seed: number,
  options: ParkOptions,
  actions: readonly GameAction[],
): ActionResult {
  return replay(createParkState(seed, options), actions);
}
function replay(initial: GameState, actions: readonly GameAction[]): ActionResult {
  let result: ActionResult = { ok: true, nextState: initial, events: [] };
  for (const action of actions) {
    result = dispatchAction(result.nextState, action);
    if (!result.ok) return result;
  }
  return result;
}
