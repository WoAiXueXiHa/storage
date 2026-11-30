import { SKUS, SKU_IDS } from '../../config/skus.js';
import { randomInt } from '../rng.js';
import { generateParkMarket } from '../market.js';
import type {
  CustomerOrder,
  RushOrder,
  SkuId,
  OrderItem,
  NeighborState,
  ParkDailyActivity,
} from '../types.js';

export function freshTalks(): NeighborState['todayTalks'] {
  const open = () => ({ rounds: 0, lastCounter: null, closed: false });
  return {
    borrow_forklift: open(),
    buy_stock: open(),
    sell_expiring: open(),
    respond_request: open(),
  };
}
export function freshParkActivity(): ParkDailyActivity {
  return {
    compatibilityViolations: 0,
    humidityViolations: 0,
    desiccantSpend: 0,
    maintenanceFees: 0,
    inspectionSpend: 0,
    supplierCompensation: 0,
    qualityPenalties: 0,
    crossDockBatches: 0,
    handledUnits: 0,
    pickedUnits: 0,
    pickingTrips: 0,
    temperatureViolations: 0,
    spotSpend: 0,
    cooperationSavings: 0,
    rentIncome: 0,
    neighborRentSpend: 0,
    eveningPurchaseSpend: 0,
  };
}
export function generateParkDay(day: number, marketCursor: number) {
  const quotes = generateParkMarket(marketCursor);
  // 每日需求与行情使用独立于谈判和平标抽签的游标，保证同种子实验可对照。
  let cursor = randomInt(marketCursor, 0, 0xffffffff).value;
  const weekend = day % 7 === 6 || day % 7 === 0;
  function draw(min: number, max: number) {
    const sample = randomInt(cursor, min, max);
    cursor = sample.rngState;
    return sample.value;
  }
  function lines(count: number, dueDay: number, peakRush = false): OrderItem[] {
    const candidates = SKU_IDS.filter((id) => id !== 'appliance' || day > 7 || dueDay > day);
    const result: OrderItem[] = [];
    for (let i = 0; i < count; i++) {
      const skuId = candidates.splice(draw(0, candidates.length - 1), 1)[0]!;
      const heavy = SKUS[skuId].storageClass === 'heavy';
      const quantity = heavy ? draw(peakRush ? 3 : 2, 4) : draw(peakRush ? 7 : 4, 8);
      result.push({ skuId, quantity, unitPrice: SKUS[skuId].baseOrderPrice });
    }
    return result;
  }
  function oldOrders(owner: string) {
    const count = weekend ? draw(3, 4) : draw(2, 3);
    const result: CustomerOrder[] = [];
    for (let i = 0; i < count; i++) {
      const dueDay = day + (i % 2);
      const items = lines(i === 0 ? 2 : draw(1, weekend ? 3 : 2), dueDay);
      // 首日有一张可用底货直接履约的小单。
      if (day === 1 && i === 1) {
        const skuId: SkuId = draw(0, 1) === 0 ? 'drink' : 'snack';
        items.splice(0, items.length, {
          skuId,
          quantity: draw(4, 8),
          unitPrice: SKUS[skuId].baseOrderPrice,
        });
      }
      result.push({
        id: `order-${owner}-${day}-${i + 1}`,
        createdDay: day,
        dueDay,
        status: 'open',
        items,
      });
    }
    return result;
  }
  const orders = { player: oldOrders('player'), 'rival-b': oldOrders('rival-b') };
  const items = lines(weekend ? 2 : draw(1, 2), day, weekend);
  const ceilingPrice =
    Math.round(items.reduce((sum, i) => sum + i.quantity * i.unitPrice, 0) * 1.28) + 60;
  const rushOrder: RushOrder = {
    id: `rush-${day}`,
    dueDay: day,
    items: items.map(({ skuId, quantity }) => ({ skuId, quantity })),
    workloadSlots: 2,
    ceilingPrice,
    playerBid: null,
    neighborBid: null,
    winner: null,
  };
  return { ...quotes, orders, rushOrder };
}
