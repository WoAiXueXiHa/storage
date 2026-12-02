import { describe, it, expect } from 'vitest';
import {
  calculateTripPath,
  calculateSShapePath,
  createParkState,
  LAYOUT,
  previewPutaway,
  SKUS,
} from '@storage/game-core';
import {
  STATIONS,
  SPAWN,
  SLOT_WORLD_MAP,
  isWalkable,
  findPath,
  findPathToNearest,
  canWalkBetween,
  moveAlongRoute,
  walkingStep,
  moveWithSliding,
  getDynamicVehicleObstacles,
  routeToWorldPoints,
} from '../parkWorld';
import {
  createFleetSimulation,
  getFleetPlayerObstacles,
  buildSlotPreviewRoute,
} from '../fleetTraffic';
import type { ParkGame } from '../../parkUi';

describe('园区人行道、过道打通与物理碰撞', () => {
  it('东门洞全宽连通，不能斜穿托盘、矮围栏与马路', () => {
    for (let y = 312; y <= 336; y++)
      expect(canWalkBetween({ x: 640, y }, { x: 710, y })).toBe(true);
    for (let y = 312; y <= 356; y++)
      expect(canWalkBetween({ x: 642, y }, { x: 684, y })).toBe(true);
    for (const p of [
      { x: 1010, y: 500 },
      { x: 410, y: 600 },
      { x: 500, y: 410 },
      { x: 300, y: 500 },
    ]) {
      expect(isWalkable(p)).toBe(false);
      expect(findPath(SPAWN, p)).toEqual([]);
    }
    expect(canWalkBetween(STATIONS.bulletin, STATIONS.neighbor)).toBe(false);
  });

  it('点击寻路沿拉直的斜线通过东门洞拐角，遇到新障碍时滑动', () => {
    const start = { x: 645, y: 309.5 };
    const goal = { x: 651, y: 315.5 };
    expect(findPath(start, goal)).toEqual([goal]);

    const corner = moveAlongRoute(start, 2, 2, []);
    expect(corner).toEqual({ x: 647, y: 311.5 });
    expect(isWalkable({ x: corner.x + 2, y: corner.y })).toBe(false);
    const through = moveAlongRoute(corner, 2, 2, []);
    expect(through).toEqual({ x: 649, y: 313.5 });
    expect(moveAlongRoute(through, 2, 2, [])).toEqual(goal);

    const vehicle = [662, 312, 680, 326] as const;
    expect(moveAlongRoute(corner, 2, 2, [vehicle])).toEqual({ x: 647, y: 313.5 });
  });

  it('从出生点与每座站点可走到其余站点，拉直后的每段留在人行道上', () => {
    for (const start of [SPAWN, ...Object.values(STATIONS)]) {
      for (const goal of Object.values(STATIONS)) {
        const route = findPath(start, goal);
        expect(route.at(-1)).toEqual(goal);
        let p = start;
        for (const q of route) {
          expect(canWalkBetween(p, q)).toBe(true);
          p = q;
        }
      }
    }
  });

  it('打通 A 仓全部货架过道，可从出生点走到所有 24 个货位的站立点', () => {
    // 核对三条货架过道内均可行走
    expect(isWalkable({ x: 122, y: 120 })).toBe(true); // A-1/A-2 过道
    expect(isWalkable({ x: 295, y: 120 })).toBe(true); // A-2/冷库 过道
    expect(isWalkable({ x: 420, y: 256 })).toBe(true); // 冷库前横廊
    expect(isWalkable({ x: 536, y: 120 })).toBe(true); // 冷库/C-1 过道

    for (const slot of LAYOUT) {
      const meta = SLOT_WORLD_MAP[slot.id];
      expect(isWalkable(meta.standPoint)).toBe(true);
      const route = findPath(SPAWN, meta.standPoint);
      expect(route.length).toBeGreaterThan(0);
      expect(route.at(-1)).toEqual(meta.standPoint);
    }
  });

  it('动态车辆碰撞盒阻挡通行，且支持分轴滑动与门口拐角推正', () => {
    const state = createParkState(12345) as ParkGame;
    const sim = createFleetSimulation(state.park.fleets.player);
    expect(isWalkable({ x: 390, y: 292 }, getDynamicVehicleObstacles(state))).toBe(true);
    expect(isWalkable({ x: 390, y: 292 }, getFleetPlayerObstacles(sim))).toBe(true);
    sim.vehicles[0]!.pos = { x: 390, y: 292 };
    const obstacles = getDynamicVehicleObstacles(state, getFleetPlayerObstacles(sim));
    expect(obstacles.length).toBeGreaterThan(0);

    // 停放作业自备叉车中心位置应阻挡通行
    expect(isWalkable({ x: 390, y: 292 }, obstacles)).toBe(false);

    // 偏离东门洞中心 10px 贴壁向右走时，Corner Nudging 自动向下推正进门
    const nudged = moveWithSliding({ x: 644, y: 304 }, 6, 0, obstacles);
    expect(nudged.y).toBeGreaterThan(304);
    expect(isWalkable(nudged, obstacles)).toBe(true);

    // 沿着暂存托盘斜撞移动时应保持贴边 X 向滑动
    const slid = moveWithSliding({ x: 480, y: 380 }, 4, 4, []);
    expect(slid.x).toBeGreaterThan(480);
    expect(slid.y).toBe(380);
  });

  it('角色被动态叉车包进碰撞盒内时，向外迈步可直接脱困回到可行走区', () => {
    const state = createParkState(12345) as ParkGame;
    const sim = createFleetSimulation(state.park.fleets.player);
    sim.vehicles[0]!.pos = { x: 390, y: 292 };
    const obstacles = getDynamicVehicleObstacles(state, getFleetPlayerObstacles(sim));
    const trapped = { x: 390, y: 298 };
    expect(isWalkable(trapped, obstacles)).toBe(false);
    let escaped = trapped;
    for (let step = 0; step < 12; step++) {
      escaped = moveWithSliding(escaped, 0, 4, obstacles);
    }
    expect(isWalkable(escaped, obstacles)).toBe(true);
    expect(escaped.y).toBeGreaterThan(trapped.y);
  });

  it('点到货架或建筑障碍时自动就近吸附可交互点并寻路', () => {
    const res = findPathToNearest(SPAWN, { x: 180, y: 120 });
    expect(res.snapped).toBe(true);
    expect(isWalkable(res.target)).toBe(true);
    expect(res.path.length).toBeGreaterThan(0);
    expect(res.path.at(-1)).toEqual(res.target);
  });

  it('S 型地面虚线沿 48 像素北横廊横移，整条路线正交', () => {
    const slots = createParkState(3).warehouses.player!.slots;
    const points = routeToWorldPoints(calculateSShapePath([slots['A-1-05'], slots['B-1-05']]));
    expect(points.filter((p) => p.y === 48)).toEqual([
      { x: 122, y: 48 },
      { x: 420, y: 48 },
    ]);
    expect(points.every((p, i) => !i || p.x === points[i - 1]!.x || p.y === points[i - 1]!.y)).toBe(
      true,
    );
  });
  it('24 格物理货位互不重叠，Return Routing 逻辑路径可精确转为世界坐标', () => {
    expect(Object.keys(SLOT_WORLD_MAP)).toHaveLength(24);
    for (const slot of LAYOUT) {
      const x = slot.id.startsWith('A-1')
        ? 122
        : slot.id.startsWith('A-2')
          ? slot.x < slot.accessX
            ? 122
            : 295
          : slot.id.startsWith('B-1')
            ? 420
            : 536;
      const p = { x, y: x === 420 ? 266 : [196, 130, 68][slot.y - 2] };
      expect(SLOT_WORLD_MAP[slot.id].aislePoint).toEqual(p);
      const preview = buildSlotPreviewRoute([slot.id]);
      expect(preview).toContainEqual(p);
      expect(
        preview.every((q, i) => !i || q.x === preview[i - 1]!.x || q.y === preview[i - 1]!.y),
      ).toBe(true);
    }
    for (let i = 0; i < LAYOUT.length; i++) {
      for (let j = i + 1; j < LAYOUT.length; j++) {
        const a = SLOT_WORLD_MAP[LAYOUT[i]!.id];
        const b = SLOT_WORLD_MAP[LAYOUT[j]!.id];
        const overlapX = a.x < b.x + b.w && a.x + a.w > b.x;
        const overlapY = a.y < b.y + b.h && a.y + a.h > b.y;
        expect(overlapX && overlapY).toBe(false);
      }
    }

    const state = createParkState(777) as ParkGame;
    const batch = state.warehouses.player!.staging[0]!;
    const targetSlot = LAYOUT.find((s) => s.rackType === SKUS[batch.skuId].storageClass)!;
    const preview = previewPutaway(state, {
      batchId: batch.batchId,
      slotId: targetSlot.id,
      quantity: 1,
    });
    expect(preview.ok).toBe(true);
    if (preview.ok) {
      const worldPts = routeToWorldPoints(preview.path);
      expect(worldPts.length).toBeGreaterThanOrEqual(2);
      for (let i = 0; i < worldPts.length - 1; i++) {
        const p = worldPts[i]!;
        const q = worldPts[i + 1]!;
        expect(p.x === q.x || p.y === q.y).toBe(true);
      }
    }

    // 任意单个或跨区组合货位（A-2、A-2+C-1、B-1+C-1、A-1+B-1）的 Return Routing 均严格正交
    const combos = [
      ['A-2-02'],
      ['A-2-02', 'C-1-01'],
      ['B-1-02', 'C-1-01'],
      ['A-1-01', 'B-1-03', 'C-1-06'],
    ] as const;
    for (const ids of combos) {
      const slots = ids.map((id) => LAYOUT.find((s) => s.id === id)!);
      const pts = routeToWorldPoints(calculateTripPath(slots));
      expect(pts.length).toBeGreaterThanOrEqual(4);
      for (let i = 0; i < pts.length - 1; i++) {
        const p = pts[i]!;
        const q = pts[i + 1]!;
        expect(p.x === q.x || p.y === q.y).toBe(true);
      }
    }
  });
});

describe('方向键与点击行走', () => {
  it.each([15, 30, 60, 144])('%i FPS 时直走和斜走均为 195 世界像素/秒', (fps) => {
    for (const direction of [
      { x: 1, y: 0 },
      { x: 1, y: 1 },
    ]) {
      const length = Math.hypot(direction.x, direction.y);
      const target = { x: (direction.x * 195) / length, y: (direction.y * 195) / length };
      let keyboard = { x: 0, y: 0 };
      let click = { x: 0, y: 0 };
      for (let frame = 0; frame < fps; frame++) {
        const keyStep = walkingStep(direction.x, direction.y, 1 / fps, false);
        const clickStep = walkingStep(target.x - click.x, target.y - click.y, 1 / fps, true);
        keyboard = { x: keyboard.x + keyStep.x, y: keyboard.y + keyStep.y };
        click = { x: click.x + clickStep.x, y: click.y + clickStep.y };
      }
      expect(Math.hypot(keyboard.x, keyboard.y)).toBeCloseTo(195);
      expect(Math.hypot(click.x - target.x, click.y - target.y)).toBeCloseTo(0);
    }
  });

  it('点击近处时按剩余距离停下', () => {
    expect(walkingStep(2, 3, 0.04, true)).toEqual({ x: 2, y: 3 });
  });
});
