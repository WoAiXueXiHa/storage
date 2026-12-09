import { ECONOMY } from '../../config/economy.js';
import { SKUS } from '../../config/skus.js';
import { generateDay, orderPenalty } from '../market.js';
import { activeWarehouse, emptyActivity, warehouseResult } from '../state.js';
import type {
  ActionResult,
  CustomerOrder,
  DaySummary,
  FacilityUpgradeId,
  GameState,
  InventoryBatch,
  RackType,
  SlotId,
  WarehouseState,
} from '../types.js';
import { receivePurchase } from './purchase.js';

export function previewDuePenalties(orders: readonly CustomerOrder[], day: number) {
  const rows = orders
    .filter((o) => o.status === 'open' && o.dueDay === day)
    .map((o) => ({ orderId: o.id, penalty: orderPenalty(o) }));
  return { rows, total: rows.reduce((sum, row) => sum + row.penalty, 0) };
}

export function settleWarehouse(
  warehouse: WarehouseState,
  day: number,
  extraDecay?: ReadonlyMap<SlotId, number>,
  upgrades: readonly FacilityUpgradeId[] = [],
): WarehouseState {
  const canopy = upgrades.includes('dock_canopy');
  const coldFee = upgrades.includes('air_curtain') ? 6 : ECONOMY.rackDailyFee.chilled;
  let expiredUnits = 0;
  let expiredValue = 0;
  function overnight(
    batch: InventoryBatch,
    location: RackType | 'staging',
    extra = 0,
  ): InventoryBatch | null {
    if (batch.remainingDays === null) return batch;
    const misplaced = SKUS[batch.skuId].storageClass === 'chilled' && location !== 'chilled';
    const decay = misplaced
      ? location === 'staging' && canopy
        ? 2
        : ECONOMY.unrefrigeratedChilledDecay
      : ECONOMY.normalDailyDecay;
    const remainingDays = batch.remainingDays - decay - extra;
    if (remainingDays > 0) return { ...batch, remainingDays };
    expiredUnits += batch.quantity;
    expiredValue += batch.quantity * batch.unitCost;
    return null;
  }

  // 1. 暂存费按过夜前的批次数收取，包括当夜报废的批次。
  const stagingFees = warehouse.staging.length * (canopy ? 5 : ECONOMY.stagingFeePerBatch);
  let cash = warehouse.cash - stagingFees;
  const staging = warehouse.staging.flatMap((batch) => {
    const remaining = overnight(batch, 'staging');
    return remaining ? [remaining] : [];
  });

  // 2. 逐单计违约金，每张订单独立四舍五入。
  const { rows, total: penalties } = previewDuePenalties(warehouse.orders, day);
  const expired = new Set(rows.map((row) => row.orderId));
  const orders = warehouse.orders.map((order): CustomerOrder =>
    expired.has(order.id) ? { ...order, status: 'expired' } : order,
  );
  cash -= penalties;

  // 3. 运维费使用衰减前的占用快照。
  const beforeDecay = Object.values(warehouse.slots);
  const occupied = beforeDecay.filter((slot) => slot.batch);
  const chilledFees = occupied.filter((slot) => slot.rackType === 'chilled').length * coldFee;
  const heavyFees =
    occupied.filter((slot) => slot.rackType === 'heavy').length * ECONOMY.rackDailyFee.heavy;
  cash -= ECONOMY.baseDailyFee + chilledFees + heavyFees;

  // 4. 货架衰减，与月台共用同一套按批次进价计损的口径。
  const slots = { ...warehouse.slots };
  for (const slot of occupied) {
    slots[slot.id] = {
      ...slot,
      batch: overnight(slot.batch!, slot.rackType, extraDecay?.get(slot.id)),
    };
  }

  // 5. 期末快照使用报废后的货位占用率。
  const summary: DaySummary = {
    ...warehouse.dailyActivity,
    day,
    baseFee: ECONOMY.baseDailyFee,
    chilledFees,
    heavyFees,
    stagingFees,
    penalties,
    expiredUnits,
    expiredValue,
    slotUtilization: Object.values(slots).filter((slot) => slot.batch).length / beforeDecay.length,
    closingCash: cash,
  };

  return {
    ...warehouse,
    cash,
    slots,
    staging,
    orders,
    summaries: [...warehouse.summaries, summary],
  };
}

export function receiveMorning(warehouse: WarehouseState, day: number, orders: CustomerOrder[]) {
  const arrivals = warehouse.inTransit
    .filter((order) => order.arrivalDay === day)
    .map(receivePurchase);
  const nextWarehouse = {
    ...warehouse,
    staging: [...warehouse.staging, ...arrivals],
    inTransit: warehouse.inTransit.filter((order) => order.arrivalDay !== day),
    orders: [...warehouse.orders, ...orders],
    dailyActivity: emptyActivity(),
  };
  return { nextWarehouse, arrivals };
}

export function endDay(state: GameState): ActionResult {
  const closed = settleWarehouse(activeWarehouse(state), state.day);
  const summary = closed.summaries.at(-1)!;
  const day = state.day + 1;
  const next = generateDay(day, state.rngState);
  const { nextWarehouse, arrivals } = receiveMorning(closed, day, next.orders);
  return warehouseResult(
    { ...state, day, market: next.market, rngState: next.rngState },
    nextWarehouse,
    [
      { type: 'DAY_ENDED', summary },
      ...arrivals.map((batch) => ({ type: 'BATCH_RECEIVED' as const, batch })),
    ],
  );
}
