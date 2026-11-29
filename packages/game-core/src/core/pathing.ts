import { DOCK, FRONT_CROSS_AISLE_Y } from '../config/layout.js';
import type { Point, SlotLayout } from './types.js';

type AccessPoint = Pick<SlotLayout, 'accessX' | 'accessY'>;

export function calculateSingleWaySteps(slot: AccessPoint): number {
  return Math.abs(slot.accessX - DOCK.x) + slot.accessY;
}

// 先到最左目标通道，再向右逐通道折返，最后回月台。
export function calculateTripPath(slots: readonly AccessPoint[]): Point[] {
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
  for (const [x, deepest] of [...depths].sort(([a], [b]) => a - b)) {
    visit(x, FRONT_CROSS_AISLE_Y);
    visit(x, deepest);
    visit(x, FRONT_CROSS_AISLE_Y);
  }
  visit(DOCK.x, FRONT_CROSS_AISLE_Y);
  visit(DOCK.x, DOCK.y);
  return path;
}

export function calculateTripSteps(slots: readonly AccessPoint[]): number {
  return calculatePathSteps(calculateTripPath(slots));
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
