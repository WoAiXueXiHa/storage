import { LAYOUT, SKU_IDS, type GameState } from '@storage/game-core';

export interface SaveFile {
  formatVersion: 1;
  seed: number;
  state: GameState;
}

export interface StorageAdapter {
  load(): Promise<SaveFile | null>;
  save(file: SaveFile): Promise<void>;
  clear(): Promise<void>;
  exportJson(file: SaveFile): string;
  importJson(json: string): Promise<SaveFile>;
}

// 只在 JSON 边界检查。字段路径随错误一起返回，便于定位损坏的账本或批次。
type Check = (value: unknown, path: string) => void;
function invalid(path: string): never {
  throw new Error(`存档结构无效（${path}）`);
}
function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid(path);
  return value as Record<string, unknown>;
}
function fields(schema: Record<string, Check>): Check {
  return (value, path) => {
    const obj = record(value, path);
    for (const [key, check] of Object.entries(schema)) check(obj[key], `${path}.${key}`);
    for (const key of Object.keys(obj)) if (!Object.hasOwn(schema, key)) invalid(`${path}.${key}`);
  };
}
function list(check: Check): Check {
  return (value, path) => {
    if (!Array.isArray(value)) invalid(path);
    value.forEach((item, index) => check(item, `${path}[${index}]`));
  };
}
function rule(test: (value: unknown) => boolean): Check {
  return (value, path) => {
    if (!test(value)) invalid(path);
  };
}
function oneOf(...values: unknown[]): Check {
  return rule((value) => values.includes(value));
}
const integer = (min: number, max = Number.MAX_SAFE_INTEGER) =>
  rule((v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max);
const signed = integer(Number.MIN_SAFE_INTEGER);
const count = integer(0);
const positive = integer(1);
const uint32 = integer(0, 0xffffffff);
const id = rule((v) => typeof v === 'string' && v.length > 0);
const skuId = oneOf(...SKU_IDS);
const slotId = oneOf(...LAYOUT.map((slot) => slot.id));
const trend = oneOf('up', 'flat', 'down');
const nullable =
  (check: Check): Check =>
  (v, path) => {
    if (v !== null) check(v, path);
  };
const batch = fields({
  batchId: id,
  skuId,
  quantity: positive,
  unitCost: positive,
  receivedDay: positive,
  remainingDays: nullable(positive),
});
const slots = fields(
  Object.fromEntries(
    LAYOUT.map((slot) => [
      slot.id,
      fields({
        ...Object.fromEntries(Object.entries(slot).map(([key, value]) => [key, oneOf(value)])),
        batch: nullable(batch),
      }),
    ]),
  ),
);
const activity = {
  revenue: count,
  purchaseSpend: count,
  putawayFees: count,
  pickingFees: count,
  totalSteps: count,
  fifoViolations: count,
};
const warehouse = fields({
  cash: signed,
  slots,
  staging: list(batch),
  inTransit: list(
    fields({
      id,
      skuId,
      quantity: positive,
      unitCost: positive,
      orderedDay: positive,
      arrivalDay: positive,
    }),
  ),
  orders: list(
    fields({
      id,
      createdDay: positive,
      dueDay: positive,
      status: oneOf('open', 'fulfilled', 'expired'),
      items: list(fields({ skuId, quantity: positive, unitPrice: positive })),
    }),
  ),
  dailyActivity: fields(activity),
  summaries: list(
    fields({
      ...activity,
      day: positive,
      baseFee: count,
      chilledFees: count,
      heavyFees: count,
      stagingFees: count,
      penalties: count,
      expiredUnits: count,
      expiredValue: count,
      slotUtilization: rule((v) => typeof v === 'number' && v >= 0 && v <= 1),
      closingCash: signed,
    }),
  ),
});
const buy = fields({ skuId, quantity: positive });
const picks = list(fields({ slotId, quantity: positive }));
const stagingPicks = list(fields({ batchId: id, quantity: positive }));
function outboundPayload(required: Record<string, Check>, allowsStaging: boolean): Check {
  return (value, path) => {
    const p = record(value, path);
    const schema = { ...required, picks } as Record<string, Check>;
    if (Object.hasOwn(p, 'routing')) schema.routing = oneOf('return', 's-shape');
    if (allowsStaging && Object.hasOwn(p, 'stagingPicks')) schema.stagingPicks = stagingPicks;
    fields(schema)(p, path);
  };
}
const payloads: Record<string, Check> = {
  BUY_STANDARD: buy,
  BUY_SPOT: buy,
  PUTAWAY: fields({ batchId: id, slotId, quantity: positive }),
  INSPECT_BATCH: fields({ batchId: id, mode: oneOf('sample', 'full') }),
  FULFILL_ORDER: outboundPayload({ orderId: id }, true),
  FULFILL_BATCH_ORDERS: outboundPayload({ orderIds: list(id) }, true),
  SELL_TO_MARKET: outboundPayload({}, false),
  END_DAY: fields({}),
};
const action: Check = (v, path) => {
  const { type } = record(v, path);
  if (typeof type !== 'string' || !Object.hasOwn(payloads, type)) invalid(`${path}.type`);
  fields({ type: oneOf(type), actionId: id, payload: payloads[type]! })(v, path);
};
const fileSchema = fields({
  formatVersion: oneOf(1),
  seed: uint32,
  state: fields({
    day: positive,
    version: count,
    rngState: uint32,
    activeWarehouseId: id,
    warehouses: (v, path) => {
      for (const [key, wh] of Object.entries(record(v, path))) warehouse(wh, `${path}.${key}`);
    },
    market: fields(
      Object.fromEntries(
        SKU_IDS.map((sku) => [
          sku,
          fields({
            skuId: oneOf(sku),
            purchasePrice: positive,
            spotPrice: positive,
            marketPrice: positive,
            trend,
          }),
        ]),
      ),
    ),
    actionLog: list(fields({ seq: positive, day: positive, warehouseId: id, action })),
  }),
});

function parseFile(json: string): SaveFile {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Error('存档 JSON 语法错误');
  }
  fileSchema(value, 'save');
  const file = value as SaveFile;
  const { state } = file;
  if (!Object.hasOwn(state.warehouses, state.activeWarehouseId)) invalid('state.activeWarehouseId');
  if (state.version !== state.actionLog.length) invalid('state.version');
  state.actionLog.forEach((entry, index) => {
    if (entry.seq !== index + 1 || !Object.hasOwn(state.warehouses, entry.warehouseId))
      invalid(`state.actionLog[${index}]`);
  });
  return file;
}

export function parseSaveFileV1(json: string): SaveFile {
  return parseFile(json);
}

type StoragePort = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export const LEGACY_V1_KEY = 'storage.warehouse.v1';
export class LocalStorageAdapter implements StorageAdapter {
  constructor(private readonly getStorage: () => StoragePort = () => window.localStorage) {}
  async load(): Promise<SaveFile | null> {
    const raw = this.getStorage().getItem(LEGACY_V1_KEY);
    return raw === null ? null : parseFile(raw);
  }
  async save(file: SaveFile): Promise<void> {
    this.getStorage().setItem(LEGACY_V1_KEY, JSON.stringify(file));
  }
  async clear(): Promise<void> {
    this.getStorage().removeItem(LEGACY_V1_KEY);
  }
  exportJson(file: SaveFile): string {
    return JSON.stringify(file, null, 2);
  }
  async importJson(json: string): Promise<SaveFile> {
    const file = parseFile(json);
    await this.save(file);
    return file;
  }
}
