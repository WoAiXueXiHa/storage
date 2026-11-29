export const PARK_ECONOMY = {
  initialCash: 2000,
  ownedForklifts: 2,
  slotsPerForklift: 2,
  forkliftWorkFee: 50,
  forkliftIdleFee: 30,
  publicRentalFee: 100,
  seasonDays: 14,
  evalCycleDays: 28,
  maxNegotiationRounds: 2,
  netWorthHealthyFactor: 0.85,
  netWorthExpiringFactor: 0.3,
  netWorthTransitFactor: 0.95,
} as const;

export const NEIGHBOR_PERSONALITIES = {
  rational: { name: '老陈', borrowFloor: 72, counterPremium: 6, bidMargin: 1.15 },
  reciprocal: { name: '林叔', borrowFloor: 62, counterPremium: 6, bidMargin: 1.1 },
  opportunistic: { name: '周老板', borrowFloor: 60, counterPremium: 6, bidMargin: 1.25 },
} as const;
