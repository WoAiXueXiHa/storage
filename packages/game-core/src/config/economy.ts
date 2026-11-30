export const ECONOMY = {
  crossDockFeePerBatch: 3,
  initialCash: 1500,
  batchMaxOrders: 3,
  batchSortingFeePerExtraOrder: 6,
  baseDailyFee: 30,
  rackDailyFee: { ambient: 0, chilled: 8, heavy: 4 },
  stagingFeePerBatch: 10,
  penaltyRate: 0.2,
  spotMultiplier: 1.35,
  normalDailyDecay: 1,
  unrefrigeratedChilledDecay: 3,
} as const;
