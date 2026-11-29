import { SKUS } from '../../config/skus.js';
import { calculatePathSteps, calculateTripPath } from '../pathing.js';
import { activeWarehouse, failure, positiveQuantity, warehouseResult } from '../state.js';
import type {
  ActionFailure,
  ActionResult,
  DomainEvent,
  GameState,
  Point,
  PutawayPayload,
  PutawayWarning,
} from '../types.js';

export interface PutawayPreview {
  ok: true;
  path: Point[];
  steps: number;
  fee: number;
  warnings: PutawayWarning[];
}

export function previewPutaway(
  state: GameState,
  payload: PutawayPayload,
): PutawayPreview | ActionFailure {
  const { slotId, batchId, quantity } = payload;
  const warehouse = activeWarehouse(state);
  const batch = warehouse.staging.find((entry) => entry.batchId === batchId);
  if (!batch) return failure('ERR_BATCH_NOT_FOUND', '暂存批次不存在');
  if (!Object.hasOwn(warehouse.slots, slotId)) return failure('ERR_SLOT_NOT_FOUND', '货位不存在');
  const slot = warehouse.slots[slotId];
  if (slot.batch) return failure('ERR_SLOT_OCCUPIED', '目标货位已有批次');
  if (!positiveQuantity(quantity) || quantity > batch.quantity) {
    return failure('ERR_INVALID_QUANTITY', '上架数量必须为正整数且不超过批次余量');
  }
  const sku = SKUS[batch.skuId];
  if (quantity > sku.slotCapacity) {
    return failure('ERR_SLOT_CAPACITY_EXCEEDED', '超出该商品单格容量');
  }
  if (sku.storageClass === 'heavy' && slot.rackType !== 'heavy') {
    return failure('ERR_WEIGHT_EXCEEDS_RACK', '重型货必须放入重型架');
  }
  const warnings: PutawayWarning[] = [];
  if (sku.storageClass === 'chilled' && slot.rackType !== 'chilled') {
    warnings.push('WARN_CHILLED_MISPLACED');
  }
  if (sku.storageClass === 'ambient' && slot.rackType !== 'ambient') {
    warnings.push('WARN_RACK_COST_SUBOPTIMAL');
  }
  const path = calculateTripPath([slot]);
  const steps = calculatePathSteps(path);
  return { ok: true, path, steps, fee: steps * sku.handlingCostPerStep, warnings };
}

export function putaway(state: GameState, payload: PutawayPayload): ActionResult {
  const preview = previewPutaway(state, payload);
  if (!preview.ok) return preview;
  const warehouse = activeWarehouse(state);
  const { batchId, slotId, quantity } = payload;
  const batch = warehouse.staging.find((entry) => entry.batchId === batchId)!;
  const slot = warehouse.slots[slotId];
  const shelfBatch = {
    ...batch,
    batchId: quantity === batch.quantity ? batchId : `${batchId}#${slotId}-${state.version + 1}`,
    quantity,
  };
  const { steps, fee, warnings } = preview;
  const events: DomainEvent[] = [
    { type: 'PUTAWAY_COMPLETED', slotId, quantity, steps, fee },
    ...warnings.map((type) => ({ type, slotId, skuId: batch.skuId })),
  ];
  const nextWarehouse = {
    ...warehouse,
    cash: warehouse.cash - fee,
    slots: { ...warehouse.slots, [slotId]: { ...slot, batch: shelfBatch } },
    staging: warehouse.staging.flatMap((entry) => {
      if (entry.batchId !== batchId) return [entry];
      return quantity === entry.quantity ? [] : [{ ...entry, quantity: entry.quantity - quantity }];
    }),
    dailyActivity: {
      ...warehouse.dailyActivity,
      putawayFees: warehouse.dailyActivity.putawayFees + fee,
      totalSteps: warehouse.dailyActivity.totalSteps + steps,
    },
  };
  return warehouseResult(state, nextWarehouse, events);
}
