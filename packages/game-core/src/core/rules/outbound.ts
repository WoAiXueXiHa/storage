import { ECONOMY } from '../../config/economy.js';
import { DOCK } from '../../config/layout.js';
import { SKUS } from '../../config/skus.js';
import { batchMarketUnitPriceCents, orderRevenue } from '../market.js';
import { calculatePathSteps, calculateRoutePath } from '../pathing.js';
import { activeWarehouse, failure, positiveQuantity, warehouseResult } from '../state.js';
import type {
  ActionFailure,
  ActionResult,
  CustomerOrder,
  ParkWarehouseId,
  DomainEvent,
  GameState,
  InventoryBatch,
  OutboundAction,
  Point,
  SkuId,
  SlotId,
  StagingPick,
  RoutingPolicy,
  SlotState,
  WarehouseState,
  Pick,
} from '../types.js';

export function freeCrossDockBatches(state: GameState) {
  const owner = state.activeWarehouseId as ParkWarehouseId;
  return state.park?.upgrades[owner].includes('dock_canopy')
    ? Math.max(0, 2 - state.park.activity[owner].crossDockBatches)
    : 0;
}

function crossDockCharge(state: GameState, batches: number) {
  return Math.max(0, batches - freeCrossDockBatches(state)) * ECONOMY.crossDockFeePerBatch;
}

export interface OutboundPreview {
  ok: true;
  tripPath: Point[];
  tripSteps: number;
  sortingFee: number;
  crossDockFee: number;
  routing: RoutingPolicy;
  fee: number;
  revenue: number;
  fifoViolations: SkuId[];
}

export interface OutboundDraft extends OutboundPreview {
  complete: boolean;
  net: number;
}

export function outboundTravelFee(cost: {
  fee: number;
  sortingFee: number;
  crossDockFee?: number;
}): number {
  return cost.fee - cost.sortingFee - (cost.crossDockFee ?? 0);
}

export function ordersRevenue(orders: readonly CustomerOrder[]): number {
  return orders.reduce((total, order) => total + orderRevenue(order), 0);
}

export function resolveOutboundOrders(
  warehouse: WarehouseState,
  action: OutboundAction,
): { ok: true; orders: CustomerOrder[] } | ActionFailure {
  if (action.type === 'SELL_TO_MARKET') return { ok: true, orders: [] };
  const ids = action.type === 'FULFILL_ORDER' ? [action.payload.orderId] : action.payload.orderIds;
  if (
    action.type === 'FULFILL_BATCH_ORDERS' &&
    (ids.length < 2 || ids.length > ECONOMY.batchMaxOrders || new Set(ids).size !== ids.length)
  )
    return failure('ERR_INVALID_BATCH', '波次须选择 2 至 3 张不同的订单');
  const orders: CustomerOrder[] = [];
  for (const id of ids) {
    const order = warehouse.orders.find((o) => o.id === id);
    if (!order) return failure('ERR_ORDER_NOT_FOUND', '订单不存在');
    if (order.status !== 'open') return failure('ERR_ORDER_NOT_OPEN', '订单已完成或已过期');
    orders.push(order);
  }
  return { ok: true, orders };
}

export function fifoPicksForItems(
  warehouse: WarehouseState,
  items: readonly { skuId: SkuId; quantity: number }[],
  available?: ReadonlyMap<SlotId, number>,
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
      const take = Math.min(remaining, available ? available.get(slot.id)! : slot.batch!.quantity);
      if (!take) continue;
      picks.push({ slotId: slot.id, quantity: take });
      remaining -= take;
      if (!remaining) break;
    }
  }
  return picks;
}

function hasPriority(other: InventoryBatch, selected: InventoryBatch): boolean {
  if (other.remainingDays === selected.remainingDays) {
    return other.receivedDay < selected.receivedDay;
  }
  return (
    other.remainingDays !== null &&
    selected.remainingDays !== null &&
    other.remainingDays < selected.remainingDays
  );
}

export function previewOutbound(
  state: GameState,
  action: OutboundAction,
): OutboundPreview | ActionFailure;
export function previewOutbound(
  state: GameState,
  action: OutboundAction,
  mode: 'draft',
): OutboundDraft | ActionFailure;
export function previewOutbound(
  state: GameState,
  action: OutboundAction,
  mode?: 'draft',
): OutboundPreview | OutboundDraft | ActionFailure {
  const warehouse = activeWarehouse(state);
  const resolved = resolveOutboundOrders(warehouse, action);
  if (!resolved.ok) return resolved;
  const { orders } = resolved;
  const picks = action.payload.picks;
  const stagingPicks = action.type === 'SELL_TO_MARKET' ? undefined : action.payload.stagingPicks;
  if (!picks.length && !stagingPicks?.length)
    return failure('ERR_EMPTY_PICKS', '请选择货位或月台批次');
  const selectedBatches: InventoryBatch[] = [];
  const picked = new Map<SlotId, number>();
  const totals = new Map<SkuId, number>();
  const usedSlots: SlotState[] = [];
  let maxRate = 0;
  let revenueCents = 0;
  for (const { slotId, quantity } of picks) {
    if (picked.has(slotId)) return failure('ERR_DUPLICATE_SLOT', '拣货清单重复指定货位');
    if (!positiveQuantity(quantity)) return failure('ERR_INVALID_QUANTITY', '拣货数量必须为正整数');
    if (!Object.hasOwn(warehouse.slots, slotId)) return failure('ERR_SLOT_NOT_FOUND', '货位不存在');
    const slot = warehouse.slots[slotId];
    const batch = slot.batch;
    if (!batch || quantity > batch.quantity) {
      return failure('ERR_INSUFFICIENT_STOCK', '所选货位库存不足');
    }
    picked.set(slotId, quantity);
    usedSlots.push(slot);
    selectedBatches.push(batch);
    totals.set(batch.skuId, (totals.get(batch.skuId) ?? 0) + quantity);
    revenueCents += batchMarketUnitPriceCents(state, batch) * quantity;
    maxRate = Math.max(maxRate, SKUS[batch.skuId].handlingCostPerStep);
  }

  const staged = new Set<string>();
  for (const { batchId, quantity } of stagingPicks ?? []) {
    if (staged.has(batchId)) return failure('ERR_DUPLICATE_BATCH', '越库清单重复指定批次');
    if (!positiveQuantity(quantity)) return failure('ERR_INVALID_QUANTITY', '越库数量必须为正整数');
    const batch = warehouse.staging.find((b) => b.batchId === batchId);
    if (!batch) return failure('ERR_BATCH_NOT_FOUND', '月台批次不存在');
    if (quantity > batch.quantity) return failure('ERR_INSUFFICIENT_STOCK', '月台批次余量不足');
    staged.add(batchId);
    selectedBatches.push(batch);
    totals.set(batch.skuId, (totals.get(batch.skuId) ?? 0) + quantity);
  }
  let revenue = Math.round(revenueCents / 100);
  let complete = true;
  if (orders.length) {
    const items = orders.flatMap((o) => o.items);
    const required = new Map<SkuId, number>();
    for (const line of items) {
      required.set(line.skuId, (required.get(line.skuId) ?? 0) + line.quantity);
    }
    const wrongQuantity = [...required].some(([sku, qty]) => totals.get(sku) !== qty);
    complete = totals.size === required.size && !wrongQuantity;
    const exceedsDemand = [...totals].some(([sku, qty]) => qty > (required.get(sku) ?? 0));
    if (!complete && (mode !== 'draft' || exceedsDemand)) {
      return failure('ERR_ORDER_MISMATCH', '拣货商品和数量必须与订单逐项相符');
    }
    // 中标价的整元余数可将同一 SKU 拆为两档单价，草稿逐行分摊数量。
    const remaining = new Map(totals);
    revenue = complete
      ? ordersRevenue(orders)
      : items.reduce((sum, line) => {
          const selected = remaining.get(line.skuId) ?? 0;
          const quantity = Math.min(line.quantity, selected);
          remaining.set(line.skuId, selected - quantity);
          return sum + quantity * line.unitPrice;
        }, 0);
  }
  const routing = action.payload.routing === undefined ? 'return' : action.payload.routing;
  if (routing !== 'return' && routing !== 's-shape')
    return failure('ERR_INVALID_ROUTING', '未知拣货路线');

  // 模拟整张拣货单扣完后的余量，清单内货位的先后顺序不影响审计。
  const fifoViolations = new Set<SkuId>();
  for (const selected of selectedBatches) {
    const skipped = Object.values(warehouse.slots).some((other) => {
      const batch = other.batch;
      return (
        batch?.skuId === selected.skuId &&
        batch.quantity > (picked.get(other.id) ?? 0) &&
        hasPriority(batch, selected)
      );
    });
    if (skipped) fifoViolations.add(selected.skuId);
  }
  const tripPath = usedSlots.length ? calculateRoutePath(usedSlots, routing) : [{ ...DOCK }];
  const crossDockFee = crossDockCharge(state, staged.size);
  const tripSteps = calculatePathSteps(tripPath);
  const sortingFee =
    action.type === 'FULFILL_BATCH_ORDERS'
      ? ECONOMY.batchSortingFeePerExtraOrder * (orders.length - 1)
      : 0;
  const preview: OutboundPreview = {
    ok: true,
    tripSteps,
    tripPath,
    fee: tripSteps * maxRate + sortingFee + crossDockFee,
    routing,
    crossDockFee,
    sortingFee,
    revenue,
    fifoViolations: [...fifoViolations],
  };
  if (mode === 'draft') return { ...preview, complete, net: revenue - preview.fee };
  // 经典出库严格预览保留原有序列化形状，同时允许直接读取零分拣费。
  if (action.type !== 'FULFILL_BATCH_ORDERS')
    Object.defineProperty(preview, 'sortingFee', { enumerable: false });
  if (stagingPicks === undefined && action.payload.routing === undefined) {
    Object.defineProperty(preview, 'routing', { enumerable: false });
    Object.defineProperty(preview, 'crossDockFee', { enumerable: false });
  }
  return preview;
}

export interface BatchComparison {
  soloSteps: number;
  soloFee: number;
  batchSteps: number;
  batchTravelFee: number;
  sortingFee: number;
  batchTotalFee: number;
  savedSteps: number;
  savedFee: number;
}

export function compareBatchPicking(
  state: GameState,
  orderIds: readonly string[],
  picks: readonly Pick[],
  routing: RoutingPolicy = 'return',
  stagingPicks: readonly StagingPick[] = [],
): BatchComparison | null {
  const batch = previewOutbound(state, {
    type: 'FULFILL_BATCH_ORDERS',
    actionId: 'preview',
    payload: { orderIds, picks, routing, stagingPicks },
  });
  if (!batch.ok) return null;
  const wh = activeWarehouse(state);
  const available = new Map(Object.values(wh.slots).map((s) => [s.id, s.batch?.quantity ?? 0]));
  const dockLots = stagingPicks.map(({ batchId, quantity }) => ({
    batchId,
    skuId: wh.staging.find((b) => b.batchId === batchId)!.skuId,
    remaining: quantity,
  }));
  let soloSteps = 0;
  let soloFee = 0;
  let soloDockBatches = 0;
  for (const orderId of orderIds) {
    const order = wh.orders.find((o) => o.id === orderId)!;
    const dockQuantities = new Map<string, number>();
    const shelfItems = order.items.map((item) => {
      let remaining = item.quantity;
      for (const lot of dockLots) {
        if (lot.skuId !== item.skuId || !lot.remaining || !remaining) continue;
        const take = Math.min(remaining, lot.remaining);
        dockQuantities.set(lot.batchId, (dockQuantities.get(lot.batchId) ?? 0) + take);
        lot.remaining -= take;
        remaining -= take;
      }
      return { skuId: item.skuId, quantity: remaining };
    });
    const soloDock = [...dockQuantities].map(([batchId, quantity]) => ({ batchId, quantity }));
    const soloPicks = fifoPicksForItems(wh, shelfItems, available);
    const solo = previewOutbound(state, {
      type: 'FULFILL_ORDER',
      actionId: 'preview',
      payload: { orderId, picks: soloPicks, routing, stagingPicks: soloDock },
    });
    if (!solo.ok) return null;
    soloSteps += solo.tripSteps;
    soloFee += outboundTravelFee(solo);
    soloDockBatches += soloDock.length;
    for (const { slotId, quantity } of soloPicks)
      available.set(slotId, available.get(slotId)! - quantity);
  }
  soloFee += crossDockCharge(state, soloDockBatches);
  return {
    soloSteps,
    soloFee,
    batchSteps: batch.tripSteps,
    batchTravelFee: outboundTravelFee(batch),
    sortingFee: batch.sortingFee,
    batchTotalFee: batch.fee,
    savedSteps: soloSteps - batch.tripSteps,
    savedFee: soloFee - batch.fee,
  };
}

export function shipPicks(
  warehouse: WarehouseState,
  picks: readonly Pick[],
  preview: OutboundPreview,
  revenue: number,
  stagingPicks: readonly StagingPick[] = [],
): WarehouseState {
  const slots = { ...warehouse.slots };
  for (const { slotId, quantity } of picks) {
    const slot = slots[slotId];
    const batch = slot.batch!;
    slots[slotId] = {
      ...slot,
      batch: batch.quantity === quantity ? null : { ...batch, quantity: batch.quantity - quantity },
    };
  }
  const daily = warehouse.dailyActivity;
  return {
    ...warehouse,
    slots,
    staging: stagingPicks.length
      ? warehouse.staging.flatMap((batch) => {
          const pick = stagingPicks.find((p) => p.batchId === batch.batchId);
          if (!pick) return [batch];
          return pick.quantity === batch.quantity
            ? []
            : [{ ...batch, quantity: batch.quantity - pick.quantity }];
        })
      : warehouse.staging,
    cash: warehouse.cash + revenue - preview.fee,
    dailyActivity: {
      ...daily,
      totalSteps: daily.totalSteps + preview.tripSteps,
      pickingFees: daily.pickingFees + preview.fee,
      revenue: daily.revenue + revenue,
      fifoViolations: daily.fifoViolations + preview.fifoViolations.length,
    },
  };
}

export function outbound(state: GameState, action: OutboundAction): ActionResult {
  const preview = previewOutbound(state, action);
  if (!preview.ok) return preview;
  const { tripSteps, fee, revenue, fifoViolations } = preview;
  const warehouse = shipPicks(
    activeWarehouse(state),
    action.payload.picks,
    preview,
    revenue,
    action.type === 'SELL_TO_MARKET' ? undefined : action.payload.stagingPicks,
  );
  const events: DomainEvent[] = fifoViolations.map((skuId) => ({ type: 'FIFO_VIOLATION', skuId }));
  let orders = warehouse.orders;
  if (action.type === 'FULFILL_ORDER') {
    const { orderId } = action.payload;
    orders = orders.map((order) =>
      order.id === orderId ? { ...order, status: 'fulfilled' } : order,
    );
    events.push({ type: 'ORDER_FULFILLED', orderId, revenue, tripSteps, fee });
  } else if (action.type === 'FULFILL_BATCH_ORDERS') {
    const { orderIds } = action.payload;
    orders = orders.map((order) =>
      orderIds.includes(order.id) ? { ...order, status: 'fulfilled' } : order,
    );
    events.push({
      type: 'BATCH_ORDERS_FULFILLED',
      orderIds: [...orderIds],
      revenue,
      tripSteps,
      sortingFee: preview.sortingFee,
      ...(preview.crossDockFee ? { crossDockFee: preview.crossDockFee } : {}),
      fee,
    });
  } else {
    events.push({ type: 'MARKET_SALE', revenue, tripSteps, fee });
  }
  return warehouseResult(state, { ...warehouse, orders }, events);
}
