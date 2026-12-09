import { PARK_ECONOMY } from '../../config/park.js';
import type { SkuId, WarehouseState } from '../types.js';

/** 库存位置；本实验没有欠交结转，开放订单不是欠货。 */
export function courseInventory(w: WarehouseState, skuId: SkuId) {
  const shelf = Object.values(w.slots).reduce(
    (n, { batch }) => n + (batch?.skuId === skuId ? batch.quantity : 0),
    0,
  );
  const dock = w.staging.reduce((n, b) => n + (b.skuId === skuId ? b.quantity : 0), 0);
  const transit = w.inTransit.reduce((n, b) => n + (b.skuId === skuId ? b.quantity : 0), 0);
  return { shelf, dock, transit, position: shelf + dock + transit };
}

export function eveningReorder(
  position: number,
  dailyDemand: number,
  leadDays: number,
  safetyUnits: number,
  lot: number,
) {
  const point = dailyDemand * leadDays + safetyUnits;
  return { point, suggestedUnits: position <= point ? lot : 0 };
}

/** 《储存规划》罐头箱例题，保持箱体参数不变，比较场地。 */
export function cartonStack(clearanceM: number, floorKgPerSqM: number, crushKg: number) {
  const caps = {
    净高: Math.floor(clearanceM / 0.25),
    地面承载: Math.floor((floorKgPerSqM * 0.25) / 25),
    包装抗压: Math.floor(crushKg / 25) + 1,
  };
  const layers = Math.min(...Object.values(caps));
  return {
    caps,
    layers,
    heightM: layers * 0.25,
    limits: Object.entries(caps)
      .filter(([, n]) => n === layers)
      .map(([name]) => name),
  };
}

/** 下标为当日所需台数，值为该需求的样本天数。 */
export function courseFleet(demandDays: readonly number[]) {
  const totalDays = demandDays.reduce((n, days) => n + days, 0);
  if (!totalDays) return null;
  const { forkliftWorkFee: work, forkliftIdleFee: idle, publicRentalFee: rent } = PARK_ECONOMY;
  const shortage = rent - work;
  const fractile = shortage / (shortage + idle);
  let cumulative = 0;
  const recommended = demandDays.findIndex((days) => {
    cumulative += days;
    return cumulative * (shortage + idle) >= totalDays * shortage;
  });
  const costs = demandDays.map(
    (_, owned) =>
      demandDays.reduce(
        (sum, days, demand) =>
          sum +
          days *
            (work * Math.min(owned, demand) +
              idle * Math.max(0, owned - demand) +
              rent * Math.max(0, demand - owned)),
        0,
      ) / totalDays,
  );
  return { fractile, recommended, costs };
}
