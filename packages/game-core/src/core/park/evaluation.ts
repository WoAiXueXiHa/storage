import { PARK_ECONOMY as E } from '../../config/park.js';
import { SKUS } from '../../config/skus.js';
import { applyCommand, createParkState, dispatchAction } from '../engine.js';
import { orderRevenue } from '../market.js';
import { planReplenishment, planOrderDispatch } from './neighbor.js';
import type {
  ActionResult,
  CustomerOrder,
  GameState,
  GameAction,
  ParkOptions,
  PerformanceReport,
  Pick,
  SkuId,
  WarehouseState,
} from '../types.js';
import { availableCapacitySlots } from './workload.js';

export function fifoPicksForItems(
  warehouse: WarehouseState,
  items: readonly { skuId: SkuId; quantity: number }[],
): Pick[] {
  const demand = new Map<SkuId, number>();
  for (const line of items) demand.set(line.skuId, (demand.get(line.skuId) ?? 0) + line.quantity);
  const picks: Pick[] = [];
  for (const [skuId, quantity] of demand) {
    const slots = Object.values(warehouse.slots)
      .filter((s) => s.batch?.skuId === skuId)
      .sort(
        (a, b) =>
          (a.batch!.remainingDays ?? Infinity) - (b.batch!.remainingDays ?? Infinity) ||
          a.batch!.receivedDay - b.batch!.receivedDay,
      );
    let remaining = quantity;
    for (const slot of slots) {
      const take = Math.min(remaining, slot.batch!.quantity);
      picks.push({ slotId: slot.id, quantity: take });
      remaining -= take;
      if (!remaining) break;
    }
  }
  return picks;
}
// 缺货时返回可拣部分，界面可直接使用草稿预览显示缺口。
export function recommendFifoPicks(state: GameState, order: CustomerOrder) {
  return fifoPicksForItems(state.warehouses[state.activeWarehouseId]!, order.items);
}
export function calculateNetWorth(warehouse: WarehouseState) {
  let residual = 0;
  for (const { batch } of Object.values(warehouse.slots)) {
    if (batch)
      residual +=
        batch.quantity *
        batch.unitCost *
        (batch.remainingDays === 1 ? E.netWorthExpiringFactor : E.netWorthHealthyFactor);
  }
  for (const po of warehouse.inTransit)
    residual += po.quantity * po.unitCost * E.netWorthTransitFactor;
  return warehouse.cash + Math.round(residual);
}
type Apply = (state: GameState, action: GameAction) => ActionResult;
type Input<T = GameAction> = T extends GameAction ? Omit<T, 'actionId'> : never;
function simulateBaseline(seed: number, options: ParkOptions, days: number, apply: Apply) {
  let state: GameState = createParkState(seed, options);
  function act(input: Input) {
    const result = apply(state, { ...input, actionId: `baseline-${state.version + 1}` });
    if (!result.ok) throw new Error(result.error.message);
    state = result.nextState;
  }
  for (let i = 0; i < days; i++) {
    const wh = () => state.warehouses.player!;
    if (
      wh().staging.length &&
      Object.values(wh().slots).some(
        (s) =>
          !s.batch &&
          wh().staging.some(
            (b) => SKUS[b.skuId].storageClass !== 'heavy' || s.rackType === 'heavy',
          ),
      )
    )
      act({ type: 'QUICK_PUTAWAY', payload: {} });
    const rush = state.park!.rushOrder;
    const ready =
      fifoPicksForItems(wh(), rush.items).reduce((n, p) => n + p.quantity, 0) ===
      rush.items.reduce((n, l) => n + l.quantity, 0);
    act({
      type: 'SUBMIT_RUSH_BID',
      payload: ready
        ? { pass: false, goodsBid: rush.ceilingPrice - 60, serviceBid: 30 }
        : { pass: true },
    });
    const orders = wh()
      .orders.filter((o) => o.status === 'open')
      .sort((a, b) => a.dueDay - b.dueDay || orderRevenue(b) - orderRevenue(a));
    for (const order of orders) {
      for (const action of planOrderDispatch(state, order)) act(action);
    }
    act({ type: 'SETTLE_EVENING', payload: {} });
    for (const { skuId, quantity } of planReplenishment(state, 'player'))
      act({ type: 'BUY_STANDARD', payload: { skuId, quantity } });
    act({ type: 'SLEEP_NEXT_DAY', payload: {} });
  }
  return state;
}
export function runBaselineAgent(
  seed: number,
  options: ParkOptions = {},
  days: number = E.evalCycleDays,
) {
  if (!Number.isSafeInteger(days) || days < 0) throw new RangeError('模拟天数必须是非负整数');
  return simulateBaseline(seed, options, days, dispatchAction);
}
export function evaluatePerformance(state: GameState): PerformanceReport {
  const park = state.park!;
  const days = park.ledgers.player.slice(-E.evalCycleDays);
  if (!days.length) throw new RangeError('尚无已结算的园区营业日');
  const first = days[0]!,
    last = days.at(-1)!;
  const baseline = simulateBaseline(
    park.seed,
    { personality: park.neighbor.personality },
    last.day,
    applyCommand,
  );
  const baselineNetWorth = baseline.park!.ledgers.player.at(-1)!.netWorth;
  const sum = (read: (d: typeof last) => number) => days.reduce((n, d) => n + read(d), 0);
  const rate = (n: number, d: number) => (d > 0 ? n / d : 0);
  const score = (fraction: number) => Math.round(100 * Math.max(0, Math.min(1, fraction)));
  const profit = last.netWorth - first.openingNetWorth;
  const netWorthReturn = first.openingNetWorth === 0 ? null : profit / first.openingNetWorth;
  // 负净资产开季时按期初缺口衡量改善，避免亏损扩大反而提高分数。
  const growth =
    first.openingNetWorth === 0 ? Math.sign(profit) : profit / Math.abs(first.openingNetWorth);
  const due = sum((d) => d.dueOrders);
  const units = sum((d) => d.handledUnits);
  const trips = sum((d) => d.pickingTrips);
  const stepsPerUnit = rate(
    sum((d) => d.summary.totalSteps),
    units,
  );
  const fifoCompliance = trips ? Math.max(0, 1 - sum((d) => d.summary.fifoViolations) / trips) : 0;
  const expired = sum((d) => d.summary.expiredUnits);
  const lossRate = rate(expired, expired + sum((d) => d.pickedUnits));
  const spotShare = rate(
    sum((d) => d.spotSpend),
    sum((d) => d.summary.purchaseSpend),
  );
  const dockIncidents = sum((d) => d.stagingBatches);
  const temperatureIncidents = sum((d) => d.temperatureViolations);
  const capacity = sum((d) => availableCapacitySlots(d.fleet));
  const utilization = rate(
    sum((d) => d.fleet.usedWorkloadSlots),
    capacity,
  );
  const dailySurplus = E.publicRentalFee - (E.forkliftWorkFee - E.forkliftIdleFee);
  const savings = rate(
    sum((d) => d.cooperationSavings),
    days.length * dailySurplus,
  );
  const scores = {
    // 盈利持平为 50 分，增长一倍为满分。四步/件时步数项取得一半分数。
    profitability: score((1 + growth) / 2),
    service: score(
      rate(
        sum((d) => d.fulfilledDueOrders),
        due,
      ),
    ),
    efficiency: units ? score((1 / (1 + stepsPerUnit / 4) + fifoCompliance) / 2) : 0,
    inventory: score(
      1 -
        (lossRate +
          spotShare +
          Math.min(1, dockIncidents / days.length) +
          Math.min(1, temperatureIncidents / days.length)) /
          4,
    ),
    coordination: score(0.8 * utilization + 0.2 * Math.max(0, Math.min(1, savings))),
  };
  const totalScore =
    (35 * scores.profitability +
      20 * scores.service +
      15 * (scores.efficiency + scores.inventory + scores.coordination)) /
    100;
  return {
    fromDay: first.day,
    throughDay: last.day,
    openingNetWorth: first.openingNetWorth,
    closingNetWorth: last.netWorth,
    netWorthReturn,
    baselineNetWorth,
    relativeToBaseline: baselineNetWorth === 0 ? null : last.netWorth / baselineNetWorth,
    scores,
    totalScore,
  };
}
