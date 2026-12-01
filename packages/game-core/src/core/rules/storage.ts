import { transferLotQuality } from '../park/quality.js';
import { slotEffectiveCapacity } from '../park/slotting.js';
import { incompatibleNeighbors } from '../park/environment.js';
import { SKUS } from '../../config/skus.js';
import { calculatePathSteps, calculateTripPath, calculateSingleWaySteps } from '../pathing.js';
import { activeWarehouse, failure, positiveQuantity, warehouseResult } from '../state.js';
import type {
  ActionFailure,
  ActionResult,
  DomainEvent,
  GameState,
  Point,
  PutawayPayload,
  PutawayWarning,
  SlotId,
} from '../types.js';

export interface PutawayPreview {
  ok: true;
  path: Point[];
  steps: number;
  fee: number;
  warnings: PutawayWarning[];
  conflictingSlotIds?: SlotId[];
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
  if (quantity > slotEffectiveCapacity(state, state.activeWarehouseId, slotId, batch.skuId)) {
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
  const preview: PutawayPreview = {
    ok: true,
    path,
    steps,
    fee: steps * sku.handlingCostPerStep,
    warnings,
  };
  if (state.park) {
    const neighbors = incompatibleNeighbors(warehouse.slots, slotId, batch.skuId);
    if (neighbors.length) {
      warnings.push('WARN_INCOMPATIBLE_ADJACENT');
      preview.conflictingSlotIds = neighbors;
    }
  }
  return preview;
}

export function quickPutaway(state: GameState): ActionResult {
  const warehouse = activeWarehouse(state);
  if (!warehouse.staging.length) return failure('ERR_STAGING_EMPTY', '月台没有待上架批次');
  let nextState = state;
  const events: DomainEvent[] = [];
  for (const batch of warehouse.staging) {
    const sku = SKUS[batch.skuId];
    const slots = Object.values(activeWarehouse(nextState).slots)
      .filter((slot) => !slot.batch && (sku.storageClass !== 'heavy' || slot.rackType === 'heavy'))
      .sort(
        (a, b) =>
          Number(b.rackType === sku.storageClass) - Number(a.rackType === sku.storageClass) ||
          calculateSingleWaySteps(a) - calculateSingleWaySteps(b),
      );
    let remaining = batch.quantity;
    for (const slot of slots) {
      const quantity = Math.min(
        remaining,
        slotEffectiveCapacity(nextState, state.activeWarehouseId, slot.id, batch.skuId),
      );
      const result = putaway(nextState, { batchId: batch.batchId, slotId: slot.id, quantity });
      if (!result.ok) return result;
      nextState = result.nextState;
      events.push(...result.events);
      remaining -= quantity;
      if (!remaining) break;
    }
  }
  if (!events.length) return failure('ERR_NO_SUITABLE_SLOT', '没有可用的合规货位');
  const leftover = activeWarehouse(nextState).staging;
  if (leftover.length) {
    events.push({
      type: 'WARN_PUTAWAY_PARTIAL',
      remainingBatches: leftover.length,
      remainingUnits: leftover.reduce((sum, b) => sum + b.quantity, 0),
    });
  }
  return { ok: true, nextState, events };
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
  const park = state.park;
  const next =
    park && shelfBatch.batchId !== batchId
      ? {
          ...state,
          park: {
            ...park,
            lotQuality: transferLotQuality(park.lotQuality, batch, shelfBatch.batchId, quantity),
          },
        }
      : state;
  return warehouseResult(next, nextWarehouse, events);
}
