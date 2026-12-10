import { PARK_ECONOMY as E } from '../../config/park.js';
import { SKUS, SKU_IDS } from '../../config/skus.js';
import { applyCommand, createParkState, dispatchAction } from '../engine.js';
import { orderRevenue, remainingValueFactor } from '../market.js';
import { fifoPicksForItems } from '../rules/outbound.js';
import { replenishmentQuantity, planOrderDispatch } from './neighbor.js';
import type {
  ActionResult,
  CustomerOrder,
  GameState,
  GameAction,
  ParkOptions,
  ParkDayLedger,
  PerformanceReport,
  WarehouseState,
} from '../types.js';
import { availableCapacitySlots } from './workload.js';
import { suggestedVentilation } from './environment.js';

export { fifoPicksForItems };
// 缺货时返回可拣部分，界面可直接使用草稿预览显示缺口。
export function recommendFifoPicks(state: GameState, order: CustomerOrder) {
  return fifoPicksForItems(state.warehouses[state.activeWarehouseId]!, order.items);
}
export function recommendBatchFifoPicks(state: GameState, orders: readonly CustomerOrder[]) {
  return fifoPicksForItems(
    state.warehouses[state.activeWarehouseId]!,
    orders.flatMap((o) => o.items),
  );
}
export function calculateNetWorth(warehouse: WarehouseState) {
  let residual = 0;
  for (const { batch } of Object.values(warehouse.slots)) {
    if (batch)
      residual +=
        batch.quantity *
        batch.unitCost *
        (batch.remainingDays === 1 ? E.netWorthExpiringFactor : E.netWorthHealthyFactor) *
        remainingValueFactor(batch);
  }
  for (const po of warehouse.inTransit)
    residual += po.quantity * po.unitCost * E.netWorthTransitFactor;
  return warehouse.cash + Math.round(residual);
}
type Apply = (state: GameState, action: GameAction) => ActionResult;
type Input<T = GameAction> = T extends GameAction ? Omit<T, 'actionId'> : never;
// 玩家和基准的命令数不同：用已打烊的天数和分界当晚已订的笔数定位同一进度。
// B 仓备货属于打烊命令，即使分界当晚 A 的所有订货均为旧价，B 仍可采用新价。
function purchasePricingHistory(state: GameState) {
  const cutoff = state.park!.legacyPurchasePricingThroughSeq;
  let closedDays = 0,
    eveningOrders = 0,
    evening = false;
  for (const { seq, day, action } of state.actionLog) {
    if (seq > cutoff) break;
    if (action.type === 'SETTLE_EVENING') evening = true;
    if (evening && action.type === 'BUY_STANDARD') eveningOrders++;
    if (action.type === 'SLEEP_NEXT_DAY') {
      closedDays = day;
      eveningOrders = 0;
      evening = false;
    }
  }
  return { closedDays, eveningOrders };
}
function simulateBaseline(
  seed: number,
  options: ParkOptions,
  days: number,
  apply: Apply,
  legacyDays = 0,
  pricingHistory?: ReturnType<typeof purchasePricingHistory>,
) {
  let state: GameState = createParkState(seed, options);
  function act(input: Input) {
    const result = apply(state, { ...input, actionId: `baseline-${state.version + 1}` });
    if (!result.ok) throw new Error(result.error.message);
    state = result.nextState;
  }
  function priceNextCommandsAtLegacyRate(count: number) {
    state = {
      ...state,
      park: { ...state.park!, legacyPurchasePricingThroughSeq: state.version + count },
    };
  }
  for (let i = 0; i < days; i++) {
    const mode = suggestedVentilation(state.park!, 'player');
    if (mode !== state.park!.ventilation.player)
      act({ type: 'SET_VENTILATION', payload: { mode } });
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
    if (i < legacyDays) {
      state = {
        ...state,
        park: { ...state.park!, legacyEconomyThroughSeq: state.version + 1 },
      };
    }
    act({ type: 'SETTLE_EVENING', payload: {} });
    const legacySleep = pricingHistory !== undefined && i < pricingHistory.closedDays;
    const legacyOrders = legacySleep
      ? SKU_IDS.length
      : i === pricingHistory?.closedDays
        ? pricingHistory.eveningOrders
        : 0;
    if (legacyOrders) priceNextCommandsAtLegacyRate(legacyOrders);
    for (const skuId of SKU_IDS) {
      const quantity = replenishmentQuantity(state, skuId);
      if (quantity) act({ type: 'BUY_STANDARD', payload: { skuId, quantity } });
    }
    // 即使基准本晚实际订货笔数较少，B 的全部采购仍按玩家同一晚的打烊分界计价。
    if (legacyOrders) priceNextCommandsAtLegacyRate(legacySleep ? 1 : 0);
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
export function reportNetWorth(
  report: Pick<PerformanceReport, 'openingNetWorth' | 'closingNetWorth' | 'baselineNetWorth'>,
) {
  const { openingNetWorth, closingNetWorth, baselineNetWorth } = report;
  const change = closingNetWorth - openingNetWorth;
  return {
    change,
    relativeChange: openingNetWorth === 0 ? null : change / Math.abs(openingNetWorth),
    baselineDifference: closingNetWorth - baselineNetWorth,
    baselineRatio: baselineNetWorth > 0 ? closingNetWorth / baselineNetWorth : null,
  };
}
export function summarizeTripCompliance(
  days: readonly Pick<ParkDayLedger, 'pickingTrips' | 'violatingTrips'>[],
) {
  let coveredDays = 0,
    trips = 0,
    violatingTrips = 0;
  for (const day of days) {
    if (day.violatingTrips === undefined) continue;
    coveredDays++;
    trips += day.pickingTrips;
    violatingTrips += day.violatingTrips;
  }
  return {
    coveredDays,
    trips,
    violatingTrips,
    rate: trips ? (trips - violatingTrips) / trips : null,
  };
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
    park.ledgers.player.filter((d) => d.storageFees === undefined).length,
    purchasePricingHistory(state),
  );
  const baselineNetWorth = baseline.park!.ledgers.player.at(-1)!.netWorth;
  const sum = (read: (d: typeof last) => number) => days.reduce((n, d) => n + read(d), 0);
  const rate = (n: number, d: number) => (d > 0 ? n / d : 0);
  const score = (fraction: number) => Math.round(100 * Math.max(0, Math.min(1, fraction)));
  const profit = last.netWorth - first.openingNetWorth;
  const useLegacy =
    state.version <= park.legacyStatisticsThroughSeq && park.legacyStatisticsThroughSeq > 0;
  const worth = reportNetWorth({
    openingNetWorth: first.openingNetWorth,
    closingNetWorth: last.netWorth,
    baselineNetWorth,
  });
  const netWorthReturn =
    useLegacy && first.openingNetWorth !== 0
      ? profit / first.openingNetWorth
      : worth.relativeChange;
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
  const tripCompliance = summarizeTripCompliance(days);
  const fifoCompliance = useLegacy
    ? trips
      ? Math.max(0, 1 - sum((d) => d.summary.fifoViolations) / trips)
      : 0
    : (tripCompliance.rate ?? 0);
  const expired = sum((d) => d.summary.expiredUnits);
  const lossRate = rate(expired, expired + sum((d) => d.pickedUnits));
  const spotShare = rate(
    sum((d) => d.spotSpend),
    sum((d) => d.summary.purchaseSpend),
  );
  const dockIncidents = sum((d) => d.stagingBatches);
  const storageIncidents = sum(
    (d) => d.temperatureViolations + d.compatibilityViolations + d.humidityViolations,
  );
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
          Math.min(1, storageIncidents / days.length)) /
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
    relativeToBaseline:
      useLegacy && baselineNetWorth !== 0 ? last.netWorth / baselineNetWorth : worth.baselineRatio,
    ...(useLegacy ? {} : { tripCompliance }),
    scores,
    totalScore,
  };
}
