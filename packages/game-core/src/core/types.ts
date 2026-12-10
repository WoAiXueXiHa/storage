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
  humidityLossPercent?: number;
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

export type DayPhase = 'morning' | 'bidding' | 'dispatch' | 'evening';
export type NeighborPersonality = 'rational' | 'reciprocal' | 'opportunistic';
export type ParkWarehouseId = 'player' | 'rival-b';
export type FacilityUpgradeId =
  | 'aisle_tier_A2'
  | 'aisle_tier_A1'
  | 'aisle_tier_C1'
  | 'aisle_tier_B1'
  | 'dock_canopy'
  | 'air_curtain';
export type WeatherKind = 'sunny' | 'cloudy' | 'rainy';
export type VentilationMode = 'ventilate' | 'seal';
export interface ParkOptions {
  legacyStatisticsThroughSeq?: number;
  legacyEconomyThroughSeq?: number;
  legacyPurchasePricingThroughSeq?: number;
  personality?: NeighborPersonality;
}
export interface RushOrder {
  id: string;
  dueDay: number;
  items: { skuId: SkuId; quantity: number }[];
  workloadSlots: 2;
  ceilingPrice: number;
  playerBid: { goodsBid: number; serviceBid: number; totalBid: number } | null;
  neighborBid: number | null;
  winner: ParkWarehouseId | null;
}
export interface FleetDayState {
  ownedCount: number;
  usedWorkloadSlots: number;
  lentToNeighbor: number;
  borrowedFromNeighbor: number;
  publicRented: number;
}
export type NeighborOffer =
  | { topic: 'borrow_forklift'; offerPrice: number }
  | { topic: 'buy_stock'; skuId: SkuId; quantity: number; offerUnitPrice: number }
  | { topic: 'sell_expiring'; slotId: SlotId; quantity: number; askUnitPrice: number };
export type HelpResponse =
  { accept: false } | { accept: true; askPrice: number; picks?: readonly Pick[] };
export type NegotiationTopic = NeighborOffer['topic'] | 'respond_request';
export type NeighborHelpRequest =
  | { topic: 'borrow_forklift'; quantity: 1 }
  | { topic: 'buy_stock'; skuId: SkuId; quantity: number };
export interface NeighborMemoryEntry {
  day: number;
  topic: NegotiationTopic;
  outcome: 'deal' | 'refused';
  price: number;
  trustChange: number;
}
export interface NeighborState {
  personality: NeighborPersonality;
  trust: number;
  memory: NeighborMemoryEntry[];
  activeRequest: NeighborHelpRequest | null;
  todayTalks: Record<
    NegotiationTopic,
    { rounds: number; lastCounter: number | null; closed: boolean }
  >;
}
export interface NeighborObservation {
  idleForklifts: number;
  rackFill: Record<RackType, { occupied: number; total: number; expiringFresh: boolean }>;
  mood: 'friendly' | 'neutral' | 'cold';
  activeRequest: NeighborHelpRequest | null;
}
export type ManifestTag = 'clean' | 'bumpy' | 'damp';
export type InspectionMode = 'sample' | 'full';
export interface LotQuality {
  tag: ManifestTag;
  hiddenDefects: number;
  sampleDetects: boolean;
  inspected: boolean;
}
export interface ParkDailyActivity {
  compatibilityViolations: number;
  humidityViolations: number;
  desiccantSpend: number;
  maintenanceFees: number;
  inspectionSpend: number;
  supplierCompensation: number;
  qualityPenalties: number;
  crossDockBatches: number;
  handledUnits: number;
  pickedUnits: number;
  pickingTrips: number;
  violatingTrips?: number;
  temperatureViolations: number;
  spotSpend: number;
  cooperationSavings: number;
  rentIncome: number;
  neighborRentSpend: number;
  eveningPurchaseSpend: number;
}
export interface ParkDayLedger extends ParkDailyActivity {
  storageFees?: number;
  day: number;
  warehouseId: ParkWarehouseId;
  openingNetWorth: number;
  netWorth: number;
  fleet: FleetDayState;
  workingOwned: number;
  idleOwned: number;
  workFees: number;
  idleFees: number;
  publicRentalFees: number;
  stagingBatches: number;
  dueOrders: number;
  fulfilledDueOrders: number;
  summary: DaySummary;
}
export interface PerformanceReport {
  fromDay: number;
  throughDay: number;
  openingNetWorth: number;
  closingNetWorth: number;
  netWorthReturn: number | null;
  tripCompliance?: {
    coveredDays: number;
    trips: number;
    violatingTrips: number;
    rate: number | null;
  };
  baselineNetWorth: number;
  relativeToBaseline: number | null;
  scores: {
    profitability: number;
    service: number;
    efficiency: number;
    inventory: number;
    coordination: number;
  };
  totalScore: number;
}
export interface ParkState {
  legacyStatisticsThroughSeq: number;
  legacyEconomyThroughSeq: number;
  legacyPurchasePricingThroughSeq: number;
  upgrades: Record<ParkWarehouseId, FacilityUpgradeId[]>;
  seed: number;
  phase: DayPhase;
  rushOrder: RushOrder;
  neighbor: NeighborState;
  marketRngState: number;
  envRngState: number;
  weather: WeatherKind;
  tomorrowWeather: WeatherKind;
  humidity: Record<ParkWarehouseId, number>;
  ventilation: Record<ParkWarehouseId, VentilationMode>;
  lotQuality: Record<string, LotQuality>;
  fleets: Record<ParkWarehouseId, FleetDayState>;
  activity: Record<ParkWarehouseId, ParkDailyActivity>;
  openingNetWorth: Record<ParkWarehouseId, number>;
  ledgers: Record<ParkWarehouseId, ParkDayLedger[]>;
  reports: PerformanceReport[];
}
export interface GameState {
  park?: ParkState;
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
export type RoutingPolicy = 'return' | 's-shape';
export interface StagingPick {
  readonly batchId: string;
  readonly quantity: number;
}
interface ShelfShipment {
  picks: readonly Pick[];
  routing?: RoutingPolicy;
}
interface OrderShipment extends ShelfShipment {
  stagingPicks?: readonly StagingPick[];
}
export type OutboundAction =
  | Command<'FULFILL_ORDER', OrderShipment & { orderId: string }>
  | Command<'FULFILL_BATCH_ORDERS', OrderShipment & { orderIds: readonly string[] }>
  | Command<'SELL_TO_MARKET', ShelfShipment>;
export interface RelocatePayload {
  fromSlotId: SlotId;
  toSlotId: SlotId;
  quantity: number;
}
export type ParkAction =
  | Command<'RELOCATE_SLOT', RelocatePayload>
  | Command<'UPGRADE_FACILITY', { facilityId: FacilityUpgradeId }>
  | Command<'SET_VENTILATION', { mode: VentilationMode }>
  | Command<'APPLY_DESICCANT', Record<string, never>>
  | Command<'INSPECT_BATCH', { batchId: string; mode: InspectionMode }>
  | Command<'QUICK_PUTAWAY', Record<string, never>>
  | Command<'ENTER_BIDDING', Record<string, never>>
  | Command<
      'SUBMIT_RUSH_BID',
      { pass: true } | { pass: false; goodsBid: number; serviceBid: number }
    >
  | Command<'RENT_PUBLIC_FORKLIFT', { count: number }>
  | Command<'NEGOTIATE_NEIGHBOR', NeighborOffer>
  | Command<'RESPOND_NEIGHBOR_REQUEST', HelpResponse>
  | Command<'SETTLE_EVENING', Record<string, never>>
  | Command<'SLEEP_NEXT_DAY', Record<string, never>>;
export type GameAction =
  | ParkAction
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

export type PutawayWarning =
  'WARN_CHILLED_MISPLACED' | 'WARN_RACK_COST_SUBOPTIMAL' | 'WARN_INCOMPATIBLE_ADJACENT';
export type DomainEvent =
  | ({ type: 'SLOT_RELOCATED'; steps: number; fee: number } & RelocatePayload)
  | { type: 'PURCHASE_PLACED'; purchase: PurchaseOrder }
  | { type: 'BATCH_RECEIVED'; batch: StagingBatch }
  | { type: 'PUTAWAY_COMPLETED'; slotId: SlotId; quantity: number; steps: number; fee: number }
  | { type: 'WARN_PUTAWAY_PARTIAL'; remainingBatches: number; remainingUnits: number }
  | { type: PutawayWarning; slotId: SlotId; skuId: SkuId }
  | { type: 'FIFO_VIOLATION'; skuId: SkuId }
  | { type: 'ORDER_FULFILLED'; orderId: string; revenue: number; tripSteps: number; fee: number }
  | {
      type: 'BATCH_ORDERS_FULFILLED';
      orderIds: string[];
      revenue: number;
      tripSteps: number;
      sortingFee: number;
      crossDockFee?: number;
      fee: number;
    }
  | { type: 'MARKET_SALE'; revenue: number; tripSteps: number; fee: number }
  | { type: 'DAY_ENDED'; summary: DaySummary };

export type ParkEvent =
  | {
      type: 'BATCH_INSPECTED';
      batchId: string;
      mode: InspectionMode;
      defectsFound: number;
      refund: number;
      bonus: number;
    }
  | { type: 'RUSH_AWARDED'; winner: ParkWarehouseId | null; totalBid: number | null }
  | {
      type: 'NEIGHBOR_COUNTER' | 'NEIGHBOR_DEAL' | 'NEIGHBOR_REFUSED';
      topic: NegotiationTopic;
      price: number;
    };
export type ActionErrorCode =
  | 'ERR_SAME_SLOT'
  | 'ERR_INVALID_FACILITY'
  | 'ERR_ALREADY_UPGRADED'
  | 'ERR_VENTILATION_OPEN'
  | 'ERR_INVALID_VENTILATION_MODE'
  | 'ERR_DUPLICATE_BATCH'
  | 'ERR_INVALID_ROUTING'
  | 'ERR_ALREADY_INSPECTED'
  | 'ERR_INVALID_INSPECTION_MODE'
  | 'ERR_WRONG_PHASE'
  | 'ERR_BID_INVALID'
  | 'ERR_STAGING_EMPTY'
  | 'ERR_NO_SUITABLE_SLOT'
  | 'ERR_INSUFFICIENT_CAPACITY'
  | 'ERR_NEIGHBOR_NO_FORKLIFT'
  | 'ERR_NEIGHBOR_NO_STOCK'
  | 'ERR_NOT_EXPIRING'
  | 'ERR_NEGOTIATION_CLOSED'
  | 'ERR_NO_ACTIVE_REQUEST'
  | 'ERR_INVALID_PRICE'
  | 'ERR_INVALID_QUANTITY'
  | 'ERR_SKU_NOT_FOUND'
  | 'ERR_INSUFFICIENT_CASH'
  | 'ERR_BATCH_NOT_FOUND'
  | 'ERR_SLOT_NOT_FOUND'
  | 'ERR_SLOT_OCCUPIED'
  | 'ERR_SLOT_CAPACITY_EXCEEDED'
  | 'ERR_WEIGHT_EXCEEDS_RACK'
  | 'ERR_EMPTY_PICKS'
  | 'ERR_INVALID_BATCH'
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
  | { ok: true; nextState: GameState; events: DomainEvent[]; parkEvents?: ParkEvent[] }
  | ActionFailure;
