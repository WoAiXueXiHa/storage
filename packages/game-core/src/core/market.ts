import { ECONOMY } from '../config/economy.js';
import { SKUS, SKU_IDS } from '../config/skus.js';
import { randomInt } from './rng.js';
import type {
  CustomerOrder,
  DailyActivity,
  GameState,
  InventoryBatch,
  MarketQuote,
  OrderItem,
  PurchaseAction,
  SkuId,
} from './types.js';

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

export function orderPenalty(order: CustomerOrder): number {
  return Math.round(orderRevenue(order) * ECONOMY.penaltyRate);
}

export function dailySpend(activity: DailyActivity): number {
  return activity.purchaseSpend + activity.putawayFees + activity.pickingFees;
}

function trend(change: number): MarketQuote['trend'] {
  return change > 0 ? 'up' : change < 0 ? 'down' : 'flat';
}

// 报即将执行的采购命令的单价。预读园区行情不推进任何游标，并保留旧档已记账的价格。
export function purchaseQuote(state: GameState, skuId: SkuId, mode: PurchaseAction['type']) {
  const { day, park, market } = state;
  if (mode === 'BUY_SPOT') return { unitCost: market[skuId].spotPrice, priceDay: day };
  if (park?.phase === 'evening' && state.version >= park.legacyPurchasePricingThroughSeq) {
    const tomorrow = samplePrices(park.marketRngState).prices;
    return { unitCost: tomorrow[skuId].purchasePrice, priceDay: day + 1 };
  }
  return { unitCost: market[skuId].purchasePrice, priceDay: day };
}

export function marketSaleTrends({
  market,
  rngState,
  park,
}: Pick<GameState, 'market' | 'rngState' | 'park'>) {
  const tomorrow = samplePrices(park ? park.marketRngState : rngState).prices;
  const trends = {} as Record<SkuId, MarketQuote['trend']>;
  for (const sku of SKU_IDS)
    trends[sku] = trend(tomorrow[sku].marketPrice - market[sku].marketPrice);
  return trends;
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
  return { market: quoteMarket(today, cursor), orders, rngState: cursor };
}

export function generateParkMarket(cursor: number) {
  const today = samplePrices(cursor);
  return { market: quoteMarket(today, today.cursor), marketRngState: today.cursor };
}

function quoteMarket(today: ReturnType<typeof samplePrices>, cursor: number) {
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
      trend: trend(change),
    };
  }
  return market;
}

export function remainingValueFactor(batch: InventoryBatch): number {
  return (100 - (batch.humidityLossPercent ?? 0)) / 100;
}

export function batchMarketUnitPriceCents(state: GameState, batch: InventoryBatch): number {
  return state.market[batch.skuId].marketPrice * (100 - (batch.humidityLossPercent ?? 0));
}

export function batchMarketUnitPrice(state: GameState, batch: InventoryBatch): number {
  return batchMarketUnitPriceCents(state, batch) / 100;
}
