import { describe, it, expect } from 'vitest';
import {
  createParkState,
  dispatchAction,
  type InventoryBatch,
  type SlotId,
  type SlotState,
  type GameAction,
} from '@storage/game-core';
import { recordFleetAction } from '../../parkUi';
import {
  BAY_TEMP_1,
  DOCK_WORK,
  FORKLIFT_W,
  createFleetSimulation,
  syncFleetRoster,
  stepFleetSimulation,
  enqueueTransportOrder,
  consumeVisualEvents,
  getProjectedSlot,
  getProjectedStaging,
  flushFleetSimulation,
  presentVehicles,
  type FleetSimulation,
  type SlotLot,
} from '../fleetTraffic';
import { distance, SLOT_WORLD_MAP } from '../parkWorld';

const state = createParkState(777);
const wh = state.warehouses.player!;
const roster = state.park.fleets.player;
it('纯越库不派空车，月台直接显示装车回执', () => {
  const before = createParkState(3);
  before.park.phase = 'dispatch';
  const dock = before.warehouses.player!.staging[0]!;
  before.warehouses.player!.orders = [
    {
      id: 'dock',
      createdDay: 1,
      dueDay: 1,
      status: 'open',
      items: [{ skuId: dock.skuId, quantity: 2, unitPrice: 40 }],
    },
  ];
  const action: GameAction = {
    type: 'FULFILL_ORDER',
    actionId: 'dock',
    payload: { orderId: 'dock', picks: [], stagingPicks: [{ batchId: dock.batchId, quantity: 2 }] },
  };
  const result = dispatchAction(before, action);
  if (!result.ok) throw Error(result.error.message);
  const sim = createFleetSimulation(before.park.fleets.player);
  recordFleetAction(sim, before, action, result);
  expect(sim.orders).toHaveLength(0);
  expect(consumeVisualEvents(sim).popups).toMatchObject([{ text: '月台直发装车 +¥80 · 0 步' }]);
});
const create = () => createFleetSimulation(roster);
const box = (quantity: number, batchId = 'staged'): InventoryBatch => ({
  ...wh.staging[0]!,
  batchId,
  quantity,
});
const lot = (slotId: SlotId, quantity = 2, batch = box(quantity, slotId)): SlotLot => ({
  slotId,
  quantity,
  batch,
});
const slot = (id: SlotId, batch: InventoryBatch | null): SlotState => ({ ...wh.slots[id], batch });
const put = (sim: FleetSimulation, l: SlotLot, source = l.batch) =>
  enqueueTransportOrder(sim, { kind: 'putaway', source, lot: l });
const ship = (sim: FleetSimulation, lots: SlotLot[], neighbor = false) =>
  enqueueTransportOrder(sim, {
    kind: 'outbound',
    lots,
    neighbor,
    receipt: neighbor ? 'B 仓交接' : '装车营收 +¥120',
  });
const project = (sim: FleetSimulation, l: SlotLot, logical: InventoryBatch | null) =>
  getProjectedSlot(l.slotId, slot(l.slotId, logical), sim);
function until(sim: FleetSimulation, done: () => boolean, frame?: () => void) {
  for (let n = 0; n < 12000; n++) {
    if (done()) return;
    const before = presentVehicles(sim).map((v) => ({ id: v.id, pos: v.pos }));
    stepFleetSimulation(sim, 0.02);
    const vehicles = presentVehicles(sim);
    for (const [i, v] of vehicles.entries()) {
      const prev = before.find((b) => b.id === v.id);
      if (prev && prev.pos.x !== v.pos.x && prev.pos.y !== v.pos.y)
        throw Error('非正交行驶 ' + v.id);
      if (v.heldZones.filter((z) => z !== 'BAY_EXIT_LANE').length > 1)
        throw Error('同时持有两个末端锁');
      for (const w of vehicles.slice(i + 1))
        if (distance(v.pos, w.pos) < FORKLIFT_W)
          throw Error('重叠 ' + JSON.stringify([v.pos, w.pos]));
    }
    frame?.();
  }
  throw Error(
    '车队超时 ' +
      JSON.stringify(
        presentVehicles(sim).map((v) => [
          v.id,
          v.status,
          v.pos,
          v.currentOrderId,
          v.heldZones,
          v.authority[0],
          v.itinerary[0],
        ]),
      ),
  );
}
function finish(sim: FleetSimulation, frame?: () => void) {
  until(
    sim,
    () =>
      !sim.orders.length &&
      !sim.visitor &&
      sim.vehicles.every((v) => v.status === 'IDLE' && distance(v.pos, v.homeBay) === 0),
    frame,
  );
}
describe('物理交接与业务库存投影', () => {
  it('月台取走、车载、上架和特效随装卸阈值原子切换', () => {
    const sim = create(),
      l = lot('A-2-03');
    put(sim, l);
    const shelf = () => project(sim, l, l.batch);
    expect(getProjectedStaging([], sim)).toEqual([l.batch]);
    expect(shelf()).toMatchObject({
      displayBatch: null,
      inboundPending: true,
      inboundSkuId: l.batch.skuId,
    });
    const v = sim.vehicles[0]!;
    until(sim, () => v.status === 'LOADING' && v.actionProgress > 0.35);
    expect(v.pos).toEqual(DOCK_WORK);
    expect(v.facingLeft).toBe(false);
    expect(v.carry).toBeNull();
    expect(getProjectedStaging([], sim)).toHaveLength(1);
    until(sim, () => v.carry !== null);
    expect(v.actionProgress).toBeGreaterThanOrEqual(0.45);
    expect(v.actionProgress).toBeLessThan(0.5);
    expect(getProjectedStaging([], sim)).toEqual([]);
    until(
      sim,
      () => v.status === 'UNLOADING' && v.actionProgress > 0.45,
      () => {
        expect(shelf().displayBatch).toBeNull();
        expect(v.carry?.quantity).toBe(2);
      },
    );
    expect(v.pos).toEqual(SLOT_WORLD_MAP[l.slotId].aislePoint);
    expect(consumeVisualEvents(sim).slotFx).toEqual([]);
    until(sim, () => v.carry === null);
    expect(v.actionProgress).toBeGreaterThanOrEqual(0.55);
    expect(shelf()).toMatchObject({ displayBatch: l.batch, inboundPending: false });
    const events = consumeVisualEvents(sim);
    expect(events.slotFx).toEqual([{ slotId: l.slotId, kind: 'added' }]);
    expect(events.popups[0]!.text).toContain('+2');
    finish(sim);
  });
  it('按物理巷道次序逐格铲出并累计，月台卸货时显示营收', () => {
    const sim = create(),
      a = lot('A-2-01', 2),
      c = lot('C-1-02', 3);
    const o = ship(sim, [c, a]);
    expect(project(sim, a, null).displayBatch).toEqual(a.batch);
    expect(project(sim, c, null).displayBatch).toEqual(c.batch);
    const v = sim.vehicles[0]!;
    for (const [i, l] of [a, c].entries()) {
      until(sim, () => o.picked === i + 1);
      expect(v.status).toBe('LOADING');
      expect(v.actionProgress).toBeGreaterThanOrEqual(0.45);
      expect(v.pos).toEqual(SLOT_WORLD_MAP[l.slotId].aislePoint);
      expect(v.carry?.quantity).toBe(i ? 5 : 2);
      expect(project(sim, l, null).displayBatch).toBeNull();
      expect(consumeVisualEvents(sim).slotFx).toEqual([{ slotId: l.slotId, kind: 'removed' }]);
    }
    until(sim, () => o.delivered);
    expect(v.pos).toEqual(DOCK_WORK);
    expect(v.carry).toBeNull();
    expect(v.status).toBe('UNLOADING');
    expect(consumeVisualEvents(sim).popups[0]!.text).toContain('营收');
    finish(sim);
  });
  it('同格连续部分出库按序递减，上架卸货退出巷道后才可拣货', () => {
    const sim = create(),
      l = lot('A-2-04', 10);
    const incoming = put(sim, l),
      one = ship(sim, [{ ...l, quantity: 3 }]),
      two = ship(sim, [{ ...l, quantity: 5 }]);
    const display = () => project(sim, l, { ...l.batch, quantity: 2 }).displayBatch?.quantity;
    expect(display()).toBeUndefined();
    expect(one.dependsOnOrderIds).toContain(incoming.id);
    until(sim, () => incoming.delivered);
    expect(display()).toBe(10);
    until(sim, () => one.assigned);
    expect(sim.vehicles.every((v) => v.pos.y >= 294)).toBe(true);
    until(sim, () => one.picked === 1);
    expect(display()).toBe(7);
    until(sim, () => two.picked === 1);
    expect(display()).toBe(2);
    finish(sim);
  });
  it('邻仓送货经底部道路，先暂隐新批次，上架预约也须等待访客卸货', () => {
    const sim = create(),
      l = lot('A-2-06');
    const order = enqueueTransportOrder(sim, { kind: 'neighbor_buy', batches: [l.batch] });
    expect(getProjectedStaging([l.batch], sim)).toEqual([]);
    const next = put(sim, l);
    expect(getProjectedStaging([], sim)).toEqual([]);
    let road = false;
    until(
      sim,
      () => order.delivered,
      () => {
        if (sim.visitor?.pos.y === 650) road = true;
      },
    );
    expect(road).toBe(true);
    expect(sim.visitor?.pos).toEqual(DOCK_WORK);
    expect(getProjectedStaging([], sim)).toEqual([l.batch]);
    expect(next.picked).toBe(0);
    finish(sim);
    expect(sim.vehicles).toHaveLength(2);
  });
});
describe('交通与车队守恒', () => {
  it('两辆自备车领取快捷理货的全部六格，每帧保持安全距离并返位', () => {
    const sim = create();
    const before = {
      ...state,
      warehouses: {
        ...state.warehouses,
        player: { ...wh, staging: [{ ...box(90), skuId: 'snack' as const }] },
      },
    };
    const action: GameAction = { type: 'QUICK_PUTAWAY', payload: {}, actionId: 'quick' };
    const r = dispatchAction(before, action);
    if (!r.ok) throw Error(r.error.message);
    recordFleetAction(sim, before, action, r);
    expect(sim.orders).toHaveLength(6);
    expect(getProjectedStaging([], sim)[0]?.quantity).toBe(90);
    let concurrent = false;
    finish(sim, () => {
      expect(sim.vehicles).toHaveLength(2);
      if (
        sim.vehicles.every(
          (v) =>
            v.currentOrderId && v.status !== 'WAITING_TRAFFIC' && distance(v.pos, v.homeBay) > 0,
        )
      )
        concurrent = true;
    });
    expect(concurrent).toBe(true);
    expect(sim.vehicles.every((v) => v.jobs > 0)).toBe(true);
  });
  it('四车混合上下架争抢同一窄巷，借入车经合法坡道入场后常驻接单', () => {
    const sim = create();
    syncFleetRoster(sim, { ...roster, publicRented: 1, borrowedFromNeighbor: 1 });
    const b = sim.vehicles.find((v) => v.kind === 'borrowed')!;
    expect(b.pos.x).toBe(1218);
    const vertices: number[][] = [];
    finish(sim, () => {
      if (!vertices.some(([x, y]) => x === b.pos.x && y === b.pos.y))
        vertices.push([b.pos.x, b.pos.y]);
    });
    for (const p of [
      [1290, 356],
      [1290, 650],
      [510, 650],
      [510, 456],
      [398, 456],
    ])
      expect(vertices).toContainEqual(p);
    expect(BAY_TEMP_1).toEqual({ x: 820, y: 468 });
    expect(b.homeBay).toEqual(BAY_TEMP_1);
    for (const id of ['A-1-01', 'A-2-01', 'A-1-05', 'A-2-03', 'B-1-04', 'C-1-03'] as const)
      put(sim, lot(id));
    ship(sim, [lot('A-2-04'), lot('C-1-06')], true);
    ship(sim, [lot('A-1-03'), lot('B-1-02')]);
    finish(sim, () => expect(sim.vehicles).toHaveLength(4));
    expect(b.jobs).toBeGreaterThan(0);
  });
  it('借出空车驻 B 仓，冲刷清除订单、载货、锁、投影及未消费特效', () => {
    const sim = create(),
      l = lot('A-1-06');
    syncFleetRoster(sim, { ...roster, lentToNeighbor: 1 });
    finish(sim);
    const lent = sim.vehicles.find((v) => v.lent)!;
    expect(lent.pos.y).toBe(356);
    put(sim, l);
    until(sim, () => sim.vehicles.some((v) => v.carry !== null));
    expect(lent.currentOrderId).toBeNull();
    flushFleetSimulation(sim);
    expect(sim.orders).toHaveLength(0);
    expect(getProjectedStaging([], sim)).toEqual([]);
    expect(project(sim, l, l.batch).displayBatch).toEqual(l.batch);
    expect(consumeVisualEvents(sim)).toEqual({ slotFx: [], popups: [] });
    expect(
      sim.vehicles.every(
        (v) =>
          !v.carry &&
          !v.heldZones.length &&
          v.status === 'IDLE' &&
          distance(v.pos, v.homeBay) === 0,
      ),
    ).toBe(true);
  });
});

describe('连续调度', () => {
  it('车辆已在途时新增外租、借车及邻仓交接，不阻塞既有路线', () => {
    for (const start of [1, 60, 150, 280]) {
      const sim = create();
      for (const id of ['A-1-01', 'A-2-02', 'C-1-05', 'B-1-04', 'A-1-02', 'A-2-05'] as const)
        put(sim, lot(id));
      for (let i = 0; i < start; i++) stepFleetSimulation(sim, 0.02);
      syncFleetRoster(sim, { ...roster, publicRented: 3, borrowedFromNeighbor: 1 });
      ship(sim, [lot('A-2-06'), lot('C-1-02')], true);
      enqueueTransportOrder(sim, { kind: 'neighbor_buy', batches: [box(3)] });
      finish(sim);
      expect(sim.vehicles).toHaveLength(6);
    }
  });
  it('调度员挡在主干道时先礼让，再缓速通过并完成作业', () => {
    const sim = create(),
      l = lot('C-1-06');
    put(sim, l);
    const v = sim.vehicles[0]!;
    until(sim, () => v.carry !== null && v.pos.y === 294);
    const person = { x: 450, y: 294 };
    for (let i = 0; i < 150 && v.status !== 'WAITING_TRAFFIC'; i++)
      stepFleetSimulation(sim, 0.02, person);
    expect(v.status).toBe('WAITING_TRAFFIC');
    const stopped = v.pos;
    for (let i = 0; i < 80; i++) stepFleetSimulation(sim, 0.02, person);
    expect(v.pos).toEqual(stopped);
    let usedSiding = false;
    for (let i = 0; i < 400 && !sameShelf(); i++) {
      stepFleetSimulation(sim, 0.02, person);
      if (v.pos.y === 330) usedSiding = true;
    }
    expect(usedSiding).toBe(true);
    function sameShelf() {
      return distance(v.pos, SLOT_WORLD_MAP[l.slotId].aislePoint) === 0;
    }
    expect(sameShelf()).toBe(true);
    finish(sim);
  });
});

it('相向两车进入主干道时，低优先级车经 330 旁道避让后恢复原路线', () => {
  const sim = create(),
    [east, west] = sim.vehicles;
  const moving = (x: number, y: number) => ({ pos: { x, y }, motion: 'RETURNING' as const });
  Object.assign(east!, {
    pos: { x: 380, y: 294 },
    status: 'RETURNING',
    authority: [moving(536, 294), moving(536, 130)],
    homeBay: { x: 536, y: 130 },
  });
  Object.assign(west!, {
    pos: { x: 468, y: 294 },
    status: 'RETURNING',
    authority: [moving(295, 294), moving(295, 130)],
    homeBay: { x: 295, y: 130 },
  });
  let passed = false;
  finish(sim, () => {
    if (west!.pos.y === 330) passed = true;
  });
  expect(passed).toBe(true);
});

it('邻仓还价不派车，成交和日结只消费已提交的核心结果', () => {
  const sim = create();
  let before = { ...state, park: { ...state.park, phase: 'dispatch' as const } };
  const buy = (price: number): GameAction => ({
    actionId: 'buy-' + price,
    type: 'NEGOTIATE_NEIGHBOR',
    payload: {
      topic: 'buy_stock',
      skuId: 'cherry',
      quantity: 1,
      offerUnitPrice: price,
    },
  });
  const counter = dispatchAction(before, buy(0));
  if (!counter.ok) throw Error(counter.error.message);
  recordFleetAction(sim, before, buy(0), counter);
  expect(sim.orders).toEqual([]);
  const negotiated = { ...before, ...counter.nextState, park: counter.nextState.park! };
  const action = buy(negotiated.park.neighbor.todayTalks.buy_stock.lastCounter!);
  const deal = dispatchAction(negotiated, action);
  if (!deal.ok) throw Error(deal.error.message);
  recordFleetAction(sim, negotiated, action, deal);
  expect(sim.orders.map((o) => o.shipment.kind)).toEqual(['neighbor_buy']);
  const delivered = { ...deal.nextState, park: deal.nextState.park! };
  expect(getProjectedStaging(delivered.warehouses.player!.staging, sim)).toEqual(wh.staging);
  const evening: GameAction = { type: 'SETTLE_EVENING', payload: {}, actionId: 'settle' };
  const settled = dispatchAction(delivered, evening);
  if (!settled.ok) throw Error(settled.error.message);
  recordFleetAction(sim, delivered, evening, settled);
  expect(sim.orders).toEqual([]);
  expect(getProjectedStaging(settled.nextState.warehouses.player!.staging, sim)).toEqual(
    settled.nextState.warehouses.player!.staging,
  );
});
