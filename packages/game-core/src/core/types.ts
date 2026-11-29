export type SkuId = 'drink' | 'snack' | 'milk' | 'cherry' | 'oil' | 'appliance';
export type RackType = 'ambient' | 'chilled' | 'heavy';
export type WarehouseId = string;
export type AisleId = 'A-1' | 'A-2' | 'B-1' | 'C-1';
export type SlotId = `${AisleId}-0${1 | 2 | 3 | 4 | 5 | 6}`;

export interface Sku {
  id: SkuId;
  name: string;
  storageClass: RackType;
  slotCapacity: number;
  leadTimeDays: number;
  basePurchasePrice: number;
  baseSpotPrice: number;
  baseOrderPrice: number;
  baseMarketPrice: number;
  shelfLifeDays: number | null;
  handlingCostPerStep: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface SlotLayout extends Point {
  id: SlotId;
  rackType: RackType;
  accessX: number;
  accessY: number;
}

export interface InventoryBatch {
  batchId: string;
  skuId: SkuId;
  quantity: number;
  unitCost: number;
  receivedDay: number;
  remainingDays: number | null;
}

export type StagingBatch = InventoryBatch;

export interface SlotState extends SlotLayout {
  batch: InventoryBatch | null;
}

export interface PurchaseOrder {
  id: string;
  skuId: SkuId;
  quantity: number;
  unitCost: number;
  orderedDay: number;
  arrivalDay: number;
}

export interface OrderItem {
  skuId: SkuId;
  quantity: number;
  unitPrice: number;
}

export interface CustomerOrder {
  id: string;
  createdDay: number;
  dueDay: number;
  status: 'open' | 'fulfilled' | 'expired';
  items: OrderItem[];
}

export interface MarketQuote {
  skuId: SkuId;
  purchasePrice: number;
  spotPrice: number;
  marketPrice: number;
  trend: 'up' | 'flat' | 'down';
}

export interface DailyActivity {
  revenue: number;
  purchaseSpend: number;
  putawayFees: number;
  pickingFees: number;
  totalSteps: number;
  fifoViolations: number;
}

export interface DaySummary extends DailyActivity {
  day: number;
  baseFee: number;
  chilledFees: number;
  heavyFees: number;
  stagingFees: number;
  penalties: number;
  expiredUnits: number;
  expiredValue: number;
  slotUtilization: number;
  closingCash: number;
}

export interface WarehouseState {
  cash: number;
  slots: Record<SlotId, SlotState>;
  staging: StagingBatch[];
  inTransit: PurchaseOrder[];
  orders: CustomerOrder[];
  dailyActivity: DailyActivity;
  summaries: DaySummary[];
}

export interface GameState {
  day: number;
  version: number;
  rngState: number;
  activeWarehouseId: WarehouseId;
  warehouses: Record<WarehouseId, WarehouseState>;
  market: Record<SkuId, MarketQuote>;
  actionLog: ActionLogEntry[];
}

export interface Pick {
  readonly slotId: SlotId;
  readonly quantity: number;
}

export interface PutawayPayload {
  batchId: string;
  slotId: SlotId;
  quantity: number;
}

interface Command<T extends string, P> {
  readonly actionId: string;
  readonly type: T;
  readonly payload: Readonly<P>;
}

interface PurchasePayload {
  skuId: SkuId;
  quantity: number;
}

export type PurchaseAction =
  Command<'BUY_STANDARD', PurchasePayload> | Command<'BUY_SPOT', PurchasePayload>;
export type OutboundAction =
  | Command<'FULFILL_ORDER', { orderId: string; picks: readonly Pick[] }>
  | Command<'SELL_TO_MARKET', { picks: readonly Pick[] }>;
export type GameAction =
  | PurchaseAction
  | Command<'PUTAWAY', PutawayPayload>
  | OutboundAction
  | Command<'END_DAY', Record<string, never>>;

export interface ActionLogEntry {
  seq: number;
  day: number;
  warehouseId: WarehouseId;
  action: GameAction;
}

export type PutawayWarning = 'WARN_CHILLED_MISPLACED' | 'WARN_RACK_COST_SUBOPTIMAL';
export type DomainEvent =
  | { type: 'PURCHASE_PLACED'; purchase: PurchaseOrder }
  | { type: 'BATCH_RECEIVED'; batch: StagingBatch }
  | { type: 'PUTAWAY_COMPLETED'; slotId: SlotId; quantity: number; steps: number; fee: number }
  | { type: PutawayWarning; slotId: SlotId; skuId: SkuId }
  | { type: 'FIFO_VIOLATION'; skuId: SkuId }
  | { type: 'ORDER_FULFILLED'; orderId: string; revenue: number; tripSteps: number; fee: number }
  | { type: 'MARKET_SALE'; revenue: number; tripSteps: number; fee: number }
  | { type: 'DAY_ENDED'; summary: DaySummary };

export type ActionErrorCode =
  | 'ERR_INVALID_QUANTITY'
  | 'ERR_SKU_NOT_FOUND'
  | 'ERR_INSUFFICIENT_CASH'
  | 'ERR_BATCH_NOT_FOUND'
  | 'ERR_SLOT_NOT_FOUND'
  | 'ERR_SLOT_OCCUPIED'
  | 'ERR_SLOT_CAPACITY_EXCEEDED'
  | 'ERR_WEIGHT_EXCEEDS_RACK'
  | 'ERR_EMPTY_PICKS'
  | 'ERR_DUPLICATE_SLOT'
  | 'ERR_INSUFFICIENT_STOCK'
  | 'ERR_ORDER_NOT_FOUND'
  | 'ERR_ORDER_NOT_OPEN'
  | 'ERR_ORDER_MISMATCH';

export interface ActionFailure {
  ok: false;
  error: { code: ActionErrorCode; message: string };
}

export type ActionResult =
  { ok: true; nextState: GameState; events: DomainEvent[] } | ActionFailure;
