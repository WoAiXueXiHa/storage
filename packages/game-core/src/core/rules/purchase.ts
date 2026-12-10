import { SKUS } from '../../config/skus.js';
import { purchaseQuote } from '../market.js';
import { activeWarehouse, failure, positiveQuantity, warehouseResult } from '../state.js';
import type {
  ActionResult,
  GameState,
  PurchaseAction,
  PurchaseOrder,
  StagingBatch,
} from '../types.js';

export function receivePurchase(order: PurchaseOrder): StagingBatch {
  return {
    batchId: order.id,
    skuId: order.skuId,
    quantity: order.quantity,
    receivedDay: order.arrivalDay,
    remainingDays: SKUS[order.skuId].shelfLifeDays,
    unitCost: order.unitCost,
  };
}

export function purchase(
  state: GameState,
  action: PurchaseAction,
  id = `purchase-${state.version + 1}`,
): ActionResult {
  const warehouse = activeWarehouse(state);
  const { skuId, quantity } = action.payload;
  if (!positiveQuantity(quantity)) return failure('ERR_INVALID_QUANTITY', '采购数量必须为正整数');
  if (!Object.hasOwn(SKUS, skuId)) return failure('ERR_SKU_NOT_FOUND', '商品不存在');
  const spot = action.type === 'BUY_SPOT';
  const { unitCost } = purchaseQuote(state, skuId, action.type);
  const cost = unitCost * quantity;
  if (cost > warehouse.cash) return failure('ERR_INSUFFICIENT_CASH', '现金不足以支付采购款');
  const order: PurchaseOrder = {
    id,
    skuId,
    quantity,
    unitCost,
    orderedDay: state.day,
    arrivalDay: spot ? state.day : state.day + SKUS[skuId].leadTimeDays,
  };
  const paid = {
    ...warehouse,
    cash: warehouse.cash - cost,
    dailyActivity: {
      ...warehouse.dailyActivity,
      purchaseSpend: warehouse.dailyActivity.purchaseSpend + cost,
    },
  };
  if (spot) {
    const batch = receivePurchase(order);
    return warehouseResult(state, { ...paid, staging: [...paid.staging, batch] }, [
      { type: 'BATCH_RECEIVED', batch },
    ]);
  }
  return warehouseResult(state, { ...paid, inTransit: [...paid.inTransit, order] }, [
    { type: 'PURCHASE_PLACED', purchase: order },
  ]);
}
