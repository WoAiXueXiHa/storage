import { PARK_ECONOMY as E } from '../../config/park.js';
import { SKUS } from '../../config/skus.js';
import type { FleetDayState, SkuId } from '../types.js';

export function calculateOrderWorkload(
  items: readonly { skuId: SkuId; quantity: number }[],
  isRush: boolean,
): 1 | 2 {
  return isRush ||
    items.length >= 3 ||
    items.some((i) => SKUS[i.skuId].storageClass === 'heavy') ||
    items.reduce((sum, i) => sum + i.quantity, 0) >= 10
    ? 2
    : 1;
}
export function availableCapacitySlots(fleet: FleetDayState) {
  return (
    (fleet.ownedCount - fleet.lentToNeighbor + fleet.publicRented + fleet.borrowedFromNeighbor) *
    E.slotsPerForklift
  );
}
export function calculateFleetFees(fleet: FleetDayState) {
  const availableOwn = fleet.ownedCount - fleet.lentToNeighbor;
  const ownNeeded = Math.max(
    0,
    Math.ceil(fleet.usedWorkloadSlots / E.slotsPerForklift) -
      fleet.publicRented -
      fleet.borrowedFromNeighbor,
  );
  const workingOwned = Math.min(availableOwn, ownNeeded) + fleet.lentToNeighbor;
  const idleOwned = fleet.ownedCount - workingOwned;
  return {
    workingOwned,
    idleOwned,
    workFees: workingOwned * E.forkliftWorkFee,
    idleFees: idleOwned * E.forkliftIdleFee,
    publicRentalFees: fleet.publicRented * E.publicRentalFee,
  };
}
export function freshFleet(): FleetDayState {
  return {
    ownedCount: E.ownedForklifts,
    usedWorkloadSlots: 0,
    lentToNeighbor: 0,
    publicRented: 0,
    borrowedFromNeighbor: 0,
  };
}
