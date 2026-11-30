import { SLOT_WORLD_MAP } from './scene/parkWorld';
import {
  syncFleetRoster,
  flushFleetSimulation,
  getProjectedStaging,
  enqueueTransportOrder,
  type FleetSimulation,
} from './scene/fleetTraffic';
import {
  type ActionFailure,
  type GameAction,
  type GameState,
  type NeighborObservation,
  type ParkState,
  type Point,
  type PutawayPreview,
  type ActionResult,
  SKUS,
  inspectionProceeds,
  type LotQuality,
  type WarehouseState,
  type Pick,
  type SkuId,
  type StagingPick,
} from '@storage/game-core';

export type PutawayResult = PutawayPreview | ActionFailure;

export type ParkGame = GameState & { park: ParkState };
type WithoutId<T> = T extends GameAction ? Omit<T, 'actionId'> : never;
export type Act = (command: WithoutId<GameAction>) => boolean;

export interface StationProps {
  state: ParkGame;
  act: Act;
}

export interface WorldPopup {
  id: string;
  x: number;
  y: number;
  text: string;
  tone?: 'good' | 'warn' | 'gold';
}

export const art = (name: string) => import.meta.env.BASE_URL + 'art/' + name + '.png';

export function pickedBySku(
  warehouse: WarehouseState,
  picks: readonly Pick[],
  stagingPicks: readonly StagingPick[],
) {
  const totals = new Map<SkuId, number>();
  for (const pick of picks) {
    const batch = warehouse.slots[pick.slotId].batch;
    if (batch) totals.set(batch.skuId, (totals.get(batch.skuId) ?? 0) + pick.quantity);
  }
  for (const pick of stagingPicks) {
    const batch = warehouse.staging.find((b) => b.batchId === pick.batchId)!;
    totals.set(batch.skuId, (totals.get(batch.skuId) ?? 0) + pick.quantity);
  }
  return totals;
}

export function manifestWarning(quality: LotQuality | undefined) {
  if (!quality || quality.inspected || quality.tag === 'clean') return '';
  return quality.tag === 'bumpy' ? '颠簸压痕' : '雨途受潮';
}

export const personalities = {
  rational: '老陈 · 只算账',
  reciprocal: '林叔 · 重人情',
  opportunistic: '周老板 · 趁火打劫',
};

export const moods = { friendly: '和气', neutral: '平静', cold: '冷淡' };

export const phases = {
  morning: '早间',
  bidding: '暗标',
  dispatch: '发运',
  evening: '晚间',
};

export const phaseTitles = {
  morning: '早间收货',
  bidding: '上午暗标',
  dispatch: '白天发运',
  evening: '晚间订货',
};

export function requestText(request: NeighborObservation['activeRequest']) {
  if (!request) return '暂无求助';
  return request.topic === 'borrow_forklift'
    ? '求借 1 台叉车'
    : '求购' + SKUS[request.skuId].name + ' × ' + request.quantity;
}

export type ActiveOverlay =
  null | 'dispatch' | 'neighbor' | 'bulletin' | 'rental' | 'desk' | 'guide';

export interface WorldRoutePreview {
  points: Point[];
  label?: string;
  ok: boolean;
}

/** Translate one committed action into physical trips, using only confirmed quantities and receipts. */
export function recordFleetAction(
  sim: FleetSimulation,
  before: ParkGame,
  action: GameAction,
  result: Extract<ActionResult, { ok: true }>,
) {
  const after = result.nextState as ParkGame;
  const wh = before.warehouses.player!,
    next = after.warehouses.player!;
  if (wh.staging !== next.staging)
    sim.stagingOrder = getProjectedStaging(wh.staging, sim).map((b) => b.batchId);
  syncFleetRoster(sim, after.park.fleets.player);
  if (action.type === 'SETTLE_EVENING' || action.type === 'SLEEP_NEXT_DAY') {
    flushFleetSimulation(sim);
    return;
  }
  if (action.type === 'PUTAWAY' || action.type === 'QUICK_PUTAWAY') {
    // QUICK_PUTAWAY processes staging in order, including partial batches split across slots.
    const sources = wh.staging.map((batch) => ({
      batch,
      used: batch.quantity - (next.staging.find((b) => b.batchId === batch.batchId)?.quantity ?? 0),
    }));
    for (const e of result.events)
      if (e.type === 'PUTAWAY_COMPLETED') {
        const batch = next.slots[e.slotId].batch!;
        const source = sources.find((s) => s.used > 0 && s.batch.skuId === batch.skuId)!;
        source.used -= e.quantity;
        enqueueTransportOrder(sim, {
          kind: 'putaway',
          source: source.batch,
          lot: { slotId: e.slotId, batch, quantity: e.quantity },
        });
      }
  }
  const moved = result.events.find((e) => e.type === 'SLOT_RELOCATED');
  if (moved) {
    sim.events.slotFx.push(
      { slotId: moved.fromSlotId, kind: 'removed' },
      { slotId: moved.toSlotId, kind: 'added' },
    );
    const target = SLOT_WORLD_MAP[moved.toSlotId];
    sim.events.popups.push({
      id: 'fx-' + ++sim.eventSeq,
      x: target.cx,
      y: target.cy,
      text: `移库 ×${moved.quantity} · ${moved.steps} 步 · −¥${moved.fee}`,
      tone: 'gold',
    });
    return;
  }
  const deal = result.parkEvents?.some((e) => e.type === 'NEIGHBOR_DEAL');
  if (deal && action.type === 'NEGOTIATE_NEIGHBOR' && action.payload.topic === 'buy_stock') {
    const batches = next.staging.filter(
      (b) => !wh.staging.some((old) => old.batchId === b.batchId),
    );
    enqueueTransportOrder(sim, { kind: 'neighbor_buy', batches });
  }
  const sale = result.events.find(
    (e) =>
      e.type === 'ORDER_FULFILLED' ||
      e.type === 'BATCH_ORDERS_FULFILLED' ||
      e.type === 'MARKET_SALE',
  );
  const picks =
    action.type === 'FULFILL_ORDER' ||
    action.type === 'FULFILL_BATCH_ORDERS' ||
    action.type === 'SELL_TO_MARKET'
      ? action.payload.picks
      : deal && action.type === 'NEGOTIATE_NEIGHBOR' && action.payload.topic === 'sell_expiring'
        ? [action.payload]
        : deal && action.type === 'RESPOND_NEIGHBOR_REQUEST' && action.payload.accept
          ? action.payload.picks
          : undefined;
  const inspection = result.parkEvents?.find((e) => e.type === 'BATCH_INSPECTED');
  const popup = inspection?.defectsFound
    ? `索赔成功 +¥${inspectionProceeds(inspection)}`
    : sale && picks?.length === 0
      ? `月台直发装车 +¥${sale.revenue} · 0 步`
      : '';
  if (popup)
    sim.events.popups.push({
      id: 'fx-' + ++sim.eventSeq,
      x: 482,
      y: 370,
      text: popup,
      tone: 'good',
    });
  if (picks?.length)
    enqueueTransportOrder(sim, {
      kind: 'outbound',
      neighbor: !!deal,
      receipt:
        sale?.type === 'BATCH_ORDERS_FULFILLED'
          ? `波次装车 (${sale.orderIds.length}单) +¥${sale.revenue} · ${sale.tripSteps}步`
          : sale
            ? `装车营收 +¥${sale.revenue} · ${sale.tripSteps}步`
            : '已交接给 B 仓',
      lots: picks.map(({ slotId, quantity }) => ({
        slotId,
        quantity,
        batch: wh.slots[slotId].batch!,
      })),
    });
}
