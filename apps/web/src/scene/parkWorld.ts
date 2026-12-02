import {
  DOCK,
  FRONT_CROSS_AISLE_Y,
  REAR_CROSS_AISLE_Y,
  LAYOUT,
  type Point,
  type SlotId,
  type RackType,
} from '@storage/game-core';
import type { ParkGame } from '../parkUi';

export const WORLD_WIDTH = 1420;
export const WORLD_HEIGHT = 768;
export const ACTOR_RADIUS = 14;
export const SPAWN: Point = { x: 340, y: 336 };

export const STATIONS = {
  desk: { x: 312, y: 340, name: 'A 仓办公桌' },
  shelf: { x: 488, y: 334, name: '货架与月台' },
  bulletin: { x: 834, y: 230, name: '急单公告板' },
  rental: { x: 822, y: 536, name: '外租亭与市集' },
  neighbor: { x: 1098, y: 544, name: 'B 仓协商窗' },
} as const;

export type Station = keyof typeof STATIONS;
export const stationIds = Object.keys(STATIONS) as Station[];

export type Rect = readonly [number, number, number, number];
export const BAY_TEMP_0: Point = { x: 342, y: 438 };
export function forkliftFootprint({ x, y }: Point): Rect {
  return [x - 27, y - 12, x + 27, y + 6];
}

// 人物脚底中心可站立走廊（已连通 A-1/A-2、A-2/冷库、冷库/C-1 与冷库门前横廊）
const paths: readonly Rect[] = [
  [292, 268, 648, 454], // A 仓主干道
  [394, 450, 428, 590], // 月台通道
  [642, 312, 684, 356], // 东门洞
  [684, 208, 968, 336], // 公告板院落
  [684, 330, 734, 570], // 院落纵向人行道
  [684, 540, 1180, 576], // 下沿往 B 仓人行带
  [792, 526, 850, 552], // 外租亭门前接入下沿人行带
  [96, 46, 148, 266], // A-1 / A-2 货架过道
  [268, 46, 322, 276], // A-2 / 冷库过道
  [96, 244, 558, 266], // 货架前横联络廊（避开办公桌北墙 y>=268）
  [516, 46, 558, 276], // 冷库 / C-1 重型架过道
];

// 月台暂存托盘的脚底碰撞核心与外包框（内核按圆半径膨胀恰好对应 [432, 382, 592, 444]）
const PALLET_CORE: Rect = [446, 396, 578, 430];
const PALLET_BOX: Rect = [432, 382, 592, 444];

export interface SlotWorldMeta {
  id: SlotId;
  rackType: RackType;
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
  standPoint: Point;
  aislePoint: Point;
}

const ROW_TOP_Y = [150, 88, 26] as const;
const CHILLED_TOP_Y = [172, 106, 40] as const;
const AISLE_STAND_Y = [196, 130, 68] as const;

export const SLOT_WORLD_MAP: Record<SlotId, SlotWorldMeta> = Object.fromEntries(
  LAYOUT.map((slot) => {
    const tier = slot.y - 2; // 0=前排(01/02), 1=中排(03/04), 2=里排(05/06)
    const isLeft = slot.x < slot.accessX;
    let x = 0;
    let w = 42;
    let y: number = ROW_TOP_Y[tier]!;
    let h = 50;
    let standX = 122;
    let standY: number = AISLE_STAND_Y[tier]!;
    let aisleX = 122;
    let aisleY: number = AISLE_STAND_Y[tier]!;

    if (slot.id.startsWith('A-1')) {
      x = isLeft ? 24 : 56;
      w = 30;
      standX = 114;
      aisleX = 122;
    } else if (slot.id.startsWith('A-2')) {
      x = isLeft ? 158 : 212;
      w = 46;
      standX = isLeft ? 134 : 284;
      aisleX = isLeft ? 122 : 295;
    } else if (slot.id.startsWith('B-1')) {
      x = isLeft ? 348 : 424;
      w = 66;
      y = CHILLED_TOP_Y[tier]!;
      h = 56;
      standX = isLeft ? 306 : 532;
      standY = [228, 166, 108][tier]!;
      aisleX = 420;
      aisleY = 266;
    } else {
      x = isLeft ? 566 : 612;
      w = 42;
      standX = 536;
      aisleX = 536;
    }

    const meta: SlotWorldMeta = {
      id: slot.id,
      rackType: slot.rackType,
      x,
      y,
      w,
      h,
      cx: x + w / 2,
      cy: y + h / 2,
      standPoint: { x: standX, y: standY },
      aislePoint: { x: aisleX, y: aisleY },
    };
    return [slot.id, meta];
  }),
) as Record<SlotId, SlotWorldMeta>;

export function insideRect(p: Point, [left, top, right, bottom]: Rect): boolean {
  return p.x >= left && p.x <= right && p.y >= top && p.y <= bottom;
}

export function circleIntersectsRect(
  p: Point,
  radius: number,
  [left, top, right, bottom]: Rect,
): boolean {
  const nearestX = Math.max(left, Math.min(p.x, right));
  const nearestY = Math.max(top, Math.min(p.y, bottom));
  const dx = p.x - nearestX;
  const dy = p.y - nearestY;
  return dx * dx + dy * dy < radius * radius;
}

function hitsStaticPallet(p: Point): boolean {
  return insideRect(p, PALLET_BOX) && circleIntersectsRect(p, ACTOR_RADIUS, PALLET_CORE);
}

export function getDynamicVehicleObstacles(
  state: ParkGame,
  fleetObstacles?: readonly Rect[],
): readonly Rect[] {
  if (fleetObstacles) return fleetObstacles;
  const { publicRented, borrowedFromNeighbor } = state.park.fleets.player;
  return publicRented + borrowedFromNeighbor > 0 ? [forkliftFootprint(BAY_TEMP_0)] : [];
}

export function isWalkable(p: Point, obstacles: readonly Rect[] = []): boolean {
  if (hitsStaticPallet(p)) return false;
  if (obstacles.some((r) => circleIntersectsRect(p, ACTOR_RADIUS, r))) return false;
  return paths.some((r) => insideRect(p, r));
}

export const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

export function nearbyStation(p: Point): Station | undefined {
  return stationIds.find((id) => distance(p, STATIONS[id]) <= 44);
}

export function nearbySlot(p: Point, maxDist = 76): SlotId | null {
  let bestId: SlotId | null = null;
  let bestDist = maxDist;
  for (const layout of LAYOUT) {
    const meta = SLOT_WORLD_MAP[layout.id];
    const d = distance(p, meta.standPoint);
    if (d <= bestDist) {
      bestDist = d;
      bestId = layout.id;
    }
  }
  return bestId;
}

// 裁剪线段与每个矩形的交集。只有从起点到终点连续落在通道内且不穿越障碍才可直达。
function interval(a: Point, b: Point, [l, t, r, d]: Rect): [number, number] | null {
  let start = 0;
  let end = 1;
  for (const [origin, delta, lo, hi] of [
    [a.x, b.x - a.x, l, r],
    [a.y, b.y - a.y, t, d],
  ] as const) {
    if (!delta) {
      if (origin < lo || origin > hi) return null;
    } else {
      const u = (lo - origin) / delta;
      const v = (hi - origin) / delta;
      start = Math.max(start, Math.min(u, v));
      end = Math.min(end, Math.max(u, v));
      if (start > end) return null;
    }
  }
  return [start, end];
}

function expandRect([l, t, r, b]: Rect, pad: number): Rect {
  return [l - pad, t - pad, r + pad, b + pad];
}

export function canWalkBetween(a: Point, b: Point, obstacles: readonly Rect[] = []): boolean {
  if (interval(a, b, PALLET_BOX)) return false;
  for (const ob of obstacles) {
    if (interval(a, b, expandRect(ob, ACTOR_RADIUS - 2))) return false;
  }
  const sections = paths
    .map((r) => interval(a, b, r))
    .filter((s) => s !== null)
    .sort((u, v) => u[0] - v[0]);
  let end = 0;
  for (const section of sections) {
    if (section[0] > end) return false;
    end = Math.max(end, section[1]);
    if (end === 1) return true;
  }
  return false;
}

function canStep(p: Point, q: Point, obstacles: readonly Rect[]): boolean {
  if (!isWalkable(q, obstacles)) {
    // 若人物因新租/归位车辆瞬间重叠，允许向远离动态障碍且仍在通道内的方向平滑脱困
    if (
      obstacles.length > 0 &&
      !hitsStaticPallet(q) &&
      paths.some((r) => insideRect(q, r)) &&
      !isWalkable(p, obstacles) &&
      !hitsStaticPallet(p)
    ) {
      const nearestDist = (pt: Point) =>
        Math.min(
          ...obstacles.map(([l, t, r, b]) => distance(pt, { x: (l + r) / 2, y: (t + b) / 2 })),
        );
      return nearestDist(q) > nearestDist(p);
    }
    return false;
  }
  if (obstacles.length > 0 && !isWalkable(p, obstacles) && !hitsStaticPallet(p)) {
    return canWalkBetween(p, q, []);
  }
  return canWalkBetween(p, q, obstacles);
}

// 分轴滑动 + 门口拐角自动推正（Corner Nudging）
export function moveWithSliding(
  pos: Point,
  dx: number,
  dy: number,
  obstacles: readonly Rect[] = [],
): Point {
  let current = pos;

  // X 轴步进，若受阻则在 ±2..24px 内探测能够真正通过 dx 全步长的一侧进行门口对准推正
  if (dx !== 0) {
    const candidateX = { x: current.x + dx, y: current.y };
    if (canStep(current, candidateX, obstacles)) {
      current = candidateX;
    } else if (dy === 0) {
      for (let nudge = 2; nudge <= 24; nudge += 2) {
        const upStart = { x: current.x, y: current.y - nudge };
        const upPass = { x: current.x + dx, y: current.y - nudge };
        if (
          canStep(current, upStart, obstacles) &&
          isWalkable(upPass, obstacles) &&
          canStep(upStart, upPass, obstacles)
        ) {
          current = { x: current.x, y: current.y - Math.min(Math.abs(dx), nudge) };
          break;
        }
        const downStart = { x: current.x, y: current.y + nudge };
        const downPass = { x: current.x + dx, y: current.y + nudge };
        if (
          canStep(current, downStart, obstacles) &&
          isWalkable(downPass, obstacles) &&
          canStep(downStart, downPass, obstacles)
        ) {
          current = { x: current.x, y: current.y + Math.min(Math.abs(dx), nudge) };
          break;
        }
      }
    }
  }

  // Y 轴步进，若受阻则在 ±2..24px 内探测能够真正进入通道的一侧进行过道口推正
  if (dy !== 0) {
    const candidateY = { x: current.x, y: current.y + dy };
    if (canStep(current, candidateY, obstacles)) {
      current = candidateY;
    } else if (dx === 0) {
      for (let nudge = 2; nudge <= 24; nudge += 2) {
        const leftStart = { x: current.x - nudge, y: current.y };
        const leftPass = { x: current.x - nudge, y: current.y + dy };
        if (
          canStep(current, leftStart, obstacles) &&
          isWalkable(leftPass, obstacles) &&
          canStep(leftStart, leftPass, obstacles)
        ) {
          current = { x: current.x - Math.min(Math.abs(dy), nudge), y: current.y };
          break;
        }
        const rightStart = { x: current.x + nudge, y: current.y };
        const rightPass = { x: current.x + nudge, y: current.y + dy };
        if (
          canStep(current, rightStart, obstacles) &&
          isWalkable(rightPass, obstacles) &&
          canStep(rightStart, rightPass, obstacles)
        ) {
          current = { x: current.x + Math.min(Math.abs(dy), nudge), y: current.y };
          break;
        }
      }
    }
  }

  return current;
}

export const WALK_SPEED = 195;

export function walkingStep(
  dx: number,
  dy: number,
  elapsedSeconds: number,
  toTarget: boolean,
): Point {
  const distance = Math.hypot(dx, dy);
  if (distance === 0) return { x: 0, y: 0 };
  const travel = WALK_SPEED * elapsedSeconds;
  if (toTarget && travel >= distance) return { x: dx, y: dy };
  return { x: (dx / distance) * travel, y: (dy / distance) * travel };
}

export function moveAlongRoute(
  pos: Point,
  dx: number,
  dy: number,
  obstacles: readonly Rect[],
): Point {
  const direct = { x: pos.x + dx, y: pos.y + dy };
  if (isWalkable(direct, obstacles) && canWalkBetween(pos, direct, obstacles)) return direct;
  return moveWithSliding(pos, dx, dy, obstacles);
}

const STEP = 8;
const STRIDE = Math.ceil(WORLD_WIDTH / STEP);
const baseGrid = new Map<number, Point>();
for (let y = 0; y < WORLD_HEIGHT; y += STEP) {
  for (let x = 0; x < WORLD_WIDTH; x += STEP) {
    if (isWalkable({ x, y })) {
      baseGrid.set((y / STEP) * STRIDE + x / STEP, { x, y });
    }
  }
}

function anchor(p: Point, obstacles: readonly Rect[]): number | undefined {
  let nearest: number | undefined;
  let best = Infinity;
  for (const [id, q] of baseGrid) {
    if (!isWalkable(q, obstacles)) continue;
    const d = distance(p, q);
    if (d < best && canWalkBetween(p, q, obstacles)) {
      nearest = id;
      best = d;
    }
  }
  return nearest;
}

// A* 寻路 + 线段拉直平滑
export function findPath(start: Point, goal: Point, obstacles: readonly Rect[] = []): Point[] {
  if (!isWalkable(start, obstacles) || !isWalkable(goal, obstacles)) return [];
  if (canWalkBetween(start, goal, obstacles)) return [goal];
  const from = anchor(start, obstacles);
  const to = anchor(goal, obstacles);
  if (from === undefined || to === undefined) return [];

  const goalPt = baseGrid.get(to)!;
  const gScore = new Map<number, number>([[from, 0]]);
  const fScore = new Map<number, number>([[from, distance(baseGrid.get(from)!, goalPt)]]);
  const parents = new Map<number, number>([[from, from]]);
  const open = [from];
  const inOpen = new Set<number>([from]);
  const closed = new Set<number>();

  const neighbors = [-1, 1, -STRIDE, STRIDE, -STRIDE - 1, -STRIDE + 1, STRIDE - 1, STRIDE + 1];

  while (open.length > 0) {
    let bestIdx = 0;
    let bestF = fScore.get(open[0]!) ?? Infinity;
    for (let i = 1; i < open.length; i++) {
      const f = fScore.get(open[i]!) ?? Infinity;
      if (f < bestF) {
        bestF = f;
        bestIdx = i;
      }
    }
    const id = open.splice(bestIdx, 1)[0]!;
    inOpen.delete(id);
    if (id === to) break;
    closed.add(id);

    const curPt = baseGrid.get(id)!;
    const curG = gScore.get(id)!;
    for (const delta of neighbors) {
      const next = id + delta;
      if (closed.has(next)) continue;
      const q = baseGrid.get(next);
      if (!q || !isWalkable(q, obstacles)) continue;
      if (!canWalkBetween(curPt, q, obstacles)) continue;
      const tentativeG = curG + distance(curPt, q);
      if (tentativeG < (gScore.get(next) ?? Infinity)) {
        parents.set(next, id);
        gScore.set(next, tentativeG);
        fScore.set(next, tentativeG + distance(q, goalPt));
        if (!inOpen.has(next)) {
          open.push(next);
          inOpen.add(next);
        }
      }
    }
  }

  if (!parents.has(to)) return [];
  const points = [goal];
  for (let id = to; ; id = parents.get(id)!) {
    points.push(baseGrid.get(id)!);
    if (id === from) break;
  }
  points.push(start);
  points.reverse();

  const route: Point[] = [];
  for (let i = 0; i < points.length - 1;) {
    let j = points.length - 1;
    while (j > i + 1 && !canWalkBetween(points[i]!, points[j]!, obstacles)) j--;
    route.push(points[j]!);
    i = j;
  }
  return route;
}

export function findNearestWalkable(target: Point, obstacles: readonly Rect[] = []): Point | null {
  if (isWalkable(target, obstacles)) return target;
  let best: Point | null = null;
  let bestDist = Infinity;
  for (const q of baseGrid.values()) {
    if (!isWalkable(q, obstacles)) continue;
    const d = distance(target, q);
    if (d < bestDist) {
      bestDist = d;
      best = q;
    }
  }
  return best;
}

export function findPathToNearest(
  start: Point,
  target: Point,
  obstacles: readonly Rect[] = [],
): { path: Point[]; target: Point; snapped: boolean } {
  const safeStart = findNearestWalkable(start, obstacles) ?? start;
  const snappedTarget = findNearestWalkable(target, obstacles);
  if (!snappedTarget) return { path: [], target, snapped: false };
  const path = findPath(safeStart, snappedTarget, obstacles);
  return {
    path,
    target: snappedTarget,
    snapped: snappedTarget.x !== target.x || snappedTarget.y !== target.y,
  };
}

// 将 game-core 逻辑网格坐标转换为像素坐标，用于地面 Return Routing 虚线与叉车动画
export function gridPointToWorld(pt: Point, isColdAisle = false): Point {
  if (pt.x === DOCK.x && pt.y === DOCK.y) {
    return { x: 406, y: 406 };
  }
  const aisleX = pt.x <= 2 ? 122 : pt.x <= 5 ? 295 : pt.x <= 8 ? 420 : 536;
  if (pt.y === REAR_CROSS_AISLE_Y) return { x: aisleX, y: 48 };
  if (pt.y === FRONT_CROSS_AISLE_Y) {
    return { x: aisleX, y: 294 };
  }
  const tier = Math.max(0, Math.min(2, pt.y - 2));
  const y = isColdAisle || pt.x === 7 ? 266 : AISLE_STAND_Y[tier]!;
  return { x: aisleX, y };
}

export function routeToWorldPoints(path: readonly Point[]): Point[] {
  if (path.length === 0) return [];
  const pts: Point[] = [];
  const push = (pt: Point) => {
    const prev = pts[pts.length - 1];
    if (!prev || prev.x !== pt.x || prev.y !== pt.y) {
      // 正交兜底：相邻两点如 x/y 同时变化，先水平后垂直（或按当前位置先对接到前横干道）
      if (prev && prev.x !== pt.x && prev.y !== pt.y) {
        pts.push({ x: pt.x, y: prev.y });
      }
      pts.push(pt);
    }
  };

  for (let i = 0; i < path.length; i++) {
    const pt = path[i]!;
    const prev = path[i - 1];
    const next = path[i + 1];

    if (pt.x === DOCK.x && pt.y === DOCK.y) {
      if (prev) push({ x: 398, y: 406 });
      push({ x: 406, y: 406 });
      if (next) push({ x: 398, y: 406 });
      continue;
    }

    if (pt.x === DOCK.x && pt.y === FRONT_CROSS_AISLE_Y) {
      const fromDock = prev && prev.x === DOCK.x && prev.y === DOCK.y;
      const toDock = next && next.x === DOCK.x && next.y === DOCK.y;
      if (fromDock) {
        push({ x: 398, y: 294 });
        if (next && next.x === 4 && next.y >= 2) {
          push({ x: 295, y: 294 });
        }
        continue;
      }
      if (toDock) {
        if (prev && prev.x === 4 && prev.y >= 2) {
          push({ x: 295, y: 294 });
        }
        push({ x: 398, y: 294 });
        continue;
      }
    }

    push(gridPointToWorld(pt, pt.x === 7 && pt.y >= 2));
  }
  return pts;
}
