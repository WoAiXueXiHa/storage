import { randomInt } from '../rng.js';
import { failure } from '../state.js';
import type {
  ActionResult,
  GameState,
  ParkState,
  ParkWarehouseId,
  RackType,
  SkuId,
  SlotId,
  VentilationMode,
  WarehouseState,
  WeatherKind,
} from '../types.js';

export const OUTDOOR_HUMIDITY = { sunny: 48, cloudy: 66, rainy: 88 } as const;
export const CRITICAL_HUMIDITY = 75;
export const DESICCANT = { fee: 12, reduction: 18, floor: 40 } as const;

export function drawWeather(cursor: number) {
  const { value, rngState } = randomInt(cursor, 0, 99);
  const weather: WeatherKind = value < 45 ? 'sunny' : value < 75 ? 'cloudy' : 'rainy';
  return { weather, envRngState: rngState };
}

export function areSlotsAdjacent(a: SlotId, b: SlotId): boolean {
  if (a === b || a.slice(0, 3) !== b.slice(0, 3)) return false;
  const p = Number(a.slice(-2)),
    q = Number(b.slice(-2));
  return Math.abs(p - q) === 2 || Math.floor((p - 1) / 2) === Math.floor((q - 1) / 2);
}

function affectsNeighbor(source: SkuId, rack: RackType, neighbor: SkuId) {
  if (source === 'oil') return neighbor === 'snack' || neighbor === 'milk' || neighbor === 'cherry';
  return (
    rack !== 'chilled' &&
    (source === 'milk' || source === 'cherry') &&
    (neighbor === 'snack' || neighbor === 'appliance')
  );
}

export function isIncompatiblePair(a: SkuId, rackA: RackType, b: SkuId, rackB: RackType): boolean {
  return affectsNeighbor(a, rackA, b) || affectsNeighbor(b, rackB, a);
}

export function incompatibleNeighbors(
  slots: WarehouseState['slots'],
  id: SlotId,
  sku: SkuId,
): SlotId[] {
  return Object.values(slots)
    .filter(
      (s) =>
        s.batch &&
        areSlotsAdjacent(id, s.id) &&
        isIncompatiblePair(sku, slots[id].rackType, s.batch.skuId, s.rackType),
    )
    .map((s) => s.id);
}

export function overnightEnvironment(
  park: ParkState,
  owner: ParkWarehouseId,
  slots: WarehouseState['slots'],
) {
  const current = park.humidity[owner];
  const ventilated = Math.round(current * 0.4 + OUTDOOR_HUMIDITY[park.weather] * 0.6);
  const humidity = park.upgrades[owner].includes('air_curtain')
    ? Math.min(62, park.weather === 'sunny' ? ventilated : current + 1)
    : park.ventilation[owner] === 'ventilate'
      ? ventilated
      : Math.min(92, current + (park.weather === 'rainy' ? 5 : 2));
  const dampSlots: SlotId[] = [];
  const extraDecay = new Map<SlotId, number>();
  let compatibilityViolations = 0,
    humidityViolations = 0,
    maintenanceFees = 0;
  for (const slot of Object.values(slots)) {
    if (!slot.batch) continue;
    const sku = slot.batch.skuId;
    if (sku === 'oil' || sku === 'drink') continue;
    const conflict = incompatibleNeighbors(slots, slot.id, sku).length > 0;
    const damp =
      humidity > CRITICAL_HUMIDITY &&
      slot.rackType !== 'chilled' &&
      (sku === 'snack' || sku === 'appliance');
    if (conflict) compatibilityViolations++;
    if (damp) {
      humidityViolations++;
      dampSlots.push(slot.id);
    }
    if (sku === 'appliance') maintenanceFees += Number(conflict) * 8 + Number(damp) * 10;
    else extraDecay.set(slot.id, Number(conflict) + Number(damp));
  }
  return {
    humidity,
    dampSlots,
    extraDecay,
    compatibilityViolations,
    humidityViolations,
    maintenanceFees,
  };
}

export function suggestedVentilation(park: ParkState, owner: ParkWarehouseId): VentilationMode {
  if (park.weather !== 'sunny') return 'seal';
  return park.humidity[owner] > 60 ? 'ventilate' : park.ventilation[owner];
}

export function setVentilation(
  state: GameState,
  owner: ParkWarehouseId,
  mode: VentilationMode,
): GameState {
  const park = state.park!;
  return { ...state, park: { ...park, ventilation: { ...park.ventilation, [owner]: mode } } };
}

export function applyDesiccant(state: GameState, owner: ParkWarehouseId): ActionResult {
  const park = state.park!,
    w = state.warehouses[owner]!;
  if (park.ventilation[owner] === 'ventilate')
    return failure('ERR_VENTILATION_OPEN', '请先闭库密封再投放生石灰吸潮剂');
  if (w.cash < DESICCANT.fee) return failure('ERR_INSUFFICIENT_CASH', '现金不足以购买生石灰吸潮剂');
  const activity = park.activity[owner];
  return {
    ok: true,
    events: [],
    nextState: {
      ...state,
      warehouses: { ...state.warehouses, [owner]: { ...w, cash: w.cash - DESICCANT.fee } },
      park: {
        ...park,
        humidity: {
          ...park.humidity,
          [owner]: Math.max(DESICCANT.floor, park.humidity[owner] - DESICCANT.reduction),
        },
        activity: {
          ...park.activity,
          [owner]: { ...activity, desiccantSpend: activity.desiccantSpend + DESICCANT.fee },
        },
      },
    },
  };
}
