import { SKUS } from '../../config/skus.js';
import { orderRevenue } from '../market.js';
import { calculatePathSteps, calculateTripPath } from '../pathing.js';
import { activeWarehouse, failure, positiveQuantity, warehouseResult } from '../state.js';
import type {
  ActionFailure,
  ActionResult,
  CustomerOrder,
  DomainEvent,
  GameState,
  InventoryBatch,
  OutboundAction,
  Point,
  SkuId,
  SlotId,
  SlotState,
  WarehouseState,
  Pick,
} from '../types.js';

export interface OutboundPreview {
  ok: true;
  tripPath: Point[];
  tripSteps: number;
  fee: number;
  revenue: number;
  fifoViolations: SkuId[];
}

export interface OutboundDraft extends OutboundPreview {
  complete: boolean;
  net: number;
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
  let order: CustomerOrder | undefined;
  if (action.type === 'FULFILL_ORDER') {
    order = warehouse.orders.find(({ id }) => id === action.payload.orderId);
    if (!order) return failure('ERR_ORDER_NOT_FOUND', '订单不存在');
    if (order.status !== 'open') return failure('ERR_ORDER_NOT_OPEN', '订单已完成或已过期');
  }
  const picks = action.payload.picks;
  if (picks.length === 0) return failure('ERR_EMPTY_PICKS', '请选择至少一个货位');
  const picked = new Map<SlotId, number>();
  const totals = new Map<SkuId, number>();
  const usedSlots: SlotState[] = [];
  let maxRate = 0;
  let revenue = 0;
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
    totals.set(batch.skuId, (totals.get(batch.skuId) ?? 0) + quantity);
    revenue += state.market[batch.skuId].marketPrice * quantity;
    maxRate = Math.max(maxRate, SKUS[batch.skuId].handlingCostPerStep);
  }

  let complete = true;
  if (order) {
    const required = new Map<SkuId, number>();
    for (const line of order.items) {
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
      ? orderRevenue(order)
      : order.items.reduce((sum, line) => {
          const selected = remaining.get(line.skuId) ?? 0;
          const quantity = Math.min(line.quantity, selected);
          remaining.set(line.skuId, selected - quantity);
          return sum + quantity * line.unitPrice;
        }, 0);
  }

  // 模拟整张拣货单扣完后的余量，清单内货位的先后顺序不影响审计。
  const fifoViolations = new Set<SkuId>();
  for (const slot of usedSlots) {
    const selected = slot.batch!;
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
  const tripPath = calculateTripPath(usedSlots);
  const tripSteps = calculatePathSteps(tripPath);
  const preview: OutboundPreview = {
    ok: true,
    tripSteps,
    tripPath,
    fee: tripSteps * maxRate,
    revenue,
    fifoViolations: [...fifoViolations],
  };
  return mode === 'draft' ? { ...preview, complete, net: revenue - preview.fee } : preview;
}

export function shipPicks(
  warehouse: WarehouseState,
  picks: readonly Pick[],
  preview: OutboundPreview,
  revenue: number,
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
  const warehouse = shipPicks(activeWarehouse(state), action.payload.picks, preview, revenue);
  const events: DomainEvent[] = fifoViolations.map((skuId) => ({ type: 'FIFO_VIOLATION', skuId }));
  let orders = warehouse.orders;
  if (action.type === 'FULFILL_ORDER') {
    const { orderId } = action.payload;
    orders = orders.map((order) =>
      order.id === orderId ? { ...order, status: 'fulfilled' } : order,
    );
    events.push({ type: 'ORDER_FULFILLED', orderId, revenue, tripSteps, fee });
  } else {
    events.push({ type: 'MARKET_SALE', revenue, tripSteps, fee });
  }
  return warehouseResult(state, { ...warehouse, orders }, events);
}
