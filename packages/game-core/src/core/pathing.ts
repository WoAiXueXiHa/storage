import { DOCK, FRONT_CROSS_AISLE_Y, REAR_CROSS_AISLE_Y } from '../config/layout.js';
import type { Point, SlotLayout, RoutingPolicy } from './types.js';

type AccessPoint = Pick<SlotLayout, 'accessX' | 'accessY'>;

export function calculateSingleWaySteps(slot: AccessPoint): number {
  return Math.abs(slot.accessX - DOCK.x) + slot.accessY;
}

// 先到最左目标通道，再向右逐通道折返，最后回月台。
export function calculateTripPath(slots: readonly AccessPoint[]): Point[] {
  return calculateRoutePath(slots, 'return');
}

export function calculateSShapePath(slots: readonly AccessPoint[]): Point[] {
  return calculateRoutePath(slots, 's-shape');
}

export function calculateRoutePath(
  slots: readonly AccessPoint[],
  routing: RoutingPolicy = 'return',
): Point[] {
  if (routing !== 'return' && routing !== 's-shape') throw new RangeError('未知拣货路线');
  if (slots.length === 0) throw new RangeError('一趟拣选至少需要一个目标货位');
  const depths = new Map<number, number>();
  for (const { accessX, accessY } of slots) {
    depths.set(accessX, Math.max(depths.get(accessX) ?? FRONT_CROSS_AISLE_Y, accessY));
  }
  const path: Point[] = [{ ...DOCK }];
  function visit(x: number, y: number) {
    const previous = path[path.length - 1]!;
    if (previous.x !== x || previous.y !== y) path.push({ x, y });
  }
  visit(DOCK.x, FRONT_CROSS_AISLE_Y);
  const aisles = [...depths].sort(([a], [b]) => a - b);
  let crossY: number = FRONT_CROSS_AISLE_Y;
  for (const [index, [x, deepest]] of aisles.entries()) {
    visit(x, crossY);
    if (routing === 's-shape' && (index < aisles.length - 1 || crossY === REAR_CROSS_AISLE_Y)) {
      crossY = crossY === FRONT_CROSS_AISLE_Y ? REAR_CROSS_AISLE_Y : FRONT_CROSS_AISLE_Y;
      visit(x, crossY);
    } else {
      visit(x, deepest);
      visit(x, FRONT_CROSS_AISLE_Y);
    }
  }
  visit(DOCK.x, FRONT_CROSS_AISLE_Y);
  visit(DOCK.x, DOCK.y);
  return path;
}

export function calculateTripSteps(slots: readonly AccessPoint[]): number {
  return calculatePathSteps(calculateTripPath(slots));
}

export function calculateRouteSteps(
  slots: readonly AccessPoint[],
  routing: RoutingPolicy = 'return',
): number {
  return calculatePathSteps(calculateRoutePath(slots, routing));
}

export function compareRouting(slots: readonly AccessPoint[]) {
  const returnSteps = calculateRouteSteps(slots);
  const sShapeSteps = calculateRouteSteps(slots, 's-shape');
  const recommended: RoutingPolicy = sShapeSteps < returnSteps ? 's-shape' : 'return';
  return { returnSteps, sShapeSteps, recommended, savedSteps: returnSteps - sShapeSteps };
}

export function calculatePathSteps(path: readonly Point[]): number {
  let steps = 0;
  for (let i = 1; i < path.length; i++) {
    const from = path[i - 1]!;
    const to = path[i]!;
    steps += Math.abs(from.x - to.x) + Math.abs(from.y - to.y);
  }
  return steps;
}
