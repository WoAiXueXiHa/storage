import { randomInt } from '../rng.js';
import { activeWarehouse, failure } from '../state.js';
import type {
  ActionResult,
  GameState,
  InspectionMode,
  InventoryBatch,
  LotQuality,
  ParkWarehouseId,
  WeatherKind,
} from '../types.js';

export const INSPECTION_FEES = { sample: 4, full: 10 } as const;

export function cleanLot(inspected: boolean): LotQuality {
  return { tag: 'clean', hiddenDefects: 0, sampleDetects: false, inspected };
}

export function drawLotQuality(cursor: number, quantity: number, weather: WeatherKind) {
  const risk = randomInt(cursor, 0, 99);
  const dampThreshold = weather === 'rainy' ? 75 : 85;
  const tag = risk.value < 65 ? 'clean' : risk.value < dampThreshold ? 'bumpy' : 'damp';
  const defects =
    tag === 'clean' || quantity < 2
      ? { value: 0, rngState: risk.rngState }
      : randomInt(
          risk.rngState,
          1,
          Math.max(1, Math.floor(quantity * (tag === 'bumpy' ? 0.25 : 0.3))),
        );
  const sample = randomInt(defects.rngState, 0, 99);
  const quality: LotQuality = {
    tag,
    hiddenDefects: defects.value,
    sampleDetects: sample.value < 80,
    inspected: false,
  };
  return { quality, envRngState: sample.rngState };
}

// Only the two participating records change when a lot acquires a new ID.
export function transferLotQuality(
  records: Record<string, LotQuality>,
  batch: InventoryBatch,
  newId: string,
  quantity: number,
) {
  const quality = records[batch.batchId];
  if (!quality || newId === batch.batchId) return records;
  const moved = Math.round((quality.hiddenDefects * quantity) / batch.quantity);
  const next = { ...records, [newId]: { ...quality, hiddenDefects: moved } };
  if (quantity === batch.quantity) delete next[batch.batchId];
  else next[batch.batchId] = { ...quality, hiddenDefects: quality.hiddenDefects - moved };
  return next;
}

export function inspectionProceeds(event: { refund: number; bonus: number }) {
  return event.refund + event.bonus;
}

export function inspectBatch(
  state: GameState,
  batchId: string,
  mode: InspectionMode,
): ActionResult {
  if (mode !== 'sample' && mode !== 'full')
    return failure('ERR_INVALID_INSPECTION_MODE', '未知质检方式');
  const w = activeWarehouse(state);
  const batch = w.staging.find((b) => b.batchId === batchId);
  if (!batch) return failure('ERR_BATCH_NOT_FOUND', '月台批次不存在');
  const park = state.park!;
  const quality = park.lotQuality[batchId] ?? cleanLot(false);
  if (quality.inspected) return failure('ERR_ALREADY_INSPECTED', '该批次已经质检');
  const fee = INSPECTION_FEES[mode];
  if (w.cash < fee) return failure('ERR_INSUFFICIENT_CASH', '现金不足以支付质检费');
  const defectsFound = mode === 'full' || quality.sampleDetects ? quality.hiddenDefects : 0;
  const refund = batch.unitCost * defectsFound;
  const bonus = Math.ceil(refund * 0.25);
  const event = { type: 'BATCH_INSPECTED' as const, batchId, mode, defectsFound, refund, bonus };
  const proceeds = inspectionProceeds(event);
  const lotQuality = {
    ...park.lotQuality,
    [batchId]: { ...quality, inspected: true, hiddenDefects: quality.hiddenDefects - defectsFound },
  };
  const staging = w.staging.flatMap((b) =>
    b !== batch
      ? [b]
      : b.quantity === defectsFound
        ? []
        : [{ ...b, quantity: b.quantity - defectsFound }],
  );
  const owner = state.activeWarehouseId as ParkWarehouseId;
  const activity = park.activity[owner];
  return {
    ok: true,
    events: [],
    parkEvents: [event],
    nextState: {
      ...state,
      warehouses: {
        ...state.warehouses,
        [owner]: { ...w, staging, cash: w.cash + proceeds - fee },
      },
      park: {
        ...park,
        lotQuality,
        activity: {
          ...park.activity,
          [owner]: {
            ...activity,
            inspectionSpend: activity.inspectionSpend + fee,
            supplierCompensation: activity.supplierCompensation + proceeds,
          },
        },
      },
    },
  };
}
