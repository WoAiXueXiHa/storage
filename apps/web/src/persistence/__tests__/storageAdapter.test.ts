import { describe, expect, it } from 'vitest';
import {
  createInitialState,
  dispatchAction,
  replayActions,
  type GameAction,
} from '@storage/game-core';
import { LocalStorageAdapter, type SaveFile } from '../storageAdapter';

function setup() {
  const data = new Map<string, string>();
  const adapter = new LocalStorageAdapter(() => ({
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  }));
  const firstDay = createInitialState(456);
  const result = dispatchAction(firstDay, { actionId: 'close', type: 'END_DAY', payload: {} });
  if (!result.ok) throw new Error(result.error.message);
  const file: SaveFile = { formatVersion: 1, seed: 456, state: result.nextState };
  return { adapter, file, data };
}

describe('本地存档边界', () => {
  it('经典混合出库与 S 型市场命令经 JSON 往返可重放，拒绝非法可选键', async () => {
    const { adapter } = setup();
    const actions: GameAction[] = [
      {
        actionId: 'order',
        type: 'FULFILL_ORDER',
        payload: {
          orderId: 'order-1-3',
          picks: [{ slotId: 'C-1-01', quantity: 2 }],
          stagingPicks: [{ batchId: 'initial-snack', quantity: 2 }],
        },
      },
      {
        actionId: 'wave',
        type: 'FULFILL_BATCH_ORDERS',
        payload: {
          orderIds: ['order-1-1', 'order-1-2'],
          picks: [
            { slotId: 'A-2-01', quantity: 4 },
            { slotId: 'B-1-01', quantity: 3 },
          ],
          routing: 's-shape',
          stagingPicks: [],
        },
      },
      {
        actionId: 'market',
        type: 'SELL_TO_MARKET',
        payload: { picks: [{ slotId: 'A-2-01', quantity: 1 }], routing: 'return' },
      },
    ];
    const result = replayActions(456, actions);
    if (!result.ok) throw Error(result.error.message);
    const file: SaveFile = { formatVersion: 1, seed: 456, state: result.nextState };
    const loaded = await adapter.importJson(adapter.exportJson(file));
    expect(loaded).toStrictEqual(file);
    expect(
      replayActions(
        456,
        loaded.state.actionLog.map((e) => e.action),
      ),
    ).toStrictEqual(result);
    for (const payload of [{ routing: 'bad' }, { stagingPicks: [] }, { extra: 2 }]) {
      const raw = JSON.stringify(file, (_k, v) =>
        v?.type === 'SELL_TO_MARKET' ? { ...v, payload: { ...v.payload, ...payload } } : v,
      );
      await expect(adapter.importJson(raw)).rejects.toThrow('存档结构无效');
    }
  });
  it('经典存档接受波次单号数组与拣货清单，拒绝非字符串单号', async () => {
    const { adapter } = setup();
    const result = dispatchAction(createInitialState(456), {
      type: 'FULFILL_BATCH_ORDERS',
      actionId: 'wave',
      payload: {
        orderIds: ['order-1-1', 'order-1-2'],
        picks: [
          { slotId: 'A-2-01', quantity: 4 },
          { slotId: 'B-1-01', quantity: 3 },
        ],
      },
    });
    if (!result.ok) throw new Error(result.error.message);
    const file: SaveFile = { formatVersion: 1, seed: 456, state: result.nextState };
    expect(await adapter.importJson(adapter.exportJson(file))).toEqual(file);
    const malformed = JSON.stringify(file, (key, value) =>
      key === 'orderIds' ? ['order-1-1', 2] : value,
    );
    await expect(adapter.importJson(malformed)).rejects.toThrow('orderIds');
  });
  it('读写和清除当前存档', async () => {
    const { adapter, file } = setup();
    expect(await adapter.load()).toBeNull();
    await adapter.save(file);
    expect(await adapter.load()).toEqual(file);
    await adapter.clear();
    expect(await adapter.load()).toBeNull();
  });
  it('JSON 跨实例往返保留日结、随机游标和动作流水', async () => {
    const { adapter, file } = setup();
    const other = setup().adapter;
    expect(await other.importJson(adapter.exportJson(file))).toEqual(file);
    expect(await other.load()).toEqual(file);
  });
  it('读取损坏 JSON 报错并保留原文', async () => {
    const { adapter, file, data } = setup();
    await adapter.save(file);
    const key = [...data.keys()][0]!;
    data.set(key, '{');
    await expect(adapter.load()).rejects.toThrow('JSON 语法错误');
    expect(data.get(key)).toBe('{');
  });
  it('导入拒绝错误版本、残缺字段、坐标、动作和引用，且不覆盖旧档', async () => {
    const { adapter, file } = setup();
    await adapter.save(file);
    for (const [key, value] of [
      ['formatVersion', 2],
      ['cash', '坏数据'],
      ['accessX', -1],
      ['marketPrice', null],
      ['type', 'INVALID'],
      ['activeWarehouseId', 'missing'],
    ] as const) {
      const raw = JSON.stringify(file, (k, v) => (k === key ? value : v));
      await expect(adapter.importJson(raw)).rejects.toThrow('存档结构无效');
    }
    await expect(adapter.importJson('')).rejects.toThrow('JSON 语法错误');
    expect(await adapter.load()).toEqual(file);
  });
  it('浏览器拒绝存储时向调用方报告错误', async () => {
    const denied = new LocalStorageAdapter(() => {
      throw new Error('访问被拒绝');
    });
    await expect(denied.load()).rejects.toThrow('访问被拒绝');
    await expect(denied.save(setup().file)).rejects.toThrow('访问被拒绝');
  });
});
