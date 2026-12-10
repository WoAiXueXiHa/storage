import { expect, test } from '@playwright/test';

test('课程开局：上架、暗标、发运、预览、订货并刷新续玩', async ({ page }) => {
  await page.goto('/');
  const button = (name: string | RegExp) =>
    page.getByRole('button', { name, exact: typeof name === 'string' });
  const save = () =>
    page.evaluate(() => JSON.parse(localStorage.getItem('storage.park.v2.locked')!));
  await button(/指定 Seed/).click();
  await page.getByPlaceholder('留空随机').fill('1501946049');
  await button('确认开业').click();
  await button(/礼盒×8/).click();
  await button('A-1-01 空货位').click();
  await button(/厘子×6/).click();
  await button('B-1-02 空货位').click();
  await button('急单公告板').click();
  await button(/先结束早班理货/).click();
  await page.getByPlaceholder('金额').nth(0).fill('450');
  await page.getByPlaceholder('金额').nth(1).fill('100');
  await button(/盖章投出密封暗标/).click();
  await page.keyboard.press('Escape');
  await button(/按单出库拣货/).click();
  await button('C-1-01 整托粮油基材 × 4').click();
  await button('B-1-01 巴氏鲜奶 × 6').click();
  await button('派叉车发运').click();
  await button('A-1-01 精品零食礼盒 × 8').click();
  await button('派叉车发运').click();
  await expect.poll(async () => (await save()).state.actionLog.length).toBe(6);
  const before = await save();
  await button('A 仓办公桌').click();
  await expect(page.getByText(/预计违约金/).first()).toBeVisible();
  expect(await save()).toEqual(before);
  await button('傍晚发车结账').click();
  await button('晚间订货').click();
  await button(/巴氏鲜奶.*明日.*¥16/).click();
  const beforeLab = await save();
  await page.getByText('晚间课程实验台（只读）', { exact: true }).click();
  await page.getByText(/堆垛：哪项约束/).click();
  await expect(page.getByText(/可堆 5 层，高 1.25 m/)).toBeVisible();
  await page.getByText(/叉车：需求波动/).click();
  await expect(page.getByText(/临界分位 0.625/)).toBeVisible();
  await page.getByLabel('固定订货量 Q（件）').fill('3');
  await button('将建议量填入订货单').click();
  await expect(page.getByLabel('采购数量')).toHaveValue('3');
  expect(await save()).toEqual(beforeLab);
  await button('提交标准订货').click();
  await button('工单与结账').click();
  await button(/关门打烊，进入第 2 天/).click();
  const next = (await save()).state;
  expect(next.day).toBe(2);
  expect(next.actionLog).toHaveLength(9);
  expect(next.warehouses.player.cash).toBe(2406);
  expect(next.warehouses.player.staging).toEqual([
    expect.objectContaining({ skuId: 'milk', quantity: 3 }),
  ]);
  await page.reload();
  await expect(button(/按单出库拣货|一键叉车理货/).first()).toBeVisible();
  expect((await save()).state).toEqual(next);
});
