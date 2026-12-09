import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  createParkState,
  courseInventory,
  availableCapacitySlots,
  type CustomerOrder,
  type SkuId,
} from '@storage/game-core';
import { DispatchClipboard, type DispatchClipboardProps } from '../DispatchClipboard';

const noop = () => {};
describe('工单决策反馈', () => {
  it('区分待选、实体库存和运力三个限制，月台可配但在途不可配', () => {
    const state = createParkState(42);
    const wh = state.warehouses.player!;
    const skuId = wh.staging[0]!.skuId;
    const inventory = courseInventory(wh, skuId);
    const required = inventory.shelf + inventory.dock + 2;
    const order: CustomerOrder = {
      id: 'example',
      createdDay: 1,
      dueDay: 1,
      status: 'open',
      items: [{ skuId, quantity: required, unitPrice: 10 }],
    };
    state.park.fleets.player.usedWorkloadSlots = availableCapacitySlots(state.park.fleets.player);
    const demand = new Map<SkuId, number>([[skuId, required]]);
    const pickedBySku = new Map<SkuId, number>();
    const props: DispatchClipboardProps = {
      state,
      mode: 'order',
      orders: [order],
      selectedOrder: order,
      selectedBatchOrders: [],
      demand,
      pickedBySku,
      preview: null,
      fifoOn: false,
      picks: [],
      stagingPicks: [],
      routing: 'return',
      onModeChange: noop,
      onToggleBatchOrder: noop,
      onSelectOrder: noop,
      onToggleFifo: noop,
      onStagingQty: noop,
      onRoutingChange: noop,
      onChangePickQty: noop,
      onRemovePick: noop,
      onClearPicks: noop,
      onDispatch: noop,
      onClose: noop,
    };
    const render = () => renderToStaticMarkup(createElement(DispatchClipboard, props));
    expect(render()).toContain('库存不足 2 件');
    expect(render()).toContain(`还需选 ${required} 件`);
    wh.staging[0]!.quantity += 2;
    expect(render()).not.toContain('库存不足 2 件');
    expect(render()).toContain(`还需选 ${required} 件`);
    pickedBySku.set(skuId, required);
    expect(render()).not.toContain('还需选');
    expect(render()).toContain('叉车运力不足');
  });
});
