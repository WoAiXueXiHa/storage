import {
  SKUS,
  type FleetDayState,
  type InventoryBatch,
  type Point,
  type SkuId,
  type SlotId,
  type SlotState,
} from '@storage/game-core';
import type { WorldPopup } from '../parkUi';
import { BAY_TEMP_0, forkliftFootprint, SLOT_WORLD_MAP, distance, type Rect } from './parkWorld';
export { BAY_TEMP_0 };

export const FORKLIFT_W = 72;
export const FORKLIFT_H = 64;
export const MIN_VEHICLE_SEP = 76;
export const RESUME_VEHICLE_SEP = 84;
const point = (x: number, y: number): Point => ({ x, y });
export const BAY_OWNED_0 = point(132, 536);
export const BAY_OWNED_1 = point(298, 536);
export const BAY_TEMP_1 = point(820, 468);
// The kiosk queue continues along its apron. Further units wait at the
// off-scene depot on the same access road when the painted area is full.
const KIOSK_QUEUE_BAY = point(822, 546);
export const BAY_LENT_0 = point(1218, 356);
export const BAY_LENT_1 = point(1338, 356);
export const DOCK_WORK = point(406, 406);
export const DOCK_WAIT = point(398, 342);
export const TRUNK_A1 = point(122, 294);
export const TRUNK_A2 = point(295, 294);
export const TRUNK_HUB = point(398, 294);
export const TRUNK_COLD = point(420, 294);
export const TRUNK_C1 = point(536, 294);
export const COLD_DOOR = point(420, 266);
const B_TRANSFER = point(1290, 452);
// Midway between trunk and exit lane: both retain 81 px of clearance.
const BAY_REFUGE = point(314, 375);
const yardExit = point(398, 456);
const rampEntrance = point(510, 456);

export type ZoneId =
  'AISLE_A1' | 'AISLE_A2' | 'COLD_DOOR' | 'AISLE_C1' | 'DOCK_LOAD_ZONE' | 'BAY_EXIT_LANE';
const aisleZones: Record<number, ZoneId> = {
  122: 'AISLE_A1',
  295: 'AISLE_A2',
  420: 'COLD_DOOR',
  536: 'AISLE_C1',
};
const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y;

// Each terminal has a single legal path to the trunk. Trim the common tail at the
// first shared junction so transfers never cut across a rack, pallet or fence.
function approach(p: Point): Point[] {
  const trunk = [TRUNK_A1, TRUNK_A2, TRUNK_HUB, TRUNK_COLD, TRUNK_C1, point(612, 294)];
  const west = [point(132, 456), point(298, 456), point(342, 456), yardExit];
  const dockLane = [yardExit, point(398, 406), DOCK_WAIT, TRUNK_HUB];
  const ramp = [point(1290, 650), point(510, 650), rampEntrance, ...dockLane];
  const yard = [BAY_TEMP_1, point(706, 468), point(706, 334), point(612, 334), trunk[5]!];
  let stem: Point[];
  if (p.y >= 768) stem = [p, point(p.x, 650), ...ramp.slice(1)];
  else if (p.x >= 1200) {
    stem = same(p, B_TRANSFER) ? [p, ...ramp] : [p, point(1290, 356), B_TRANSFER, ...ramp];
  } else if (same(p, BAY_TEMP_1)) stem = yard;
  else if (same(p, KIOSK_QUEUE_BAY)) stem = [p, point(706, 546), ...yard.slice(1)];
  else if (same(p, BAY_REFUGE))
    stem = [p, point(342, 375), BAY_TEMP_0, ...west.slice(2), ...dockLane.slice(1)];
  else if (same(p, DOCK_WORK)) stem = [p, ...dockLane.slice(1)];
  else if (p.y >= 438) stem = [p, ...west.filter((q) => q.x >= p.x), ...dockLane.slice(1)];
  else stem = [p, point(p.x, 294)];
  const join = stem.at(-1)!;
  const toHub = trunk.filter((q) => q.x >= Math.min(join.x, 398) && q.x <= Math.max(join.x, 398));
  if (join.x > 398) toHub.reverse();
  return [...stem, ...toHub].filter((q, i, a) => i === 0 || !same(a[i - 1]!, q));
}

function route(from: Point, to: Point): Point[] {
  if (from.x === to.x && aisleZones[to.x] && Math.max(from.y, to.y) <= 294)
    return same(from, to) ? [] : [to];
  const a = approach(from),
    b = approach(to);
  let i = a.length - 1,
    j = b.length - 1;
  while (i >= 0 && j >= 0 && same(a[i]!, b[j]!)) {
    i--;
    j--;
  }
  return [...a.slice(1, i + 2), ...b.slice(0, j + 1).reverse()];
}
function sortedSlots(ids: readonly SlotId[]) {
  return [...ids].sort((a, b) => {
    const p = SLOT_WORLD_MAP[a].aislePoint,
      q = SLOT_WORLD_MAP[b].aislePoint;
    return p.x - q.x || q.y - p.y || a.localeCompare(b);
  });
}
export function buildSlotPreviewRoute(ids: readonly SlotId[]): Point[] {
  const points = [DOCK_WORK];
  for (const p of [...sortedSlots(ids).map((id) => SLOT_WORLD_MAP[id].aislePoint), DOCK_WORK])
    points.push(...route(points.at(-1)!, p));
  return points;
}

export class ZoneLockTable {
  private owners = new Map<ZoneId, string>();
  tryAcquire(id: string, zone: ZoneId) {
    const owner = this.owners.get(zone);
    if (owner && owner !== id) return false;
    this.owners.set(zone, id);
    return true;
  }
  release(id: string, zone: ZoneId) {
    if (this.owners.get(zone) === id) this.owners.delete(zone);
  }
}

type Motion = 'TO_PICKUP' | 'TO_DROPOFF' | 'RETURNING';
type Status = Motion | 'IDLE' | 'LOADING' | 'UNLOADING' | 'WAITING_TRAFFIC';
export interface SlotLot {
  slotId: SlotId;
  batch: InventoryBatch;
  quantity: number;
}
export type Shipment =
  | { kind: 'putaway'; source: InventoryBatch; lot: SlotLot }
  | { kind: 'outbound'; lots: SlotLot[]; neighbor: boolean; receipt: string }
  | { kind: 'neighbor_buy'; batches: InventoryBatch[] };
export interface TransportOrder {
  id: string;
  seq: number;
  shipment: Shipment;
  dependsOnOrderIds: string[];
  picked: number;
  delivered: boolean;
  assigned: boolean;
}
type Waypoint = {
  pos: Point;
  motion: Motion;
  operation?: 'LOADING' | 'UNLOADING';
  slotId?: SlotId;
  refuge?: boolean;
  slow?: boolean;
};
export interface FleetVehicle {
  id: string;
  kind: 'owned' | 'rental' | 'borrowed';
  sprite: 'forklift' | 'forklift-rental' | 'forklift-neighbor';
  homeBay: Point;
  lent: boolean;
  pos: Point;
  facingLeft: boolean;
  status: Status;
  actionProgress: number;
  carry: { skuId: SkuId; quantity: number } | null;
  heldZones: ZoneId[];
  currentOrderId: string | null;
  itinerary: Waypoint[];
  authority: Waypoint[];
  wait: number;
  pedestrianWait: number;
  blocker: string | null;
  jobs: number;
}
export interface VisualEvents {
  slotFx: { slotId: SlotId; kind: 'added' | 'removed' }[];
  popups: WorldPopup[];
}
export interface FleetSimulation {
  vehicles: FleetVehicle[];
  visitor: FleetVehicle | null;
  orders: TransportOrder[];
  orderSeq: number;
  eventSeq: number;
  inventoryVersion: number;
  stagingOrder: string[];
  locks: ZoneLockTable;
  events: VisualEvents;
}
function vehicle(
  id: string,
  kind: FleetVehicle['kind'],
  homeBay: Point,
  pos = homeBay,
): FleetVehicle {
  return {
    id,
    kind,
    sprite:
      kind === 'owned' ? 'forklift' : kind === 'rental' ? 'forklift-rental' : 'forklift-neighbor',
    homeBay,
    pos,
    lent: false,
    facingLeft: false,
    status: 'IDLE',
    actionProgress: 0,
    carry: null,
    heldZones: [],
    currentOrderId: null,
    itinerary: [],
    authority: [],
    wait: 0,
    pedestrianWait: 0,
    blocker: null,
    jobs: 0,
  };
}
export function createFleetSimulation(fleet: FleetDayState): FleetSimulation {
  const sim: FleetSimulation = {
    vehicles: [],
    visitor: null,
    orders: [],
    orderSeq: 0,
    eventSeq: 0,
    inventoryVersion: 0,
    stagingOrder: [],
    locks: new ZoneLockTable(),
    events: { slotFx: [], popups: [] },
  };
  syncFleetRoster(sim, fleet);
  flushFleetSimulation(sim);
  return sim;
}
export function presentVehicles(sim: FleetSimulation) {
  return sim.visitor ? [...sim.vehicles, sim.visitor] : sim.vehicles;
}
export function fleetRenderSnapshot(sim: FleetSimulation) {
  return presentVehicles(sim).map(
    ({ id, kind, sprite, pos, lent, status, facingLeft, carry, actionProgress }) => ({
      id,
      kind,
      sprite,
      pos,
      lent,
      status,
      facingLeft,
      carry,
      actionProgress,
    }),
  );
}
function leg(
  v: FleetVehicle,
  to: Point,
  motion: Motion,
  operation?: Waypoint['operation'],
  slotId?: SlotId,
) {
  const start = v.itinerary.at(-1)?.pos ?? v.authority.at(-1)?.pos ?? v.pos;
  const path = route(start, to);
  if (!path.length) path.push(to);
  const steps: Waypoint[] = path.map((pos) => ({ pos, motion }));
  Object.assign(steps.at(-1)!, { operation, slotId, refuge: !!slotId && to.y <= 196 });
  v.itinerary.push(...steps);
}
function park(v: FleetVehicle) {
  if (!same(v.itinerary.at(-1)?.pos ?? v.authority.at(-1)?.pos ?? v.pos, v.homeBay))
    leg(v, v.homeBay, 'RETURNING');
  if (v.itinerary.length && v.status === 'IDLE') v.status = 'RETURNING';
}
const overflowBay = (n: number) => point(1420 + 90 * n, 790);
function entranceAvailable(sim: FleetSimulation, entrance: Point) {
  return presentVehicles(sim).every(
    (v) =>
      distance(v.pos, entrance) >= MIN_VEHICLE_SEP &&
      segments(v.pos, v.authority).every(
        (segment) => clearance(segment, [entrance, entrance]) >= MIN_VEHICLE_SEP,
      ),
  );
}
export function syncFleetRoster(sim: FleetSimulation, fleet: FleetDayState) {
  const counts = {
    owned: fleet.ownedCount,
    rental: fleet.publicRented,
    borrowed: fleet.borrowedFromNeighbor,
  };
  sim.vehicles = sim.vehicles.filter((v) => Number(v.id.split('-')[1]) < counts[v.kind]);
  for (const kind of ['owned', 'rental', 'borrowed'] as const) {
    for (let i = 0; i < counts[kind]; i++) {
      const id = kind + '-' + i;
      if (sim.vehicles.some((v) => v.id === id)) continue;
      const temps = sim.vehicles.filter((v) => v.kind !== 'owned');
      const bays = [
        BAY_TEMP_0,
        BAY_TEMP_1,
        KIOSK_QUEUE_BAY,
        ...Array.from({ length: temps.length }, (_, j) => overflowBay(j)),
      ];
      const home =
        kind === 'owned'
          ? i === 0
            ? BAY_OWNED_0
            : BAY_OWNED_1
          : bays.find((b) => temps.every((v) => !same(v.homeBay, b)))!;
      const starts = kind === 'borrowed' ? [BAY_LENT_0, BAY_LENT_1] : [BAY_TEMP_1, KIOSK_QUEUE_BAY];
      let depot = 0;
      while (!starts.some((p) => entranceAvailable(sim, p))) starts.push(overflowBay(depot++));
      const start = starts.find((p) => entranceAvailable(sim, p))!;
      const v = vehicle(id, kind, home, kind === 'owned' ? home : start);
      sim.vehicles.push(v);
      park(v);
    }
  }
  const owned = sim.vehicles.filter((v) => v.kind === 'owned');
  let delta = fleet.lentToNeighbor - owned.filter((v) => v.lent).length;
  for (const v of owned.sort((a, b) => Number(b.status === 'IDLE') - Number(a.status === 'IDLE'))) {
    const lending = delta > 0;
    if (!delta || v.lent === lending) continue;
    v.lent = lending;
    v.homeBay = v.lent
      ? owned.some((w) => w !== v && same(w.homeBay, BAY_LENT_0))
        ? BAY_LENT_1
        : BAY_LENT_0
      : v.id === 'owned-0'
        ? BAY_OWNED_0
        : BAY_OWNED_1;
    // A busy vehicle finishes its accepted work before driving to the new owner.
    park(v);
    delta += v.lent ? -1 : 1;
  }
}
function lots(s: Shipment): SlotLot[] {
  return s.kind === 'putaway' ? [s.lot] : s.kind === 'outbound' ? s.lots : [];
}
export function enqueueTransportOrder(sim: FleetSimulation, shipment: Shipment) {
  if (shipment.kind === 'outbound') {
    const byId = new Map(shipment.lots.map((l) => [l.slotId, l]));
    shipment = { ...shipment, lots: sortedSlots([...byId.keys()]).map((id) => byId.get(id)!) };
  }
  const incoming = shipment;
  const ids = new Set(lots(incoming).map((l) => l.slotId));
  const dependencies = sim.orders.filter(
    (o) =>
      lots(o.shipment).some((l) => ids.has(l.slotId)) ||
      (incoming.kind === 'putaway' &&
        o.shipment.kind === 'neighbor_buy' &&
        o.shipment.batches.some((b) => b.batchId === incoming.source.batchId)),
  );
  const seq = ++sim.orderSeq;
  const order: TransportOrder = {
    id: 'order-' + seq,
    seq,
    shipment,
    dependsOnOrderIds: dependencies.map((o) => o.id),
    picked: 0,
    delivered: false,
    assigned: false,
  };
  sim.orders.push(order);
  sim.inventoryVersion++;
  return order;
}
function adjust(batches: Map<string, InventoryBatch>, batch: InventoryBatch, delta: number) {
  const existing = batches.get(batch.batchId);
  batches.set(batch.batchId, { ...batch, quantity: (existing?.quantity ?? 0) + delta });
}
// Each unconsumed order line is its own reservation. Applying the inverse
// delta to the committed batch also handles a slot reused by a different SKU.
export function getProjectedSlot(slotId: SlotId, logicalSlot: SlotState, sim: FleetSimulation) {
  const batches = new Map<string, InventoryBatch>();
  if (logicalSlot.batch) batches.set(logicalSlot.batch.batchId, logicalSlot.batch);
  let inboundSkuId: SkuId | null = null;
  for (const o of sim.orders) {
    const s = o.shipment;
    if (s.kind === 'putaway' && !o.delivered && s.lot.slotId === slotId) {
      adjust(batches, s.lot.batch, -s.lot.quantity);
      inboundSkuId = s.lot.batch.skuId;
    }
    if (s.kind === 'outbound')
      for (const l of s.lots.slice(o.picked))
        if (l.slotId === slotId) adjust(batches, l.batch, l.quantity);
  }
  return {
    displayBatch: [...batches.values()].find((b) => b.quantity > 0) ?? null,
    inboundPending: inboundSkuId !== null,
    inboundSkuId,
  };
}
export function getProjectedStaging(
  logicalStaging: readonly InventoryBatch[],
  sim: FleetSimulation,
) {
  const batches = new Map(logicalStaging.map((b) => [b.batchId, b]));
  for (const o of sim.orders) {
    const s = o.shipment;
    if (s.kind === 'putaway' && !o.picked) adjust(batches, s.source, s.lot.quantity);
    if (s.kind === 'neighbor_buy' && !o.delivered)
      for (const b of s.batches) adjust(batches, b, -b.quantity);
  }
  const visible: InventoryBatch[] = [];
  for (const id of new Set([...sim.stagingOrder, ...batches.keys()])) {
    const b = batches.get(id);
    if (b && b.quantity > 0) visible.push(b);
  }
  return visible;
}
export function consumeVisualEvents(sim: FleetSimulation) {
  const events = sim.events;
  sim.events = { slotFx: [], popups: [] };
  return events;
}
export function flushFleetSimulation(sim: FleetSimulation) {
  for (const o of sim.orders) o.delivered = true;
  sim.orders = [];
  sim.visitor = null;
  sim.stagingOrder = [];
  sim.locks = new ZoneLockTable();
  consumeVisualEvents(sim);
  sim.inventoryVersion++;
  for (const v of sim.vehicles)
    Object.assign(v, vehicle(v.id, v.kind, v.homeBay), { lent: v.lent });
}

function planOrder(v: FleetVehicle, o: TransportOrder) {
  v.currentOrderId = o.id;
  v.jobs++;
  const s = o.shipment;
  if (s.kind === 'putaway') {
    leg(v, DOCK_WORK, 'TO_PICKUP', 'LOADING');
    leg(v, SLOT_WORLD_MAP[s.lot.slotId].aislePoint, 'TO_DROPOFF', 'UNLOADING', s.lot.slotId);
  } else if (s.kind === 'outbound') {
    for (const l of s.lots)
      leg(v, SLOT_WORLD_MAP[l.slotId].aislePoint, 'TO_PICKUP', 'LOADING', l.slotId);
    leg(v, s.neighbor ? B_TRANSFER : DOCK_WORK, 'TO_DROPOFF', 'UNLOADING');
  } else {
    leg(v, B_TRANSFER, 'TO_PICKUP', 'LOADING');
    leg(v, DOCK_WORK, 'TO_DROPOFF', 'UNLOADING');
  }
  park(v);
  v.status = 'TO_PICKUP';
}

function transfer(sim: FleetSimulation, v: FleetVehicle, o: TransportOrder) {
  const s = o.shipment;
  const step = v.authority[0]!;
  let popup = '';
  let at = v.pos;
  if (step.operation === 'LOADING') {
    const l =
      s.kind === 'neighbor_buy'
        ? { batch: s.batches[0]!, quantity: s.batches.reduce((n, b) => n + b.quantity, 0) }
        : s.kind === 'putaway'
          ? s.lot
          : s.lots[o.picked]!;
    const { batch, quantity } = l;
    v.carry = { skuId: batch.skuId, quantity: (v.carry?.quantity ?? 0) + quantity };
    o.picked++;
    if (s.kind === 'outbound') popup = '-' + quantity + ' 已铲出';
  } else {
    v.carry = null;
    o.delivered = true;
    popup =
      s.kind === 'outbound'
        ? s.receipt
        : s.kind === 'neighbor_buy'
          ? '邻仓来货已到月台'
          : '+' + s.lot.quantity + ' ' + SKUS[s.lot.batch.skuId].name + '!';
  }
  if (step.slotId) {
    const meta = SLOT_WORLD_MAP[step.slotId];
    at = { x: meta.cx, y: meta.y + 44 };
    sim.events.slotFx.push({
      slotId: step.slotId,
      kind: step.operation === 'LOADING' ? 'removed' : 'added',
    });
  }
  if (popup)
    sim.events.popups.push({
      id: 'fx-' + ++sim.eventSeq,
      x: at.x,
      y: at.y - 50,
      text: popup,
      tone: step.operation === 'LOADING' ? 'gold' : 'good',
    });
  sim.inventoryVersion++;
}

// Reserve a traversable corridor as far as the next deep shelf or private bay.
// A waiting truck stays in its refuge, leaving the exit open for the incumbent.
type Segment = readonly [Point, Point];
function segments(start: Point, steps: readonly Waypoint[]): Segment[] {
  return steps.map((s, i) => [i ? steps[i - 1]!.pos : start, s.pos]);
}
function clearance([a, b]: Segment, [c, d]: Segment) {
  const gap = (a: number, b: number, c: number, d: number) =>
    Math.max(0, Math.min(a, b) - Math.max(c, d), Math.min(c, d) - Math.max(a, b));
  return Math.hypot(gap(a.x, b.x, c.x, d.x), gap(a.y, b.y, c.y, d.y));
}
function admit(sim: FleetSimulation, v: FleetVehicle) {
  const end = v.itinerary.findIndex((s) => s.refuge);
  const run = v.itinerary.slice(0, end < 0 ? undefined : end + 1);
  const path = segments(v.pos, run);
  for (const other of presentVehicles(sim)) {
    if (other.id === v.id) continue;
    const occupied: Segment[] = [[other.pos, other.pos], ...segments(other.pos, other.authority)];
    // Retain the entire single-entry aisle until its occupant is back on the trunk.
    if (
      other.pos.y < 294 &&
      aisleZones[other.pos.x] &&
      path.some(([a, b]) => a.x === other.pos.x && b.x === a.x && Math.min(a.y, b.y) < 294)
    )
      return false;
    const minimum =
      other.lent && other.status === 'IDLE' && other.pos.x >= 1200 ? FORKLIFT_W : MIN_VEHICLE_SEP;
    if (path.some((a) => occupied.some((b) => clearance(a, b) < minimum))) {
      if (
        !other.authority.length &&
        same(other.pos, BAY_TEMP_0) &&
        other.itinerary[0]?.pos.y !== BAY_REFUGE.y
      ) {
        const shunt = along(route(other.pos, BAY_REFUGE), 'RETURNING');
        shunt.at(-1)!.refuge = true;
        const resume = other.itinerary.length
          ? along(route(BAY_REFUGE, other.pos), 'RETURNING')
          : [];
        other.itinerary.unshift(...shunt, ...resume);
        other.status = 'RETURNING';
      }
      return false;
    }
  }
  v.authority = v.itinerary.splice(0, run.length);
  return true;
}
function zoneBetween(a: Point, b: Point): ZoneId | undefined {
  if (a.x === b.x && Math.min(a.y, b.y) < 294) return aisleZones[a.x];
  if (
    (a.x === 398 && b.x === 398 && Math.min(a.y, b.y) >= 294) ||
    same(a, DOCK_WORK) ||
    same(b, DOCK_WORK)
  )
    return 'DOCK_LOAD_ZONE';
  if (
    (a.y === 456 && b.y === 456 && Math.max(a.x, b.x) <= 510) ||
    (a.x === b.x &&
      [132, 298, 342].includes(a.x) &&
      Math.min(a.y, b.y) >= 438 &&
      Math.max(a.y, b.y) <= 536)
  )
    return 'BAY_EXIT_LANE';
}
function releaseZones(sim: FleetSimulation, v: FleetVehicle) {
  for (const z of v.heldZones) sim.locks.release(v.id, z);
  v.heldZones = [];
}
function finishStep(sim: FleetSimulation, v: FleetVehicle) {
  v.authority.shift();
  v.actionProgress = 0;
  if (
    v.pos.y === 294 ||
    same(v.pos, yardExit) ||
    same(v.pos, rampEntrance) ||
    same(v.pos, v.homeBay)
  )
    releaseZones(sim, v);
  if (v.pos.y === 294 && v.currentOrderId && v.status === 'RETURNING') {
    const done = sim.orders.find((o) => o.id === v.currentOrderId);
    if (done?.delivered && done.shipment.kind === 'putaway') {
      sim.orders = sim.orders.filter((o) => o !== done);
      v.currentOrderId = null;
      const next = sim.orders.find((o) => o.shipment.kind === 'putaway' && readyOrder(sim, o));
      if (next && !v.lent) {
        // Only replace the reserved return route when the entire next run is available.
        const candidate = { ...v, authority: [], itinerary: [] } as FleetVehicle;
        planOrder(candidate, next);
        if (admit(sim, candidate)) {
          Object.assign(v, candidate);
          next.assigned = true;
          return;
        }
      }
    }
  }
  if (v.itinerary.length || v.authority.length) {
    v.status = (v.authority[0] ?? v.itinerary[0])!.motion;
    return;
  }
  if (v.currentOrderId) sim.orders = sim.orders.filter((o) => o.id !== v.currentOrderId);
  v.currentOrderId = null;
  v.status = 'IDLE';
  releaseZones(sim, v);
  if (sim.visitor === v) sim.visitor = null;
}
function precedence(sim: FleetSimulation, v: FleetVehicle) {
  const next = (v.authority[0] ?? v.itinerary[0])?.pos;
  const exiting = v.heldZones.length && next && (next.y === 294 || same(next, yardExit));
  return [
    exiting ? 0 : 1,
    v.carry ? 0 : 1,
    sim.orders.find((o) => o.id === v.currentOrderId)?.seq ?? Infinity,
  ];
}
function priority(sim: FleetSimulation, a: FleetVehicle, b: FleetVehicle) {
  const x = precedence(sim, a),
    y = precedence(sim, b);
  return x[0]! - y[0]! || x[1]! - y[1]! || x[2]! - y[2]! || a.id.localeCompare(b.id);
}
function along(points: Point[], motion: Motion, slow = false): Waypoint[] {
  return points.map((pos) => ({ pos, motion, slow }));
}

function yieldTrunk(v: FleetVehicle, dx: number) {
  const { pos: p } = v;
  const step = v.authority[0]!;
  // The 36 px siding alone cannot pass a 72 px truck. Continue to a refuge
  // on the yielding vehicle's side and re-request its route after the pass.
  const outward =
    dx < 0
      ? [point(p.x, 330), point(612, 330), point(612, 334), point(706, 334)]
      : p.x >= 314
        ? [point(p.x, 330), point(314, 330), BAY_REFUGE]
        : [point(122, 294), point(122, 196)];
  const back = [...outward.slice(0, -1).reverse(), p];
  v.itinerary = [...along(back, step.motion), ...v.authority, ...v.itinerary];
  v.authority = along(outward, step.motion);
  v.wait = 0;
}

function bypassPedestrian(sim: FleetSimulation, v: FleetVehicle, player: Point) {
  const { pos: p } = v,
    first = v.authority[0]!;
  // The marked siding and the west side of the dock have lateral clearance.
  const trunk = p.y === 294 && first.pos.y === 294 && p.x >= 314;
  const dock = p.x === 398 && first.pos.x === 398 && p.y >= 294 && p.y <= 406;
  if (!trunk && !dock) return false;
  const axis = trunk ? 'x' : 'y';
  const sign = Math.sign(first.pos[axis] - p[axis]);
  let end = 0;
  while (end + 1 < v.authority.length && !v.authority[end]!.operation) {
    const next = v.authority[end + 1]!.pos,
      prev = v.authority[end]!.pos;
    if (
      (trunk ? next.y !== 294 || next.x < 314 : next.x !== 398 || next.y < 294 || next.y > 406) ||
      Math.sign(next[axis] - prev[axis]) !== sign
    )
      break;
    end++;
  }
  const last = v.authority[end]!,
    q = last.pos;
  if (sign * (q[axis] - player[axis]) < 20 || (trunk && q.x < 314)) return false;
  const bypass = trunk ? [point(p.x, 330), point(q.x, 330)] : [point(366, p.y), point(366, q.y)];
  const detour = [...along(bypass, first.motion, true), { ...last, slow: true }];
  const path = segments(p, detour);
  if (
    presentVehicles(sim).some(
      (w) =>
        w !== v &&
        path.some((a) =>
          [[w.pos, w.pos] as Segment, ...segments(w.pos, w.authority)].some(
            (b) => clearance(a, b) < MIN_VEHICLE_SEP,
          ),
        ),
    )
  )
    return false;
  v.authority.splice(0, end + 1, ...detour);
  return true;
}

function advance(sim: FleetSimulation, v: FleetVehicle, dt: number, player?: Point) {
  if (v.status === 'IDLE') return;
  if (!v.authority.length && !admit(sim, v)) {
    v.status = 'WAITING_TRAFFIC';
    return;
  }
  const step = v.authority[0]!;
  const p = v.pos,
    q = step.pos,
    len = distance(p, q);
  if (len === 0) {
    if (step.operation) {
      v.status = step.operation;
      v.facingLeft =
        !!step.slotId &&
        (step.slotId.startsWith('A-1') || SLOT_WORLD_MAP[step.slotId].aislePoint.x === 295);
      const before = v.actionProgress;
      v.actionProgress = Math.min(1, before + dt / 0.42);
      const threshold = step.operation === 'LOADING' ? 0.45 : 0.55;
      if (before < threshold && v.actionProgress >= threshold)
        transfer(
          sim,
          v,
          sim.orders.find((o) => o.id === v.currentOrderId)!,
        );
      if (v.actionProgress < 1) return;
    }
    finishStep(sim, v);
    return;
  }
  const zone = zoneBetween(p, q);
  if (zone && !v.heldZones.includes(zone)) {
    if (!sim.locks.tryAcquire(v.id, zone)) {
      v.status = 'WAITING_TRAFFIC';
      return;
    }
    v.heldZones.push(zone);
  }
  const dx = (q.x - p.x) / len,
    dy = (q.y - p.y) / len;
  let speed = step.slow ? 55 : 244;
  if (
    !step.slow &&
    player &&
    distance(p, player) <= 56 &&
    (player.x - p.x) * dx + (player.y - p.y) * dy > 0.65 * distance(p, player)
  ) {
    v.pedestrianWait += dt;
    if (v.pedestrianWait <= 2) {
      v.status = 'WAITING_TRAFFIC';
      return;
    }
    if (bypassPedestrian(sim, v, player)) return;
    speed = 55;
  } else v.pedestrianWait = 0;
  const travel = dt * speed;
  const cand = travel >= len ? q : point(p.x + dx * travel, p.y + dy * travel);
  const blocker = presentVehicles(sim).find(
    (w) =>
      w !== v &&
      !(w.lent && w.status === 'IDLE' && w.pos.x >= 1200) &&
      distance(cand, w.pos) < (w.id === v.blocker ? RESUME_VEHICLE_SEP : MIN_VEHICLE_SEP) &&
      distance(cand, w.pos) < distance(p, w.pos),
  );
  if (blocker) {
    v.status = 'WAITING_TRAFFIC';
    v.blocker = blocker.id;
    v.wait += dt;
    // The siding is only 36 px off the trunk. Yield longitudinal clearance
    // as well before merging back; the same envelope checks apply throughout.
    if (
      v.wait > 0.35 &&
      blocker.blocker === v.id &&
      p.y === 294 &&
      blocker.pos.y === 294 &&
      q.y === 294 &&
      priority(sim, v, blocker) > 0
    ) {
      yieldTrunk(v, dx);
    }
    return;
  }
  v.blocker = null;
  v.wait = 0;
  v.status = step.motion;
  if (dx) v.facingLeft = dx < 0;
  v.pos = cand;
  if (same(cand, q) && !step.operation) finishStep(sim, v);
}
function readyOrder(sim: FleetSimulation, o: TransportOrder) {
  return !o.assigned && !o.dependsOnOrderIds.some((id) => sim.orders.some((dep) => dep.id === id));
}
function tick(sim: FleetSimulation, dt: number, playerPos?: Point) {
  const ready = sim.orders.filter((o) => readyOrder(sim, o));
  for (const o of ready) {
    let v: FleetVehicle | undefined;
    if (o.shipment.kind === 'neighbor_buy') {
      if (sim.visitor || !entranceAvailable(sim, B_TRANSFER)) continue;
      sim.visitor = vehicle('delivery-' + o.seq, 'borrowed', B_TRANSFER);
      v = sim.visitor;
    } else
      v = sim.vehicles
        .filter((w) => !w.lent && w.status === 'IDLE')
        .sort((a, b) => a.jobs - b.jobs || a.id.localeCompare(b.id))[0];
    if (v) {
      planOrder(v, o);
      o.assigned = true;
    }
  }
  for (const v of [...presentVehicles(sim)].sort((a, b) => priority(sim, a, b)))
    advance(sim, v, dt, playerPos);
  if (!sim.orders.length && sim.vehicles.every((v) => v.status === 'IDLE')) {
    for (const v of sim.vehicles) park(v);
  }
}
export function stepFleetSimulation(sim: FleetSimulation, dt: number, playerPos?: Point) {
  // Keep the swept distance below the safety margin even on slow frames.
  const ticks = Math.ceil(dt / 0.02);
  for (let i = 0; i < ticks; i++) tick(sim, dt / ticks, playerPos);
}
export function getFleetPlayerObstacles(sim: FleetSimulation): Rect[] {
  return presentVehicles(sim)
    .filter(
      (v) =>
        v.pos.x < 650 &&
        v.pos.y <= 536 &&
        ['IDLE', 'LOADING', 'UNLOADING', 'WAITING_TRAFFIC'].includes(v.status),
    )
    .map((v) => forkliftFootprint(v.pos));
}
