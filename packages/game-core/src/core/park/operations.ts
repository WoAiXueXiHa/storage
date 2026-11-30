import { activeWarehouse, failure } from '../state.js';
import { outbound, resolveOutboundOrders } from '../rules/outbound.js';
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

export function recordActivity(
  state: GameState,
  owner: ParkWarehouseId,
  delta: Partial<ParkDailyActivity>,
): GameState {
  const park = state.park!;
  const activity = { ...park.activity[owner] };
  for (const key of Object.keys(delta) as (keyof ParkDailyActivity)[]) activity[key] += delta[key]!;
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
  const units = action.payload.picks.reduce((n, p) => n + p.quantity, 0);
  const fleets = {
    ...park.fleets,
    [owner]: { ...fleet, usedWorkloadSlots: fleet.usedWorkloadSlots + workload },
  };
  return {
    ...result,
    nextState: recordActivity({ ...result.nextState, park: { ...park, fleets } }, owner, {
      handledUnits: units,
      pickedUnits: units,
      pickingTrips: 1,
    }),
  };
}
