import {
  createParkState,
  dispatchAction,
  LAYOUT,
  FACILITY_UPGRADES,
  SKU_IDS,
  type GameAction,
  type GameState,
  type ParkState,
  type NeighborPersonality,
} from '@storage/game-core';
import { LEGACY_V1_KEY, parseSaveFileV1, type SaveFile } from './storageAdapter';

export interface SaveFileV2 {
  formatVersion: 2;
  seed: number;
  state: GameState & { park: ParkState };
}

export type LegacyV1Snapshot =
  { valid: true; file: SaveFile; json: string } | { valid: false; raw: string; error: string };
const oldKey = 'storage.park.v2';
const key = 'storage.park.v2.locked';
function invalid(path: string): never {
  throw new Error('存档结构无效（' + path + '）');
}
function record(v: unknown, path: string): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) invalid(path);
  return v as Record<string, unknown>;
}
const uint = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const positive = (v: unknown) => uint(v) && Number(v) > 0;
const id = (v: unknown) => typeof v === 'string' && v.length > 0;
const member = (values: readonly unknown[]) => (v: unknown) => values.includes(v);
const skuId = member(SKU_IDS),
  slotId = member(LAYOUT.map((s) => s.id));
type Fields = Record<string, (v: unknown) => boolean>;
function matches(value: unknown, schema: Fields): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return (
    Object.keys(obj).length === Object.keys(schema).length &&
    Object.entries(schema).every(([k, check]) => Object.hasOwn(obj, k) && check(obj[k]))
  );
}
const picks = (v: unknown) =>
  Array.isArray(v) && v.every((p) => matches(p, { slotId, quantity: positive }));
const purchase = { skuId, quantity: positive };
const facilityId = member(Object.keys(FACILITY_UPGRADES));
function payloadSchema(type: GameAction['type'], p: Record<string, unknown>): Fields {
  const outbound: Fields = { picks };
  if (Object.hasOwn(p, 'routing')) outbound.routing = member(['return', 's-shape']);
  if (type !== 'SELL_TO_MARKET' && Object.hasOwn(p, 'stagingPicks'))
    outbound.stagingPicks = (v) =>
      Array.isArray(v) && v.every((pick) => matches(pick, { batchId: id, quantity: positive }));
  switch (type) {
    case 'ENTER_BIDDING':
    case 'APPLY_DESICCANT':
    case 'QUICK_PUTAWAY':
    case 'SETTLE_EVENING':
    case 'SLEEP_NEXT_DAY':
      return {};
    case 'BUY_STANDARD':
    case 'BUY_SPOT':
      return purchase;
    case 'INSPECT_BATCH':
      return { batchId: id, mode: member(['sample', 'full']) };
    case 'SET_VENTILATION':
      return { mode: member(['ventilate', 'seal']) };
    case 'RELOCATE_SLOT':
      return { fromSlotId: slotId, toSlotId: slotId, quantity: positive };
    case 'UPGRADE_FACILITY':
      return { facilityId };
    case 'PUTAWAY':
      return { batchId: id, slotId, quantity: positive };
    case 'FULFILL_ORDER':
      return { orderId: id, ...outbound };
    case 'FULFILL_BATCH_ORDERS':
      return { orderIds: (v) => Array.isArray(v) && v.every(id), ...outbound };
    case 'SELL_TO_MARKET':
      return outbound;
    case 'RENT_PUBLIC_FORKLIFT':
      return { count: positive };
    case 'SUBMIT_RUSH_BID':
      return p.pass === true
        ? { pass: member([true]) }
        : { pass: member([false]), goodsBid: uint, serviceBid: uint };
    case 'RESPOND_NEIGHBOR_REQUEST':
      if (p.accept === false) return { accept: member([false]) };
      return Object.hasOwn(p, 'picks')
        ? { accept: member([true]), askPrice: uint, picks }
        : { accept: member([true]), askPrice: uint };
    case 'NEGOTIATE_NEIGHBOR':
      switch (p.topic) {
        case 'borrow_forklift':
          return { topic: member([p.topic]), offerPrice: uint };
        case 'buy_stock':
          return { topic: member([p.topic]), skuId, quantity: positive, offerUnitPrice: uint };
        case 'sell_expiring':
          return { topic: member([p.topic]), slotId, quantity: positive, askUnitPrice: uint };
      }
  }
  return invalid('action.type / topic');
}

// 与可信的内核重放结果逐字段比对，同时验证双仓快照、账本和引用一致性。
// 对象成员无序，数组（尤其是命令序列与批次顺序）有序。
function verifySnapshot(actual: unknown, expected: unknown, path: string) {
  if (actual === expected) return;
  if (
    expected === null ||
    typeof expected !== 'object' ||
    actual === null ||
    typeof actual !== 'object' ||
    Array.isArray(actual) !== Array.isArray(expected)
  )
    invalid(path);
  const a = actual as Record<string, unknown>;
  if (Object.keys(a).length !== Object.keys(expected).length) invalid(path);
  for (const [field, value] of Object.entries(expected)) {
    if (!Object.hasOwn(a, field)) invalid(path + '.' + field);
    verifySnapshot(a[field], value, path + '.' + field);
  }
}
function parseFile(raw: string): SaveFileV2 {
  let input: unknown;
  try {
    input = JSON.parse(raw);
  } catch {
    throw new Error('存档 JSON 语法错误');
  }
  const file = record(input, 'save');
  if (file.formatVersion === 1) {
    throw new Error(
      '存档结构无效（检测到 v1 单仓旧档，双仓园区不支持直接迁移导入，请保留旧档备份后新开一局）',
    );
  }
  if (file.formatVersion !== 2 || !uint(file.seed) || Number(file.seed) > 0xffffffff)
    invalid('formatVersion / seed');
  const seed = file.seed as number,
    state = record(file.state, 'state');
  const park = record(state.park, 'park'),
    personality = record(park.neighbor, 'neighbor').personality;
  if (!member(['rational', 'reciprocal', 'opportunistic'])(personality))
    invalid('neighbor.personality');
  if (!Array.isArray(state.actionLog)) invalid('actionLog');
  const legacySnapshot = !Object.hasOwn(park, 'legacyEconomyThroughSeq');
  const legacyThrough = legacySnapshot ? state.actionLog.length : park.legacyEconomyThroughSeq;
  if (!uint(legacyThrough) || Number(legacyThrough) > state.actionLog.length)
    invalid('park.legacyEconomyThroughSeq');
  const legacyStatistics = !Object.hasOwn(park, 'legacyStatisticsThroughSeq');
  const statisticsThrough = legacyStatistics
    ? state.actionLog.length
    : park.legacyStatisticsThroughSeq;
  if (!uint(statisticsThrough) || Number(statisticsThrough) > state.actionLog.length)
    invalid('park.legacyStatisticsThroughSeq');
  const legacyPricing = !Object.hasOwn(park, 'legacyPurchasePricingThroughSeq');
  const pricingThrough = legacyPricing
    ? state.actionLog.length
    : park.legacyPurchasePricingThroughSeq;
  if (!uint(pricingThrough) || Number(pricingThrough) > state.actionLog.length)
    invalid('park.legacyPurchasePricingThroughSeq');
  let replayed: GameState = createParkState(seed, {
    legacyPurchasePricingThroughSeq: pricingThrough as number,
    legacyStatisticsThroughSeq: statisticsThrough as number,
    legacyEconomyThroughSeq: legacyThrough as number,
    personality: personality as NeighborPersonality,
  });
  for (const entry of state.actionLog) {
    const action = record(record(entry, 'actionLog').action, 'action');
    const p = record(action.payload, 'action.payload');
    if (
      !matches(action, {
        actionId: id,
        type: id,
        payload: (v) => matches(v, payloadSchema(action.type as GameAction['type'], p)),
      })
    )
      invalid('action');
    const result = dispatchAction(replayed, action as unknown as GameAction);
    if (!result.ok) invalid('actionLog · ' + result.error.code);
    replayed = result.nextState;
  }
  // M8 快照少一个设施字段。只有旧协议命令可以进入此迁移。
  if (
    !Object.hasOwn(park, 'upgrades') &&
    replayed.actionLog.every(
      ({ action }) => action.type !== 'UPGRADE_FACILITY' && action.type !== 'RELOCATE_SLOT',
    )
  )
    park.upgrades = { player: [], 'rival-b': [] };
  const facilities = (v: unknown) =>
    Array.isArray(v) && v.every(facilityId) && new Set(v).size === v.length;
  if (!matches(park.upgrades, { player: facilities, 'rival-b': facilities }))
    invalid('park.upgrades');
  const originalPark: Partial<ParkState> = { ...replayed.park! };
  if (legacySnapshot) delete originalPark.legacyEconomyThroughSeq;
  if (legacyPricing) delete originalPark.legacyPurchasePricingThroughSeq;
  if (legacyStatistics) delete originalPark.legacyStatisticsThroughSeq;
  verifySnapshot(
    file,
    {
      formatVersion: 2,
      seed,
      state: { ...replayed, park: originalPark },
    },
    'save',
  );
  return { formatVersion: 2, seed, state: replayed as SaveFileV2['state'] };
}

type StoragePort = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export class ParkStorageAdapter {
  constructor(private readonly getStorage: () => StoragePort = () => window.localStorage) {}
  detectLegacyV1(): LegacyV1Snapshot | null {
    const raw = this.getStorage().getItem(LEGACY_V1_KEY);
    if (raw === null) return null;
    try {
      const file = parseSaveFileV1(raw);
      return { valid: true, file, json: JSON.stringify(file, null, 2) };
    } catch (err) {
      return { valid: false, raw, error: err instanceof Error ? err.message : String(err) };
    }
  }
  load(): SaveFileV2 | null {
    const storage = this.getStorage();
    const raw = storage.getItem(key) ?? storage.getItem(oldKey);
    return raw === null ? null : parseFile(raw);
  }
  // Only a lock holder may promote the old key. Older open pages can keep using it safely.
  loadForWriter(): SaveFileV2 | null {
    const storage = this.getStorage();
    const current = storage.getItem(key);
    if (current !== null) return parseFile(current);
    const legacy = storage.getItem(oldKey);
    if (legacy === null) return null;
    const file = parseFile(legacy);
    storage.setItem(key, JSON.stringify(file));
    return file;
  }
  save(file: SaveFileV2) {
    this.getStorage().setItem(key, JSON.stringify(file));
  }
  clear() {
    const storage = this.getStorage();
    storage.removeItem(oldKey);
    storage.removeItem(key);
  }
  exportJson(file: SaveFileV2) {
    return JSON.stringify(file, null, 2);
  }
  importJson(raw: string) {
    const file = parseFile(raw);
    this.save(file);
    return file;
  }
}
