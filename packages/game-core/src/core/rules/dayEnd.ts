import { ECONOMY } from '../../config/economy.js';
import { SKUS } from '../../config/skus.js';
import { generateDay, orderRevenue } from '../market.js';
import { activeWarehouse, emptyActivity, warehouseResult } from '../state.js';
import type {
  ActionResult,
  CustomerOrder,
  DaySummary,
  GameState,
  InventoryBatch,
  RackType,
} from '../types.js';
import { receivePurchase } from './purchase.js';

export function endDay(state: GameState): ActionResult {
  const warehouse = activeWarehouse(state);
  let expiredUnits = 0;
  let expiredValue = 0;
  function overnight(batch: InventoryBatch, location: RackType | 'staging'): InventoryBatch | null {
    if (batch.remainingDays === null) return batch;
    const misplaced = SKUS[batch.skuId].storageClass === 'chilled' && location !== 'chilled';
    const decay = misplaced ? ECONOMY.unrefrigeratedChilledDecay : ECONOMY.normalDailyDecay;
    const remainingDays = batch.remainingDays - decay;
    if (remainingDays > 0) return { ...batch, remainingDays };
    expiredUnits += batch.quantity;
    expiredValue += batch.quantity * batch.unitCost;
    return null;
  }

  // 1. 暂存费按过夜前的批次数收取，包括当夜报废的批次。
  const stagingFees = warehouse.staging.length * ECONOMY.stagingFeePerBatch;
  let cash = warehouse.cash - stagingFees;
  const staging = warehouse.staging.flatMap((batch) => {
    const remaining = overnight(batch, 'staging');
    return remaining ? [remaining] : [];
  });

  // 2. 逐单计违约金，每张订单独立四舍五入。
  let penalties = 0;
  const orders = warehouse.orders.map((order): CustomerOrder => {
    if (order.status !== 'open' || order.dueDay !== state.day) return order;
    penalties += Math.round(orderRevenue(order) * ECONOMY.penaltyRate);
    return { ...order, status: 'expired' };
  });
  cash -= penalties;

  // 3. 运维费使用衰减前的占用快照。
  const beforeDecay = Object.values(warehouse.slots);
  const occupied = beforeDecay.filter((slot) => slot.batch);
  const chilledFees =
    occupied.filter((slot) => slot.rackType === 'chilled').length * ECONOMY.rackDailyFee.chilled;
  const heavyFees =
    occupied.filter((slot) => slot.rackType === 'heavy').length * ECONOMY.rackDailyFee.heavy;
  cash -= ECONOMY.baseDailyFee + chilledFees + heavyFees;

  // 4. 货架衰减，与月台共用同一套按批次进价计损的口径。
  const slots = { ...warehouse.slots };
  for (const slot of occupied) {
    slots[slot.id] = { ...slot, batch: overnight(slot.batch!, slot.rackType) };
  }

  // 5. 期末快照使用报废后的货位占用率。
  const summary: DaySummary = {
    ...warehouse.dailyActivity,
    day: state.day,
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

  // 6. 次日收货从完整保质期开始，再发布新报价与订单。
  const day = state.day + 1;
  const arrivals = warehouse.inTransit
    .filter((order) => order.arrivalDay === day)
    .map(receivePurchase);
  const next = generateDay(day, state.rngState);
  const nextWarehouse = {
    ...warehouse,
    cash,
    slots,
    staging: [...staging, ...arrivals],
    inTransit: warehouse.inTransit.filter((order) => order.arrivalDay !== day),
    orders: [...orders, ...next.orders],
    dailyActivity: emptyActivity(),
    summaries: [...warehouse.summaries, summary],
  };
  return warehouseResult(
    { ...state, day, market: next.market, rngState: next.rngState },
    nextWarehouse,
    [
      { type: 'DAY_ENDED', summary },
      ...arrivals.map((batch) => ({ type: 'BATCH_RECEIVED' as const, batch })),
    ],
  );
}
