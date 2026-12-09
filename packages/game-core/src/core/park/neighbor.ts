import { PARK_ECONOMY as E, NEIGHBOR_PERSONALITIES } from '../../config/park.js';
import { SKU_IDS, SKUS } from '../../config/skus.js';
import { orderRevenue } from '../market.js';
import { purchase } from '../rules/purchase.js';
import { calculateSingleWaySteps, calculateTripSteps } from '../pathing.js';
import { previewOutbound, shipPicks } from '../rules/outbound.js';
import { failure, positiveQuantity } from '../state.js';
import type {
  ActionResult,
  DomainEvent,
  GameState,
  NeighborHelpRequest,
  NeighborObservation,
  NeighborOffer,
  HelpResponse,
  NegotiationTopic,
  NeighborMemoryEntry,
  ParkEvent,
  ParkWarehouseId,
  Pick,
  SkuId,
  WarehouseState,
  InventoryBatch,
  CustomerOrder,
  GameAction,
} from '../types.js';
import { fifoPicksForItems, recommendFifoPicks } from './evaluation.js';
import { availableCapacitySlots, calculateFleetFees, calculateOrderWorkload } from './workload.js';
import { recordActivity, parkPutaway } from './operations.js';
import { executePark } from './rules.js';

import { transferLotQuality } from './quality.js';

import { suggestedVentilation, setVentilation } from './environment.js';

const rival = 'rival-b';
function stock(w: WarehouseState, skuId: SkuId) {
  return (
    w.staging.reduce((s, b) => s + (b.skuId === skuId ? b.quantity : 0), 0) +
    Object.values(w.slots).reduce(
      (s, { batch }) => s + (batch?.skuId === skuId ? batch.quantity : 0),
      0,
    )
  );
}
function dueDemand(state: GameState, skuId: SkuId) {
  return state.warehouses[rival]!.orders.filter(
    (o) => o.status === 'open' && o.dueDay === state.day,
  ).reduce((s, o) => s + o.items.reduce((n, l) => n + (l.skuId === skuId ? l.quantity : 0), 0), 0);
}
function pendingWork(state: GameState, owner: ParkWarehouseId, todayOnly: boolean) {
  return state.warehouses[owner]!.orders.filter(
    (o) => o.status === 'open' && (!todayOnly || o.dueDay === state.day),
  ).reduce((n, o) => n + calculateOrderWorkload(o.items, o.id.startsWith('rush-')), 0);
}
function borrowFloor(state: GameState) {
  const { personality, trust } = state.park!.neighbor;
  if (personality === 'reciprocal') return trust < 0 ? 86 : trust >= 18 ? 46 : 62;
  if (
    personality === 'opportunistic' &&
    pendingWork(state, 'player', false) + state.park!.fleets.player.usedWorkloadSlots >
      availableCapacitySlots(state.park!.fleets.player)
  )
    return 86;
  return NEIGHBOR_PERSONALITIES[personality].borrowFloor;
}
function stockPriceFactor(state: GameState) {
  return 1 + (borrowFloor(state) - 60) / 100;
}
function idleNeighborForklifts(state: GameState) {
  const fleet = state.park!.fleets[rival];
  // B 到傍晚才批量发车，已经排给今日到期单的车不在闲车位。
  return calculateFleetFees({
    ...fleet,
    usedWorkloadSlots: fleet.usedWorkloadSlots + pendingWork(state, rival, true),
  }).idleOwned;
}
export function getNeighborObservation(state: GameState): NeighborObservation {
  const { neighbor } = state.park!;
  const rackFill = {} as NeighborObservation['rackFill'];
  for (const area of ['ambient', 'chilled', 'heavy'] as const) {
    const slots = Object.values(state.warehouses[rival]!.slots).filter((s) => s.rackType === area);
    rackFill[area] = {
      occupied: slots.filter((s) => s.batch).length,
      total: slots.length,
      expiringFresh: slots.some(
        (s) => s.batch?.remainingDays === 1 && SKUS[s.batch.skuId].storageClass === 'chilled',
      ),
    };
  }
  return {
    idleForklifts: idleNeighborForklifts(state),
    rackFill,
    mood: neighbor.trust < 0 ? 'cold' : neighbor.trust >= 18 ? 'friendly' : 'neutral',
    activeRequest: neighbor.activeRequest && { ...neighbor.activeRequest },
  };
}
export function neighborSealedBid(state: GameState): number | null {
  const { rushOrder, neighbor } = state.park!;
  const w = state.warehouses[rival]!;
  let cost = 0,
    gapCost = 0;
  for (const { skuId, quantity } of rushOrder.items) {
    const free = Math.max(0, stock(w, skuId) - dueDemand(state, skuId));
    const missing = Math.max(0, quantity - free);
    gapCost += missing * state.market[skuId].spotPrice;
    cost +=
      (quantity - missing) * state.market[skuId].purchasePrice +
      missing * state.market[skuId].spotPrice;
  }
  const overCapacity =
    pendingWork(state, rival, true) + 2 > availableCapacitySlots(state.park!.fleets[rival]);
  const dispatchCost = overCapacity ? E.publicRentalFee : E.forkliftWorkFee;
  const bid = Math.ceil(
    (cost + dispatchCost) * NEIGHBOR_PERSONALITIES[neighbor.personality].bidMargin,
  );
  return gapCost + (overCapacity ? dispatchCost : 0) > w.cash || bid > rushOrder.ceilingPrice
    ? null
    : bid;
}
export function neighborRequest(state: GameState): NeighborHelpRequest | null {
  const w = state.warehouses[rival]!;
  if (
    pendingWork(state, rival, true) > availableCapacitySlots(state.park!.fleets[rival]) &&
    w.cash >= E.forkliftWorkFee
  )
    return { topic: 'borrow_forklift', quantity: 1 };
  for (const skuId of SKU_IDS) {
    const quantity = dueDemand(state, skuId) - stock(w, skuId);
    if (quantity > 0 && w.cash >= quantity * state.market[skuId].purchasePrice)
      return { topic: 'buy_stock', skuId, quantity };
  }
  return null;
}

function finishTalk(
  state: GameState,
  topic: NegotiationTopic,
  type: 'NEIGHBOR_COUNTER' | 'NEIGHBOR_DEAL' | 'NEIGHBOR_REFUSED',
  price: number,
  trustDelta = 0,
  events: DomainEvent[] = [],
): ActionResult {
  const park = state.park!,
    n = park.neighbor,
    previous = n.todayTalks[topic];
  const closed = type !== 'NEIGHBOR_COUNTER';
  const trust = Math.max(
    -100,
    Math.min(100, n.trust + (n.personality === 'reciprocal' ? trustDelta : 0)),
  );
  const entry: NeighborMemoryEntry = {
    day: state.day,
    topic,
    outcome: type === 'NEIGHBOR_DEAL' ? 'deal' : 'refused',
    price,
    trustChange: trust - n.trust,
  };
  const neighbor = {
    ...n,
    trust,
    memory: closed ? [...n.memory, entry] : n.memory,
    activeRequest: topic === 'respond_request' && closed ? null : n.activeRequest,
    todayTalks: {
      ...n.todayTalks,
      [topic]: {
        rounds: previous.rounds + 1,
        lastCounter: type === 'NEIGHBOR_COUNTER' ? price : previous.lastCounter,
        closed,
      },
    },
  };
  const parkEvents: ParkEvent[] = [{ type, topic, price }];
  return { ok: true, nextState: { ...state, park: { ...park, neighbor } }, events, parkEvents };
}
function counter(state: GameState, topic: NegotiationTopic, price: number) {
  const final = state.park!.neighbor.todayTalks[topic].rounds + 1 >= E.maxNegotiationRounds;
  return finishTalk(state, topic, final ? 'NEIGHBOR_REFUSED' : 'NEIGHBOR_COUNTER', price);
}
function lend(state: GameState, lender: ParkWarehouseId, price: number) {
  const borrower = lender === 'player' ? rival : 'player';
  const warehouses = { ...state.warehouses };
  const park = state.park!,
    fleets = { ...park.fleets };
  fleets[lender] = { ...fleets[lender], lentToNeighbor: fleets[lender].lentToNeighbor + 1 };
  fleets[borrower] = {
    ...fleets[borrower],
    borrowedFromNeighbor: fleets[borrower].borrowedFromNeighbor + 1,
  };
  warehouses[lender] = { ...warehouses[lender]!, cash: warehouses[lender]!.cash + price };
  warehouses[borrower] = { ...warehouses[borrower]!, cash: warehouses[borrower]!.cash - price };
  let next = recordActivity({ ...state, warehouses, park: { ...park, fleets } }, lender, {
    rentIncome: price,
    cooperationSavings: price - (E.forkliftWorkFee - E.forkliftIdleFee),
  });
  next = recordActivity(next, borrower, {
    neighborRentSpend: price,
    cooperationSavings: E.publicRentalFee - price,
  });
  return next;
}
interface StockTransfer {
  picks: readonly Pick[];
  staged: { batch: InventoryBatch; quantity: number }[];
}
function transferStock(
  state: GameState,
  seller: ParkWarehouseId,
  shipment: StockTransfer,
  total: number,
) {
  const buyer = seller === 'player' ? rival : 'player';
  let source = state.warehouses[seller]!;
  const target = state.warehouses[buyer]!;
  if (total > target.cash) return failure('ERR_INSUFFICIENT_CASH', '买方现金不足');
  const { picks, staged } = shipment;
  const events: DomainEvent[] = [];
  let next = state;
  const lots = [...staged];
  if (picks.length) {
    const preview = previewOutbound(
      { ...state, activeWarehouseId: seller },
      { actionId: '', type: 'SELL_TO_MARKET', payload: { picks } },
    );
    if (!preview.ok) return preview;
    if (source.cash + total < preview.fee)
      return failure('ERR_INSUFFICIENT_CASH', '卖方现金不足以支付拣选费');
    for (const p of picks)
      lots.push({ batch: source.slots[p.slotId].batch!, quantity: p.quantity });
    source = shipPicks(source, picks, preview, total);
    events.push(
      ...preview.fifoViolations.map((skuId) => ({ type: 'FIFO_VIOLATION' as const, skuId })),
    );
    const units = picks.reduce((s, p) => s + p.quantity, 0);
    next = recordActivity(next, seller, {
      handledUnits: units,
      pickedUnits: units,
      pickingTrips: 1,
      violatingTrips: Number(preview.fifoViolations.length > 0),
    });
  } else {
    source = {
      ...source,
      cash: source.cash + total,
      dailyActivity: { ...source.dailyActivity, revenue: source.dailyActivity.revenue + total },
    };
  }
  const staging = source.staging.flatMap((b) => {
    const sent = staged.find((s) => s.batch.batchId === b.batchId);
    return !sent
      ? [b]
      : sent.quantity === b.quantity
        ? []
        : [{ ...b, quantity: b.quantity - sent.quantity }];
  });
  const quantity = lots.reduce((s, l) => s + l.quantity, 0);
  const receipts = lots.map(({ batch, quantity: qty }, i) => ({
    ...batch,
    batchId: `trade-${state.version + 1}-${i}`,
    unitCost: Math.max(1, Math.round(total / quantity)),
    quantity: qty,
    receivedDay: state.day,
  }));
  let lotQuality = next.park!.lotQuality;
  let defective = false;
  for (const [i, lot] of lots.entries()) {
    const id = receipts[i]!.batchId;
    lotQuality = transferLotQuality(lotQuality, lot.batch, id, lot.quantity);
    if ((lotQuality[id]?.hiddenDefects ?? 0) > 0) defective = true;
  }
  const qualityTrustChange = seller === 'player' && defective ? -25 : 0;
  const warehouses = {
    ...next.warehouses,
    [seller]: { ...source, staging },
    [buyer]: {
      ...target,
      cash: target.cash - total,
      staging: [...target.staging, ...receipts],
      dailyActivity: {
        ...target.dailyActivity,
        purchaseSpend: target.dailyActivity.purchaseSpend + total,
      },
    },
  };
  const quote = state.market[lots[0]!.batch.skuId];
  next = recordActivity({ ...next, warehouses, park: { ...next.park!, lotQuality } }, buyer, {
    cooperationSavings: quote.spotPrice * quantity - total,
  });
  next = recordActivity(next, seller, { cooperationSavings: total - quote.marketPrice * quantity });
  return { ok: true as const, nextState: next, events, qualityTrustChange };
}
function validPrice(price: number) {
  return Number.isSafeInteger(price) && price >= 0;
}
const closedTalk = () => failure('ERR_NEGOTIATION_CLOSED', '该项今日谈判已关闭');
const poor = () => failure('ERR_INSUFFICIENT_CASH', '现金不足以支付本次报价');
const badPrice = () => failure('ERR_INVALID_PRICE', '报价必须是非负安全整数');
export function negotiateNeighbor(state: GameState, offer: NeighborOffer): ActionResult {
  const { neighbor: n } = state.park!;
  const { topic } = offer;
  if (n.todayTalks[topic].closed) return closedTalk();
  const cold = n.personality === 'reciprocal' && n.trust <= -40;
  const a = state.warehouses.player!,
    b = state.warehouses[rival]!;
  if (offer.topic === 'borrow_forklift') {
    const price = offer.offerPrice;
    if (!validPrice(price)) return badPrice();
    if (!idleNeighborForklifts(state))
      return failure('ERR_NEIGHBOR_NO_FORKLIFT', '邻仓没有闲置自备叉车');
    if (price > a.cash) return poor();
    if (cold) return finishTalk(state, topic, 'NEIGHBOR_REFUSED', price);
    const floor = borrowFloor(state);
    if (price < floor)
      return counter(state, topic, floor + NEIGHBOR_PERSONALITIES[n.personality].counterPremium);
    return finishTalk(lend(state, rival, price), topic, 'NEIGHBOR_DEAL', price, 18);
  }
  if (!positiveQuantity(offer.quantity)) return failure('ERR_INVALID_QUANTITY', '数量必须为正整数');
  const quantity = offer.quantity;
  let shipment: StockTransfer, seller: ParkWarehouseId, price: number;
  let trustChange = 18;
  if (offer.topic === 'buy_stock') {
    const { skuId, offerUnitPrice } = offer;
    if (!validPrice(offerUnitPrice)) return badPrice();
    if (!Object.hasOwn(SKUS, skuId)) return failure('ERR_SKU_NOT_FOUND', '商品不存在');
    if (quantity > stock(b, skuId) - dueDemand(state, skuId))
      return failure('ERR_NEIGHBOR_NO_STOCK', '超过邻仓履约预留后的余货');
    if (offerUnitPrice * quantity > a.cash) return poor();
    if (cold) return finishTalk(state, topic, 'NEIGHBOR_REFUSED', offerUnitPrice);
    const floor = Math.ceil(state.market[skuId].marketPrice * stockPriceFactor(state));
    if (offerUnitPrice < floor) return counter(state, topic, floor);
    const picks = fifoPicksForItems(b, [{ skuId, quantity }]);
    let remaining = quantity - picks.reduce((s, p) => s + p.quantity, 0);
    const staged: StockTransfer['staged'] = [];
    for (const batch of b.staging.filter((l) => l.skuId === skuId)) {
      if (!remaining) break;
      const take = Math.min(remaining, batch.quantity);
      staged.push({ batch, quantity: take });
      remaining -= take;
    }
    shipment = { picks, staged };
    seller = rival;
    price = offerUnitPrice;
  } else {
    const { askUnitPrice, slotId } = offer;
    if (!validPrice(askUnitPrice)) return badPrice();
    if (!Object.hasOwn(a.slots, slotId)) return failure('ERR_SLOT_NOT_FOUND', '货位不存在');
    const batch = a.slots[slotId].batch;
    if (!batch || batch.remainingDays !== 1 || SKUS[batch.skuId].storageClass !== 'chilled')
      return failure('ERR_NOT_EXPIRING', '只能匀出剩余一天的鲜货');
    if (quantity > batch.quantity) return failure('ERR_INSUFFICIENT_STOCK', '货位余量不足');
    if (quantity * askUnitPrice > b.cash) return poor();
    const needed = dueDemand(state, batch.skuId) - stock(b, batch.skuId) >= quantity;
    const limit = Math.floor(
      (state.market[batch.skuId].marketPrice * (needed ? 1 : 0.65)) / stockPriceFactor(state),
    );
    if (askUnitPrice > limit) return counter(state, topic, limit);
    if (needed && askUnitPrice > limit * 0.8) trustChange = -35;
    shipment = { picks: [{ slotId, quantity }], staged: [] };
    seller = 'player';
    price = askUnitPrice;
  }
  const result = transferStock(state, seller, shipment, price * quantity);
  if (!result.ok) return result;
  return finishTalk(
    result.nextState,
    topic,
    'NEIGHBOR_DEAL',
    price,
    trustChange + result.qualityTrustChange,
    result.events,
  );
}
export function respondNeighborRequest(state: GameState, response: HelpResponse): ActionResult {
  const topic = 'respond_request';
  const { neighbor: n, fleets } = state.park!;
  if (n.todayTalks[topic].closed) return closedTalk();
  const request = n.activeRequest;
  if (!request) return failure('ERR_NO_ACTIVE_REQUEST', '邻仓当前没有求助');
  if (!response.accept) return finishTalk(state, topic, 'NEIGHBOR_REFUSED', 0);
  const price = response.askPrice;
  if (!validPrice(price)) return badPrice();
  if (price > state.warehouses[rival]!.cash) return poor();
  let result: ActionResult;
  let qualityTrustChange = 0;
  const factor = stockPriceFactor(state);
  // 求助开价为整笔金额。保底渠道和性格决定接受上限。
  const limit =
    request.topic === 'borrow_forklift'
      ? Math.min(E.publicRentalFee, Math.round(92 / factor))
      : Math.floor((state.market[request.skuId].spotPrice * request.quantity) / factor);
  if (request.topic === 'borrow_forklift') {
    if (!calculateFleetFees(fleets.player).idleOwned)
      return failure('ERR_INSUFFICIENT_CAPACITY', '己方没有可借出的自备车');
    if (response.picks?.length) return failure('ERR_ORDER_MISMATCH', '借车求助不需要货物');
    if (price > limit) return counter(state, topic, limit);
    result = { ok: true, nextState: lend(state, 'player', price), events: [] };
  } else {
    if (!response.picks?.length) return failure('ERR_EMPTY_PICKS', '请选择求助商品的货位');
    const picks = response.picks;
    const preview = previewOutbound(state, {
      actionId: '',
      type: 'SELL_TO_MARKET',
      payload: { picks },
    });
    if (!preview.ok) return preview;
    if (
      picks.some((p) => state.warehouses.player!.slots[p.slotId].batch!.skuId !== request.skuId) ||
      picks.reduce((s, p) => s + p.quantity, 0) !== request.quantity
    )
      return failure('ERR_ORDER_MISMATCH', '清单必须配齐邻仓所求商品');
    if (price > limit) return counter(state, topic, limit);
    const transfer = transferStock(state, 'player', { picks, staged: [] }, price);
    if (!transfer.ok) return transfer;
    qualityTrustChange = transfer.qualityTrustChange;
    result = transfer;
  }
  if (!result.ok) return result;
  return finishTalk(
    result.nextState,
    topic,
    'NEIGHBOR_DEAL',
    price,
    (price > limit * 0.8 ? -35 : 25) + qualityTrustChange,
    result.events,
  );
}

// 按单测算补缺、取货与租车后净回款；购货和上架均使用正式动作。
export function planOrderDispatch(state: GameState, order: CustomerOrder): GameAction[] {
  const id = state.activeWarehouseId as ParkWarehouseId,
    w = state.warehouses[id]!,
    fleet = state.park!.fleets[id];
  const rent =
    fleet.usedWorkloadSlots + calculateOrderWorkload(order.items, order.id.startsWith('rush-')) >
    availableCapacitySlots(fleet);
  const actions: GameAction[] = [];
  let cost = rent ? E.publicRentalFee : 0;
  const selected = recommendFifoPicks(state, order);
  const empty = Object.values(w.slots)
    .filter((s) => !s.batch)
    .sort((a, b) => calculateSingleWaySteps(a) - calculateSingleWaySteps(b));
  const picks = [...selected];
  const demand = new Map<SkuId, number>();
  for (const line of order.items)
    demand.set(line.skuId, (demand.get(line.skuId) ?? 0) + line.quantity);
  for (const p of selected) {
    const sku = w.slots[p.slotId].batch!.skuId;
    demand.set(sku, demand.get(sku)! - p.quantity);
  }
  for (const [skuId, quantity] of demand) {
    if (!quantity) continue;
    const sku = SKUS[skuId];
    const index = empty.findIndex((s) => s.rackType === sku.storageClass);
    if (index === -1 || quantity > sku.slotCapacity) return [];
    const slot = empty.splice(index, 1)[0]!;
    cost +=
      state.market[skuId].spotPrice * quantity +
      calculateSingleWaySteps(slot) * 2 * sku.handlingCostPerStep;
    const actionId = `spot-${order.id}-${skuId}`;
    const batchId =
      id === 'player'
        ? `purchase-${state.version + actions.length + 1}`
        : `purchase-rival-b-${actionId}`;
    actions.push(
      { actionId, type: 'BUY_SPOT', payload: { quantity, skuId } },
      {
        actionId: `put-${actionId}`,
        type: 'PUTAWAY',
        payload: { batchId, slotId: slot.id, quantity },
      },
    );
    picks.push({ slotId: slot.id, quantity });
  }
  const pickingFee =
    calculateTripSteps(picks.map((p) => w.slots[p.slotId])) *
    Math.max(...order.items.map((i) => SKUS[i.skuId].handlingCostPerStep));
  if ((cost > 0 && cost > w.cash) || cost + pickingFee >= orderRevenue(order)) return [];
  if (rent)
    actions.push({
      actionId: `rent-${order.id}`,
      type: 'RENT_PUBLIC_FORKLIFT',
      payload: { count: 1 },
    });
  actions.push({
    actionId: `ship-${order.id}`,
    type: 'FULFILL_ORDER',
    payload: { orderId: order.id, picks },
  });
  return actions;
}
export function operateNeighbor(state: GameState): GameState {
  let b = { ...state, activeWarehouseId: rival };
  const mode = suggestedVentilation(b.park!, rival);
  if (mode !== b.park!.ventilation[rival]) b = setVentilation(b, rival, mode);
  if (b.warehouses[rival]!.staging.length) {
    const result = parkPutaway(b);
    if (result.ok) b = result.nextState;
    else if (result.error.code !== 'ERR_NO_SUITABLE_SLOT') throw new Error(result.error.message);
  }
  const orders = b.warehouses[rival]!.orders.filter((o) => o.status === 'open').sort(
    (a, b) => a.dueDay - b.dueDay || orderRevenue(b) - orderRevenue(a),
  );
  for (const order of orders) {
    for (const action of planOrderDispatch(b, order)) {
      const result = executePark(b, action);
      if (!result.ok) throw new Error(result.error.message);
      b = result.nextState;
    }
  }
  return { ...b, activeWarehouseId: state.activeWarehouseId };
}
export function planReplenishment(state: GameState, owner: ParkWarehouseId) {
  const w = state.warehouses[owner]!;
  // 留出下一班固定开支与一台应急外租车的钱。
  let budget = w.cash - E.publicRentalFee - E.ownedForklifts * E.forkliftWorkFee;
  const orders: { skuId: SkuId; quantity: number }[] = [];
  for (const skuId of SKU_IDS) {
    const sku = SKUS[skuId],
      quote = state.market[skuId];
    const pipeline = w.inTransit.reduce((s, p) => s + (p.skuId === skuId ? p.quantity : 0), 0);
    const target =
      Math.ceil(sku.slotCapacity * (quote.trend === 'up' ? 0.8 : 0.55)) + sku.leadTimeDays - 1;
    const quantity = Math.min(
      target - stock(w, skuId) - pipeline,
      Math.floor(budget / quote.purchasePrice),
    );
    if (quantity > 0) {
      orders.push({ skuId, quantity });
      budget -= quantity * quote.purchasePrice;
    }
  }
  return orders;
}
export function restockNeighbor(state: GameState): GameState {
  let next = { ...state, activeWarehouseId: rival };
  for (const payload of planReplenishment(state, rival)) {
    const id = `purchase-rival-b-${state.day}-${payload.skuId}`;
    const order = purchase(next, { type: 'BUY_STANDARD', actionId: id, payload }, id);
    if (!order.ok) throw new Error(order.error.message);
    const cost = payload.quantity * state.market[payload.skuId].purchasePrice;
    next = recordActivity(order.nextState, rival, { eveningPurchaseSpend: cost });
  }
  return { ...next, activeWarehouseId: state.activeWarehouseId };
}
