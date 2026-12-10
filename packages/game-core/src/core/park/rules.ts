import { PARK_ECONOMY as E } from '../../config/park.js';
import { SKUS } from '../../config/skus.js';
import { randomInt } from '../rng.js';
import { failure, positiveQuantity } from '../state.js';
import { purchase } from '../rules/purchase.js';
import { settleWarehouse, receiveMorning } from '../rules/dayEnd.js';
import type {
  GameState,
  GameAction,
  ActionResult,
  ParkWarehouseId,
  ParkOptions,
  ParkState,
  ParkDayLedger,
  OrderItem,
  CustomerOrder,
  DomainEvent,
} from '../types.js';
import { calculateFleetFees, freshFleet } from './workload.js';
import { freshParkActivity, freshTalks, generateParkDay } from './generator.js';
import { calculateNetWorth } from './evaluation.js';
import {
  negotiateNeighbor,
  respondNeighborRequest,
  neighborSealedBid,
  neighborRequest,
  operateNeighbor,
  restockNeighbor,
} from './neighbor.js';
import { parkPutaway, parkOutbound, recordActivity, tracksTripStatistics } from './operations.js';

import { cleanLot, drawLotQuality, inspectBatch } from './quality.js';
import { relocateSlot, upgradeFacility } from './slotting.js';
import {
  drawWeather,
  overnightEnvironment,
  setVentilation,
  applyDesiccant,
} from './environment.js';

const owners = ['player', 'rival-b'] as const;
export function initializePark(
  classic: GameState,
  seed: number,
  options: ParkOptions,
): GameState & { park: ParkState } {
  const day = generateParkDay(1, seed >>> 0);
  const initial = classic.warehouses.player!;
  const makeWarehouse = (id: ParkWarehouseId) => ({
    ...initial,
    cash: E.initialCash,
    orders: day.orders[id],
    slots: Object.fromEntries(
      Object.values(initial.slots).map((s) => [
        s.id,
        { ...s, batch: s.batch && { ...s.batch, batchId: `${id}-${s.batch.batchId}` } },
      ]),
    ) as typeof initial.slots,
    staging: initial.staging.map((b) => ({ ...b, batchId: `${id}-${b.batchId}` })),
    inTransit: [],
    summaries: [],
    dailyActivity: { ...initial.dailyActivity },
  });
  const warehouses = { player: makeWarehouse('player'), 'rival-b': makeWarehouse('rival-b') };
  const nw = calculateNetWorth(warehouses.player);
  const forecast = drawWeather(((seed >>> 0) ^ 0x9e3779b9) >>> 0);
  return {
    ...classic,
    warehouses,
    market: day.market,
    park: {
      legacyStatisticsThroughSeq: options.legacyStatisticsThroughSeq ?? 0,
      legacyEconomyThroughSeq: options.legacyEconomyThroughSeq ?? 0,
      legacyPurchasePricingThroughSeq: options.legacyPurchasePricingThroughSeq ?? 0,
      seed,
      envRngState: forecast.envRngState,
      weather: 'sunny',
      upgrades: { player: [], 'rival-b': [] },
      tomorrowWeather: forecast.weather,
      humidity: { player: 58, 'rival-b': 58 },
      ventilation: { player: 'seal', 'rival-b': 'seal' },
      lotQuality: Object.fromEntries(
        Object.values(warehouses).flatMap((w) =>
          [...w.staging, ...Object.values(w.slots).flatMap((s) => (s.batch ? [s.batch] : []))].map(
            (b) => [b.batchId, cleanLot(false)],
          ),
        ),
      ),
      phase: 'morning',
      marketRngState: day.marketRngState,
      rushOrder: day.rushOrder,
      neighbor: {
        personality: options.personality ?? 'rational',
        trust: 0,
        memory: [],
        activeRequest: null,
        todayTalks: freshTalks(),
      },
      fleets: { player: freshFleet(), 'rival-b': freshFleet() },
      activity: { player: freshParkActivity(), 'rival-b': freshParkActivity() },
      openingNetWorth: { player: nw, 'rival-b': nw },
      ledgers: { player: [], 'rival-b': [] },
      reports: [],
    },
  };
}
// 按基准货值分摊中标价。整除余数单独成行，让每个单价与整单实收都是整数。
function awardedItems(rush: ParkState['rushOrder'], total: number): OrderItem[] {
  const value = rush.items.reduce((s, i) => s + i.quantity * SKUS[i.skuId].baseOrderPrice, 0);
  let remaining = total;
  return rush.items.flatMap(({ skuId, quantity }, index) => {
    const subtotal =
      index === rush.items.length - 1
        ? remaining
        : Math.floor((total * quantity * SKUS[skuId].baseOrderPrice) / value);
    remaining -= subtotal;
    const unitPrice = Math.floor(subtotal / quantity),
      extra = subtotal % quantity;
    const items = [{ skuId, quantity: quantity - extra, unitPrice }];
    if (extra) items.push({ skuId, quantity: extra, unitPrice: unitPrice + 1 });
    return items;
  });
}
function openBids(
  state: GameState,
  action: Extract<GameAction, { type: 'SUBMIT_RUSH_BID' }>,
): ActionResult {
  const park = state.park!,
    rush = park.rushOrder;
  let playerBid: typeof rush.playerBid = null;
  if (!action.payload.pass) {
    const { goodsBid, serviceBid } = action.payload,
      totalBid = goodsBid + serviceBid;
    if (
      !Number.isSafeInteger(goodsBid) ||
      !Number.isSafeInteger(serviceBid) ||
      goodsBid < 0 ||
      serviceBid < 0 ||
      totalBid < 1 ||
      totalBid > rush.ceilingPrice
    )
      return failure('ERR_BID_INVALID', '拆项须为非负安全整数，总价须在 1 元至封顶价之间');
    playerBid = { goodsBid, serviceBid, totalBid };
  }
  const neighborBid = neighborSealedBid(state);
  let rngState = state.rngState,
    winner: ParkWarehouseId | null;
  if (!playerBid) winner = neighborBid === null ? null : 'rival-b';
  else if (neighborBid === null || playerBid.totalBid < neighborBid) winner = 'player';
  else if (neighborBid < playerBid.totalBid) winner = 'rival-b';
  else {
    function rate(owner: ParkWarehouseId) {
      const closed = state.warehouses[owner]!.orders.filter((o) => o.status !== 'open');
      return closed.length
        ? closed.filter((o) => o.status === 'fulfilled').length / closed.length
        : 0;
    }
    const diff = rate('player') - rate('rival-b');
    if (diff) winner = diff > 0 ? 'player' : 'rival-b';
    else {
      const draw = randomInt(rngState, 0, 1);
      rngState = draw.rngState;
      winner = owners[draw.value]!;
    }
  }
  const rushOrder = { ...rush, playerBid, neighborBid, winner };
  const totalBid = winner === 'player' ? playerBid!.totalBid : neighborBid;
  const warehouses = { ...state.warehouses };
  if (winner) {
    const w = warehouses[winner]!;
    const order: CustomerOrder = {
      id: rush.id,
      createdDay: state.day,
      dueDay: state.day,
      status: 'open',
      items: awardedItems(rush, totalBid!),
    };
    warehouses[winner] = { ...w, orders: [...w.orders, order] };
  }
  const nextState = {
    ...state,
    warehouses,
    rngState,
    park: { ...park, rushOrder, phase: 'dispatch' as const },
  };
  nextState.park.neighbor = { ...park.neighbor, activeRequest: neighborRequest(nextState) };
  return {
    ok: true,
    nextState,
    events: [],
    parkEvents: [{ type: 'RUSH_AWARDED', winner, totalBid }],
  };
}
function settle(state: GameState): ActionResult {
  const next = operateNeighbor(state),
    park = next.park!,
    warehouses = { ...next.warehouses },
    ledgers = { ...park.ledgers },
    humidity = { ...park.humidity },
    activity = { ...park.activity },
    lotQuality = { ...park.lotQuality };
  const events: DomainEvent[] = [];
  const useNewEconomy = state.version >= park.legacyEconomyThroughSeq;
  for (const id of owners) {
    const w = warehouses[id]!,
      fleet = park.fleets[id],
      fees = calculateFleetFees(fleet);
    const env = overnightEnvironment(park, id, w.slots);
    humidity[id] = env.humidity;
    activity[id] = {
      ...activity[id],
      compatibilityViolations: activity[id].compatibilityViolations + env.compatibilityViolations,
      humidityViolations: env.humidityViolations,
      maintenanceFees: env.maintenanceFees,
    };
    const storageFees = useNewEconomy
      ? Object.values(w.slots).filter((slot) => slot.batch).length
      : 0;
    const slots = { ...w.slots };
    if (useNewEconomy) {
      for (const id of env.dampSlots) {
        const slot = slots[id];
        const batch = slot.batch!;
        slots[id] = {
          ...slot,
          batch: {
            ...batch,
            humidityLossPercent: Math.min(15, (batch.humidityLossPercent ?? 0) + 5),
          },
        };
      }
    }
    const closed = settleWarehouse(
      {
        ...w,
        slots,
        cash: w.cash - fees.workFees - fees.idleFees - env.maintenanceFees - storageFees,
      },
      state.day,
      env.extraDecay,
      park.upgrades[id],
    );
    const summary = closed.summaries.at(-1)!;
    const due = closed.orders.filter((o) => o.dueDay === state.day);
    const ledger: ParkDayLedger = {
      ...activity[id],
      ...(tracksTripStatistics(state) ? { violatingTrips: activity[id].violatingTrips ?? 0 } : {}),
      ...fees,
      ...(useNewEconomy ? { storageFees } : {}),
      day: state.day,
      warehouseId: id,
      fleet,
      openingNetWorth: park.openingNetWorth[id],
      netWorth: calculateNetWorth(closed),
      stagingBatches: w.staging.length,
      dueOrders: due.length,
      fulfilledDueOrders: due.filter((o) => o.status === 'fulfilled').length,
      summary,
    };
    ledgers[id] = [...ledgers[id], ledger];
    warehouses[id] = closed;
    for (const slot of Object.values(w.slots)) {
      if (slot.batch && !closed.slots[slot.id].batch) delete lotQuality[slot.batch.batchId];
    }
    for (const batch of w.staging) {
      if (!closed.staging.some((b) => b.batchId === batch.batchId))
        delete lotQuality[batch.batchId];
    }
    if (id === 'player') events.push({ type: 'DAY_ENDED', summary });
  }
  return {
    ok: true,
    nextState: {
      ...next,
      warehouses,
      park: { ...park, lotQuality, ledgers, humidity, activity, phase: 'evening' },
    },
    events,
  };
}
// 将晚间备货记回对应营业日。支出、收盘现金与残值一起更新，不再重复收取日费。
function closePurchases(state: GameState, id: ParkWarehouseId): GameState {
  const park = state.park!,
    w = state.warehouses[id]!,
    history = park.ledgers[id];
  const summary = {
    ...w.summaries.at(-1)!,
    purchaseSpend: w.dailyActivity.purchaseSpend,
    closingCash: w.cash,
  };
  const ledger = {
    ...history.at(-1)!,
    ...park.activity[id],
    summary,
    netWorth: calculateNetWorth(w),
  };
  return {
    ...state,
    warehouses: {
      ...state.warehouses,
      [id]: { ...w, summaries: [...w.summaries.slice(0, -1), summary] },
    },
    park: { ...park, ledgers: { ...park.ledgers, [id]: [...history.slice(0, -1), ledger] } },
  };
}
function sleep(state: GameState): ActionResult {
  for (const id of owners) {
    const w = state.warehouses[id];
    if (
      !w ||
      w.summaries.at(-1)?.day !== state.day ||
      state.park!.ledgers[id].at(-1)?.day !== state.day
    ) {
      return failure('ERR_WRONG_PHASE', '当日尚未完成傍晚结账，不能直接打烊进入次日');
    }
  }
  const next = closePurchases(restockNeighbor(state), 'rival-b'),
    park = next.park!,
    day = state.day + 1;
  const weather = park.tomorrowWeather;
  const forecast = drawWeather(park.envRngState);
  let envRngState = forecast.envRngState;
  const lotQuality = { ...park.lotQuality };
  const generated = generateParkDay(day, park.marketRngState);
  const warehouses = { ...next.warehouses },
    openingNetWorth = { ...park.openingNetWorth };
  const events: DomainEvent[] = [];
  for (const id of owners) {
    openingNetWorth[id] = park.ledgers[id].at(-1)!.netWorth;
    const { nextWarehouse, arrivals } = receiveMorning(warehouses[id]!, day, generated.orders[id]);
    warehouses[id] = nextWarehouse;
    for (const batch of arrivals) {
      const draw = drawLotQuality(envRngState, batch.quantity, weather);
      lotQuality[batch.batchId] = draw.quality;
      envRngState = draw.envRngState;
    }
    if (id === 'player')
      events.push(...arrivals.map((batch) => ({ type: 'BATCH_RECEIVED' as const, batch })));
  }
  return {
    ok: true,
    nextState: {
      ...next,
      day,
      market: generated.market,
      warehouses,
      park: {
        ...park,
        phase: 'morning',
        openingNetWorth,
        envRngState,
        weather,
        tomorrowWeather: forecast.weather,
        lotQuality,
        marketRngState: generated.marketRngState,
        rushOrder: generated.rushOrder,
        fleets: { player: freshFleet(), 'rival-b': freshFleet() },
        activity: { player: freshParkActivity(), 'rival-b': freshParkActivity() },
        neighbor: { ...park.neighbor, activeRequest: null, todayTalks: freshTalks() },
      },
    },
    events,
  };
}
export function executePark(state: GameState, action: GameAction): ActionResult {
  const park = state.park!,
    phase = park.phase,
    owner = state.activeWarehouseId as ParkWarehouseId;
  const wrong = () => failure('ERR_WRONG_PHASE', `当前 ${phase} 阶段不能执行 ${action.type}`);
  switch (action.type) {
    case 'END_DAY':
      return failure('ERR_WRONG_PHASE', '园区请依次使用 SETTLE_EVENING 和 SLEEP_NEXT_DAY');
    case 'ENTER_BIDDING':
      return phase === 'morning'
        ? { ok: true, nextState: { ...state, park: { ...park, phase: 'bidding' } }, events: [] }
        : wrong();
    case 'SUBMIT_RUSH_BID':
      return phase === 'morning' || phase === 'bidding' ? openBids(state, action) : wrong();
    case 'RELOCATE_SLOT':
      return phase === 'morning' || phase === 'dispatch'
        ? relocateSlot(state, owner, action.payload)
        : wrong();
    case 'UPGRADE_FACILITY': {
      if (phase === 'bidding') return wrong();
      const result = upgradeFacility(state, owner, action.payload.facilityId);
      return result.ok && phase === 'evening'
        ? { ...result, nextState: closePurchases(result.nextState, owner) }
        : result;
    }
    case 'INSPECT_BATCH':
      return phase === 'morning' || phase === 'dispatch'
        ? inspectBatch(state, action.payload.batchId, action.payload.mode)
        : wrong();
    case 'SET_VENTILATION': {
      if (phase !== 'morning' && phase !== 'dispatch') return wrong();
      const { mode } = action.payload;
      if (mode !== 'seal' && mode !== 'ventilate')
        return failure('ERR_INVALID_VENTILATION_MODE', '未知门窗模式');
      return { ok: true, events: [], nextState: setVentilation(state, owner, mode) };
    }
    case 'APPLY_DESICCANT':
      return phase === 'morning' || phase === 'dispatch' ? applyDesiccant(state, owner) : wrong();
    case 'PUTAWAY':
    case 'QUICK_PUTAWAY':
      return phase === 'morning' || phase === 'dispatch'
        ? parkPutaway(state, action.type === 'PUTAWAY' ? action.payload : undefined)
        : wrong();
    case 'FULFILL_ORDER':
    case 'FULFILL_BATCH_ORDERS':
    case 'SELL_TO_MARKET':
      return phase === 'dispatch' || (action.type === 'SELL_TO_MARKET' && phase === 'morning')
        ? parkOutbound(state, action)
        : wrong();
    case 'BUY_STANDARD':
    case 'BUY_SPOT': {
      if (phase === 'bidding' || (action.type === 'BUY_SPOT' && phase !== 'dispatch'))
        return wrong();
      const purchaseId = owner === 'rival-b' ? `purchase-rival-b-${action.actionId}` : undefined;
      const result = purchase(state, action, purchaseId);
      if (!result.ok) return result;
      const spend = state.warehouses[owner]!.cash - result.nextState.warehouses[owner]!.cash;
      if (phase === 'evening')
        return {
          ...result,
          nextState: closePurchases(
            recordActivity(result.nextState, owner, { eveningPurchaseSpend: spend }),
            owner,
          ),
        };
      if (action.type === 'BUY_SPOT')
        return {
          ...result,
          nextState: recordActivity(
            {
              ...result.nextState,
              park: {
                ...park,
                lotQuality: {
                  ...park.lotQuality,
                  [result.nextState.warehouses[owner]!.staging.at(-1)!.batchId]: cleanLot(true),
                },
              },
            },
            owner,
            { spotSpend: spend },
          ),
        };
      return result;
    }
    case 'RENT_PUBLIC_FORKLIFT': {
      if (phase !== 'dispatch') return wrong();
      const { count } = action.payload,
        w = state.warehouses[owner]!,
        cost = count * E.publicRentalFee;
      if (!positiveQuantity(count)) return failure('ERR_INVALID_QUANTITY', '租车数量必须为正整数');
      if (cost > w.cash) return failure('ERR_INSUFFICIENT_CASH', '现金不足以支付公共租车费');
      const fleet = park.fleets[owner];
      return {
        ok: true,
        events: [],
        nextState: {
          ...state,
          warehouses: { ...state.warehouses, [owner]: { ...w, cash: w.cash - cost } },
          park: {
            ...park,
            fleets: {
              ...park.fleets,
              [owner]: { ...fleet, publicRented: fleet.publicRented + count },
            },
          },
        },
      };
    }
    case 'NEGOTIATE_NEIGHBOR':
      return phase === 'dispatch' ? negotiateNeighbor(state, action.payload) : wrong();
    case 'RESPOND_NEIGHBOR_REQUEST':
      return phase === 'dispatch' ? respondNeighborRequest(state, action.payload) : wrong();
    case 'SETTLE_EVENING':
      return phase === 'dispatch' ? settle(state) : wrong();
    case 'SLEEP_NEXT_DAY':
      return phase === 'evening' ? sleep(state) : wrong();
  }
}
