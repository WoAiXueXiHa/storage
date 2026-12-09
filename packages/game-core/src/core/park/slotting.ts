import { FRONT_CROSS_AISLE_Y, REAR_CROSS_AISLE_Y } from '../../config/layout.js';
import { SKUS, SKU_IDS } from '../../config/skus.js';
import { activeWarehouse, failure, positiveQuantity, warehouseResult } from '../state.js';
import { incompatibleNeighbors } from './environment.js';
import { transferLotQuality } from './quality.js';
import type {
  ActionResult,
  AisleId,
  DomainEvent,
  FacilityUpgradeId,
  GameState,
  ParkWarehouseId,
  RelocatePayload,
  SkuId,
  SlotId,
  WarehouseId,
} from '../types.js';

export const FACILITY_UPGRADES = {
  aisle_tier_A2: {
    name: 'A-2 常温架二层横梁',
    cost: 600,
    effect: '加固黄金常温巷道，按包装抗压能力增加单格容量。',
  },
  aisle_tier_A1: {
    name: 'A-1 常温架二层横梁',
    cost: 550,
    effect: '加固左侧常温巷道，按包装抗压能力增加单格容量。',
  },
  aisle_tier_C1: {
    name: 'C-1 重型架二层横梁',
    cost: 750,
    effect: '粮油每格可放 15 件，家电可放 9 件。',
  },
  aisle_tier_B1: {
    name: 'B-1 冷藏架二层横梁',
    cost: 850,
    effect: '鲜奶每格可放 18 件，车厘子可放 15 件。',
  },
  dock_canopy: {
    name: '月台越库雨棚',
    cost: 550,
    effect: '每日前 2 批越库免费，月台过夜每批 5 元，生鲜减寿 2 天。',
  },
  air_curtain: {
    name: '库门风帘',
    cost: 650,
    effect: '日结库湿控制在 62% 以内，冷藏格电费降至每日 6 元。',
  },
} as const satisfies Record<FacilityUpgradeId, { name: string; cost: number; effect: string }>;
const aisleTiers: Record<AisleId, FacilityUpgradeId> = {
  'A-1': 'aisle_tier_A1',
  'A-2': 'aisle_tier_A2',
  'B-1': 'aisle_tier_B1',
  'C-1': 'aisle_tier_C1',
};
export function hasSecondTier(state: GameState, owner: WarehouseId, slotId: SlotId) {
  return !!state.park?.upgrades[owner as ParkWarehouseId].includes(
    aisleTiers[slotId.slice(0, 3) as AisleId],
  );
}
export function slotEffectiveCapacity(
  state: GameState,
  owner: WarehouseId,
  slotId: SlotId,
  skuId: SkuId,
) {
  const base = SKUS[skuId].slotCapacity;
  if (!hasSecondTier(state, owner, slotId)) return base;
  const strong = skuId === 'drink' || skuId === 'oil' || skuId === 'appliance';
  return Math.floor(base * (strong ? 1.5 : 1.25));
}
export function upgradeFacility(
  state: GameState,
  owner: ParkWarehouseId,
  facilityId: FacilityUpgradeId,
): ActionResult {
  const park = state.park!,
    wh = state.warehouses[owner]!;
  if (!Object.hasOwn(FACILITY_UPGRADES, facilityId))
    return failure('ERR_INVALID_FACILITY', '未知改造设施');
  if (park.upgrades[owner].includes(facilityId))
    return failure('ERR_ALREADY_UPGRADED', '本仓已完成该项改造');
  const { cost } = FACILITY_UPGRADES[facilityId];
  if (wh.cash < cost) return failure('ERR_INSUFFICIENT_CASH', '现金不足以支付改造费');
  return warehouseResult(
    {
      ...state,
      park: {
        ...park,
        upgrades: { ...park.upgrades, [owner]: [...park.upgrades[owner], facilityId] },
      },
    },
    {
      ...wh,
      cash: wh.cash - cost,
      dailyActivity: { ...wh.dailyActivity, purchaseSpend: wh.dailyActivity.purchaseSpend + cost },
    },
    [],
  );
}

export function relocateSlot(
  state: GameState,
  owner: ParkWarehouseId,
  payload: RelocatePayload,
): ActionResult {
  const { fromSlotId, toSlotId, quantity } = payload;
  const wh = activeWarehouse(state),
    park = state.park!;
  if (fromSlotId === toSlotId) return failure('ERR_SAME_SLOT', '源货格与目标货格相同');
  if (!Object.hasOwn(wh.slots, fromSlotId) || !Object.hasOwn(wh.slots, toSlotId))
    return failure('ERR_SLOT_NOT_FOUND', '货格不存在');
  const from = wh.slots[fromSlotId],
    to = wh.slots[toSlotId];
  const batch = from.batch,
    target = to.batch;
  if (!batch) return failure('ERR_INSUFFICIENT_STOCK', '源货格为空');
  if (!positiveQuantity(quantity) || quantity > batch.quantity)
    return failure('ERR_INVALID_QUANTITY', '移库件数须为正整数且不超过余量');
  const sku = SKUS[batch.skuId];
  if (sku.storageClass === 'heavy' && to.rackType !== 'heavy')
    return failure('ERR_WEIGHT_EXCEEDS_RACK', '重货只能移入重型架');
  let lotQuality = park.lotQuality;
  if (
    target &&
    (batch.skuId !== target.skuId ||
      batch.remainingDays !== target.remainingDays ||
      batch.unitCost !== target.unitCost ||
      (batch.humidityLossPercent ?? 0) !== (target.humidityLossPercent ?? 0) ||
      lotQuality[batch.batchId]?.hiddenDefects ||
      lotQuality[target.batchId]?.hiddenDefects)
  )
    return failure('ERR_SLOT_OCCUPIED', '只能合并商品、剩余寿命、进价、受潮折损相同且无次品的批次');
  const total = quantity + (target?.quantity ?? 0);
  if (total > slotEffectiveCapacity(state, owner, toSlotId, batch.skuId))
    return failure('ERR_SLOT_CAPACITY_EXCEEDED', '超出目标货格容量');
  const steps =
    from.accessX === to.accessX
      ? Math.abs(from.accessY - to.accessY)
      : Math.abs(from.accessX - to.accessX) +
        Math.min(
          from.accessY + to.accessY - 2 * FRONT_CROSS_AISLE_Y,
          2 * REAR_CROSS_AISLE_Y - from.accessY - to.accessY,
        );
  const fee = Math.max(2, steps) * sku.handlingCostPerStep;
  if (wh.cash < fee) return failure('ERR_INSUFFICIENT_CASH', '现金不足以支付移库费');

  const whole = quantity === batch.quantity;
  const moved = target
    ? { ...target, quantity: total, receivedDay: Math.min(batch.receivedDay, target.receivedDay) }
    : {
        ...batch,
        quantity,
        batchId: whole ? batch.batchId : `${batch.batchId}#${toSlotId}-${state.version + 1}`,
      };
  if (!target) lotQuality = transferLotQuality(lotQuality, batch, moved.batchId, quantity);
  else if (whole) {
    lotQuality = { ...lotQuality };
    delete lotQuality[batch.batchId];
  }
  const slots = {
    ...wh.slots,
    [fromSlotId]: {
      ...from,
      batch: whole ? null : { ...batch, quantity: batch.quantity - quantity },
    },
    [toSlotId]: { ...to, batch: moved },
  };
  const events: DomainEvent[] = [{ type: 'SLOT_RELOCATED', ...payload, steps, fee }];
  const conflict = incompatibleNeighbors(slots, toSlotId, batch.skuId).length > 0;
  if (conflict)
    events.push({ type: 'WARN_INCOMPATIBLE_ADJACENT', slotId: toSlotId, skuId: batch.skuId });
  const activity = park.activity[owner];
  return warehouseResult(
    {
      ...state,
      park: {
        ...park,
        lotQuality,
        activity: {
          ...park.activity,
          [owner]: {
            ...activity,
            handledUnits: activity.handledUnits + quantity,
            compatibilityViolations: activity.compatibilityViolations + Number(conflict),
          },
        },
      },
    },
    {
      ...wh,
      slots,
      cash: wh.cash - fee,
      dailyActivity: {
        ...wh.dailyActivity,
        totalSteps: wh.dailyActivity.totalSteps + steps,
        putawayFees: wh.dailyActivity.putawayFees + fee,
      },
    },
    events,
  );
}

export function analyzeEiqSlotting(state: GameState, windowDays = 7) {
  const wh = state.warehouses.player!;
  const orders = wh.orders.filter(
    (o) => o.createdDay > state.day - windowDays && o.createdDay <= state.day,
  );
  const totals = new Map(SKU_IDS.map((skuId) => [skuId, { skuId, ik: 0, iq: 0 }]));
  let units = 0,
    items = 0;
  for (const order of orders) {
    const skus = new Set(order.items.map((line) => line.skuId));
    items += skus.size;
    for (const skuId of skus) totals.get(skuId)!.ik++;
    for (const line of order.items) {
      const row = totals.get(line.skuId)!;
      row.iq += line.quantity;
      units += line.quantity;
    }
  }
  const rows = [...totals.values()]
    .sort((a, b) => b.ik - a.ik || b.iq - a.iq)
    .map((row, i) => ({ ...row, grade: (['A', 'B', 'C'] as const)[Math.floor(i / 2)]! }));
  const grades = new Map(rows.map((r) => [r.skuId, r.grade]));
  const slots = Object.values(wh.slots);
  const misplacedSlots: {
    slotId: SlotId;
    skuId: SkuId;
    reason: 'slow-front' | 'fast-deep';
    candidates: SlotId[];
  }[] = [];
  for (const { id, batch, accessY } of slots) {
    if (!batch) continue;
    const skuId = batch.skuId;
    if (accessY === 2 && grades.get(skuId) === 'C')
      misplacedSlots.push({ slotId: id, skuId, reason: 'slow-front', candidates: [] });
    if (accessY !== 4 || grades.get(skuId) !== 'A') continue;
    const candidates = slots
      .filter(
        (s) =>
          s.accessY === 2 &&
          s.rackType === SKUS[skuId].storageClass &&
          (!s.batch || grades.get(s.batch.skuId) === 'C'),
      )
      .map((s) => s.id);
    if (candidates.length)
      misplacedSlots.push({ slotId: id, skuId, reason: 'fast-deep', candidates });
  }
  return {
    orderCount: orders.length,
    eq: orders.length ? units / orders.length : 0,
    en: orders.length ? items / orders.length : 0,
    rows,
    misplacedSlots,
  };
}
