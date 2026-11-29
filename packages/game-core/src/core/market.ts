import { ECONOMY } from '../config/economy.js';
import { SKUS, SKU_IDS } from '../config/skus.js';
import { randomInt } from './rng.js';
import type { CustomerOrder, MarketQuote, OrderItem, SkuId } from './types.js';

function samplePrices(cursor: number) {
  const prices = {} as Record<SkuId, { purchasePrice: number; marketPrice: number }>;
  for (const skuId of SKU_IDS) {
    const draw = randomInt(cursor, 80, 125);
    cursor = draw.rngState;
    const sku = SKUS[skuId];
    prices[skuId] = {
      purchasePrice: Math.max(1, Math.round((sku.basePurchasePrice * draw.value) / 100)),
      marketPrice: Math.max(1, Math.round((sku.baseMarketPrice * draw.value) / 100)),
    };
  }
  return { prices, cursor };
}

function item(skuId: SkuId, quantity: number): OrderItem {
  return { skuId, quantity, unitPrice: SKUS[skuId].baseOrderPrice };
}

export function orderRevenue(order: CustomerOrder): number {
  return order.items.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0);
}

export function generateDay(day: number, rngState: number) {
  const today = samplePrices(rngState);
  let cursor = today.cursor;
  const orders: CustomerOrder[] = [];
  function addOrder(dueDay: number, items: OrderItem[]) {
    orders.push({
      id: `order-${day}-${orders.length + 1}`,
      createdDay: day,
      dueDay,
      status: 'open',
      items,
    });
  }

  if (day === 1) {
    addOrder(day, [item('drink', 4)]);
    addOrder(day, [item('milk', 3)]);
    addOrder(day + 1, [item('oil', 2), item('snack', 2)]);
  } else {
    function draw(min: number, max: number) {
      const result = randomInt(cursor, min, max);
      cursor = result.rngState;
      return result.value;
    }
    const count = draw(2, 4);
    for (let i = 0; i < count; i++) {
      const dueDay = day + (i % 2);
      const candidates = SKU_IDS.filter((id) => id !== 'appliance' || day > 7 || dueDay > day);
      const lineCount = draw(i === 0 ? 2 : 1, 3);
      const items: OrderItem[] = [];
      for (let line = 0; line < lineCount; line++) {
        const index = draw(0, candidates.length - 1);
        const skuId = candidates.splice(index, 1)[0]!;
        items.push(item(skuId, draw(1, 4)));
      }
      addOrder(dueDay, items);
    }
  }

  // 下一个营业日从 cursor 开始抽价。只读前瞻使提示与实际进价一致。
  const tomorrow = samplePrices(cursor);
  const market = {} as Record<SkuId, MarketQuote>;
  for (const skuId of SKU_IDS) {
    const { purchasePrice, marketPrice } = today.prices[skuId];
    const change = tomorrow.prices[skuId].purchasePrice - purchasePrice;
    market[skuId] = {
      skuId,
      purchasePrice,
      marketPrice,
      spotPrice: Math.ceil(purchasePrice * ECONOMY.spotMultiplier),
      trend: change > 0 ? 'up' : change < 0 ? 'down' : 'flat',
    };
  }
  return { market, orders, rngState: cursor };
}
