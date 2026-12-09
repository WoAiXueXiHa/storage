import { describe, expect, it } from 'vitest';
import {
  createParkState,
  dispatchAction,
  courseInventory,
  eveningReorder,
  cartonStack,
  courseFleet,
} from '../index.js';

describe('独立课程实验', () => {
  it('库存位置达到补货点时触发固定批量，而非按补货点订货', () => {
    expect(eveningReorder(1001, 100, 5, 500, 15)).toEqual({ point: 1000, suggestedUnits: 0 });
    expect(eveningReorder(1000, 100, 5, 500, 15)).toEqual({ point: 1000, suggestedUnits: 15 });
  });
  it('查看建议不改变状态，下单后的在途立即计入位置，不重复建议', () => {
    const s = createParkState(42),
      before = createParkState(42);
    const stock = courseInventory(s.warehouses.player!, 'drink');
    expect(eveningReorder(stock.position, 0, 1, stock.position, 5).suggestedUnits).toBe(5);
    expect(s).toEqual(before);
    const action = {
      actionId: 'course-order',
      type: 'BUY_STANDARD',
      payload: { skuId: 'drink', quantity: 5 },
    } as const;
    const result = dispatchAction(s, action);
    expect(result).toEqual(dispatchAction(before, action));
    expect(result.ok).toBe(true);
    if (!result.ok) throw Error(result.error.message);
    const after = courseInventory(result.nextState.warehouses.player!, 'drink');
    expect(after).toEqual({ ...stock, transit: stock.transit + 5, position: stock.position + 5 });
    expect(eveningReorder(after.position, 0, 1, stock.position, 5).suggestedUnits).toBe(0);
    const rejected = dispatchAction(s, {
      ...action,
      payload: { ...action.payload, quantity: 100000 },
    });
    expect(rejected).toMatchObject({ ok: false, error: { code: 'ERR_INSUFFICIENT_CASH' } });
    expect(s).toEqual(before);
  });
  it('罐头例题与并列约束', () => {
    expect(cartonStack(4.5, 5000, 100)).toEqual({
      caps: { 净高: 18, 地面承载: 50, 包装抗压: 5 },
      layers: 5,
      heightM: 1.25,
      limits: ['包装抗压'],
    });
    expect(cartonStack(1, 400, 100).limits).toEqual(['净高', '地面承载']);
  });
  it('逐档费用与临界分位同解，并列费用选较小配置', () => {
    const result = courseFleet([1, 2, 5, 2])!;
    expect(result.fractile).toBe(0.625);
    // 需求均值 1.8；自备 2 台时各档总日费 60,80,100,200。
    expect(result.costs).toEqual([180, 138, 112, 126]);
    expect(result.recommended).toBe(result.costs.indexOf(Math.min(...result.costs)));
    expect(courseFleet([5, 3])).toMatchObject({ costs: [37.5, 37.5], recommended: 0 });
    expect(courseFleet([0, 0])).toBeNull();
  });
});
