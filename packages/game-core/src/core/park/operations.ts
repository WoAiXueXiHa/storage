import { activeWarehouse, failure } from '../state.js';
import { outbound, resolveOutboundOrders, ordersRevenue } from '../rules/outbound.js';
import { putaway, quickPutaway } from '../rules/storage.js';
import { calculateOrderWorkload, availableCapacitySlots } from './workload.js';
import type {
  ActionResult,
  GameState,
  OutboundAction,
  ParkDailyActivity,
  ParkWarehouseId,
  PutawayPayload,
} from '../types.js';

// Only complete post-migration operating days have a known trip denominator.
export function tracksTripStatistics(state: GameState) {
  const cutoff = state.park!.legacyStatisticsThroughSeq;
  if (cutoff === 0) return true;
  if (state.version < cutoff) return false;
  const lastLegacy = state.actionLog[cutoff - 1]!;
  return lastLegacy.day < state.day || lastLegacy.action.type === 'SLEEP_NEXT_DAY';
}
export function recordActivity(
  state: GameState,
  owner: ParkWarehouseId,
  delta: Partial<ParkDailyActivity>,
): GameState {
  const park = state.park!;
  const activity = { ...park.activity[owner] };
  for (const key of Object.keys(delta) as (keyof ParkDailyActivity)[]) {
    if (key === 'violatingTrips') {
      if (tracksTripStatistics(state))
        activity.violatingTrips = (activity.violatingTrips ?? 0) + delta[key]!;
    } else activity[key] += delta[key]!;
  }
  return { ...state, park: { ...park, activity: { ...park.activity, [owner]: activity } } };
}
export function parkPutaway(state: GameState, payload?: PutawayPayload): ActionResult {
  const result = payload ? putaway(state, payload) : quickPutaway(state);
  if (!result.ok) return result;
  let handledUnits = 0,
    temperatureViolations = 0;
  for (const event of result.events) {
    if (event.type === 'PUTAWAY_COMPLETED') handledUnits += event.quantity;
    if (event.type === 'WARN_CHILLED_MISPLACED') temperatureViolations++;
  }
  return {
    ...result,
    nextState: recordActivity(result.nextState, state.activeWarehouseId as ParkWarehouseId, {
      handledUnits,
      temperatureViolations,
    }),
  };
}
export function parkOutbound(state: GameState, action: OutboundAction): ActionResult {
  const owner = state.activeWarehouseId as ParkWarehouseId;
  const park = state.park!;
  const fleet = park.fleets[owner];
  const resolved = resolveOutboundOrders(activeWarehouse(state), action);
  if (!resolved.ok) return resolved;
  const workload = resolved.orders.reduce(
    (sum, order) => sum + calculateOrderWorkload(order.items, order.id.startsWith('rush-')),
    0,
  );
  if (workload > 0 && fleet.usedWorkloadSlots + workload > availableCapacitySlots(fleet))
    return failure('ERR_INSUFFICIENT_CAPACITY', '剩余叉车班次不足');
  const result = outbound(state, action);
  if (!result.ok) return result;
  const stagingPicks = action.type === 'SELL_TO_MARKET' ? [] : (action.payload.stagingPicks ?? []);
  const wh = activeWarehouse(state);
  const lots = [
    ...action.payload.picks.map((p) => ({
      batch: wh.slots[p.slotId].batch!,
      quantity: p.quantity,
    })),
    ...stagingPicks.map((p) => ({
      batch: wh.staging.find((b) => b.batchId === p.batchId)!,
      quantity: p.quantity,
    })),
  ];
  const lotQuality = { ...park.lotQuality };
  let shippedDefects = 0;
  let units = 0;
  for (const { batch, quantity } of lots) {
    units += quantity;
    const quality = lotQuality[batch.batchId];
    if (!quality) continue;
    const defects = Math.ceil((quality.hiddenDefects * quantity) / batch.quantity);
    shippedDefects += defects;
    if (quantity === batch.quantity) delete lotQuality[batch.batchId];
    else lotQuality[batch.batchId] = { ...quality, hiddenDefects: quality.hiddenDefects - defects };
  }
  const claim = Math.round(shippedDefects * (ordersRevenue(resolved.orders) / units) * 2.5);
  const shipped = activeWarehouse(result.nextState);
  const fleets = {
    ...park.fleets,
    [owner]: { ...fleet, usedWorkloadSlots: fleet.usedWorkloadSlots + workload },
  };
  return {
    ...result,
    nextState: recordActivity(
      {
        ...result.nextState,
        warehouses: {
          ...result.nextState.warehouses,
          [owner]: { ...shipped, cash: shipped.cash - claim },
        },
        park: { ...park, fleets, lotQuality },
      },
      owner,
      {
        qualityPenalties: claim,
        crossDockBatches: stagingPicks.length,
        handledUnits: units,
        pickedUnits: units,
        pickingTrips: 1,
        violatingTrips: Number(result.events.some((event) => event.type === 'FIFO_VIOLATION')),
      },
    ),
  };
}
