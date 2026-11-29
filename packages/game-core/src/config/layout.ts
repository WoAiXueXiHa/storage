import type { AisleId, RackType, SlotLayout } from '../core/types.js';

export const DOCK = { x: 4, y: 0 } as const;
export const FRONT_CROSS_AISLE_Y = 1;
export const REAR_CROSS_AISLE_Y = 5;

const aisles: ReadonlyArray<{ id: AisleId; rackType: RackType; accessX: number }> = [
  { id: 'A-1', rackType: 'ambient', accessX: 1 },
  { id: 'A-2', rackType: 'ambient', accessX: 4 },
  { id: 'B-1', rackType: 'chilled', accessX: 7 },
  { id: 'C-1', rackType: 'heavy', accessX: 10 },
];

export const LAYOUT: readonly Readonly<SlotLayout>[] = aisles.flatMap(({ id, rackType, accessX }) =>
  ([1, 2, 3, 4, 5, 6] as const).map((position): SlotLayout => {
    const y = 2 + Math.floor((position - 1) / 2);
    return {
      id: `${id}-0${position}`,
      rackType,
      x: accessX + (position % 2 === 1 ? -1 : 1),
      y,
      accessX,
      accessY: y,
    };
  }),
);
