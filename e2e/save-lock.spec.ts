import { expect, test, type Page } from '@playwright/test';
import type { SaveFileV2 } from '../apps/web/src/persistence/parkStorageAdapter';

const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });
const save = (page: Page): Promise<SaveFileV2> =>
  page.evaluate(() => JSON.parse(localStorage.getItem('storage.park.v2.locked')!));
const commands = async (page: Page) =>
  (await save(page)).state.actionLog.map(({ action }) => action.type);

async function seedGame(page: Page) {
  await button(page, /指定 Seed/).click();
  await page.getByPlaceholder('留空随机').fill('3');
  await button(page, '确认开业').click();
  await expect(button(page, '本页经营')).toBeVisible();
}

async function expectReadOnly(page: Page) {
  await expect(page.getByRole('heading', { name: /只读查看/ })).toBeVisible();
  await expect(button(page, /快速开局|新开一局|一键叉车理货|本页经营/)).toHaveCount(0);
  await expect(page.locator('input[type=file]')).toHaveCount(0);
}

test('两页开局、只读查账，释放后接管最新进度', async ({ page: writer, context }) => {
  await writer.goto('/');
  await expect(button(writer, '快速开局')).toBeVisible();
  const reader = await context.newPage();
  await reader.goto('/');
  await expectReadOnly(reader);
  await expect(reader.getByRole('status')).toContainText('另一页正在经营');
  await expect(reader.getByText('尚无园区存档。')).toBeVisible();
  await seedGame(writer);
  await button(reader, '刷新存档').click();
  await expect(reader.getByText(/已记录 0 条命令/)).toBeVisible();

  await Promise.all([
    button(writer, /一键叉车理货/).click(),
    button(reader, '尝试接管经营').click(),
  ]);
  await expectReadOnly(reader);
  expect(await commands(writer)).toEqual(['QUICK_PUTAWAY']);
  await button(writer, '急单公告板').click();
  await button(writer, /先结束早班理货/).click();
  await button(writer, /放弃不抢/).click();
  await writer.keyboard.press('Escape');
  await button(writer, '账簿').click();
  await button(writer, '傍晚发车结账').click();
  await button(reader, '刷新存档').click();
  const settled = await save(writer);
  await button(reader, '查看账簿').click();
  await expect(reader.getByRole('dialog').getByText('第 1 天 · 期末现金')).toBeVisible();
  await expect(reader.getByText('营业收入合计')).toBeVisible();
  expect(await save(reader)).toEqual(settled);
  await reader.keyboard.press('Escape');

  await button(writer, /关门打烊，进入第 2 天/).click();
  await button(writer, '本页经营').click();
  await button(writer, '释放写入权').click();
  await expectReadOnly(writer);
  await expect(reader.getByText(/第 1 天 · 已记录 4 条命令/)).toBeVisible();
  const latest = await save(reader);
  await button(reader, '尝试接管经营').click();
  await expect(reader.getByText(/第 2 天 · 周/)).toBeVisible();
  await reader
    .getByText(/库内湿度|⚠ 超湿/)
    .first()
    .click();
  await button(reader, '通风').click();
  const continued = await save(reader);
  expect(continued.state.actionLog.slice(0, -1)).toEqual(latest.state.actionLog);
  expect(continued.state.actionLog.at(-1)?.action.type).toBe('SET_VENTILATION');
  await reader.reload();
  await expect(button(reader, '本页经营')).toBeVisible();
  expect(await save(reader)).toEqual(continued);
});

test('关闭经营页后并发接管，只有一个成功', async ({ page: writer, context }) => {
  await writer.goto('/');
  await seedGame(writer);
  const readers = await Promise.all([context.newPage(), context.newPage()]);
  await Promise.all(
    readers.map(async (page) => {
      await page.goto('/');
      await expectReadOnly(page);
    }),
  );
  await button(writer, /一键叉车理货/).click();
  await writer.close();
  await Promise.all(readers.map((page) => button(page, '尝试接管经营').click()));
  await expect
    .poll(async () =>
      (await Promise.all(readers.map((page) => button(page, '本页经营').count()))).reduce(
        (a, b) => a + b,
        0,
      ),
    )
    .toBe(1);
  const [a, b] = readers as [Page, Page];
  const [winner, loser] = (await button(a, '本页经营').count()) ? [a, b] : [b, a];
  await expectReadOnly(loser);
  await button(winner, '急单公告板').click();
  await button(winner, /先结束早班理货/).click();
  expect(await commands(winner)).toEqual(['QUICK_PUTAWAY', 'ENTER_BIDDING']);
});

test('释放后即使原页重新取得锁，旧文件读取也不能覆盖新进度', async ({ page }) => {
  await page.addInitScript(() => {
    const originalText = File.prototype.text;
    File.prototype.text = async function () {
      const raw = await originalText.call(this);
      document.documentElement.dataset.importPending = 'true';
      await new Promise<void>((resolve) =>
        window.addEventListener('finish-import', () => resolve(), { once: true }),
      );
      return raw;
    };
  });
  await page.goto('/');
  await seedGame(page);
  await button(page, '本页经营').click();
  await page
    .locator('input[type=file]')
    .setInputFiles('apps/web/src/persistence/__tests__/fixtures/efe7930-morning.json.save');
  await expect(page.locator('html')).toHaveAttribute('data-import-pending', 'true');
  await button(page, '释放写入权').click();
  await expectReadOnly(page);
  await button(page, '尝试接管经营').click();
  await button(page, /一键叉车理货/).click();
  await page.evaluate(() => window.dispatchEvent(new Event('finish-import')));
  expect(await commands(page)).toEqual(['QUICK_PUTAWAY']);
  await page.reload();
  await expect(button(page, /前往急单公告板/)).toBeVisible();
});

test('Web Locks 不可用时仅能读取和导出存档', async ({ page }) => {
  await page.goto('/');
  await seedGame(page);
  const before = await save(page);
  await page.addInitScript(() => Object.defineProperty(navigator, 'locks', { value: undefined }));
  await page.reload();
  await expectReadOnly(page);
  await expect(page.getByRole('status')).toContainText('不支持 Web Locks');
  await expect(button(page, '尝试接管经营')).toHaveCount(0);
  await expect(button(page, '导出 JSON 存档')).toBeVisible();
  await button(page, '查看账簿').click();
  await expect(page.getByText('傍晚发车后可查看第一张流水账。')).toBeVisible();
  expect(await save(page)).toEqual(before);
});

test('接管时发现最新存档损坏，停在恢复页并保留原始内容', async ({ page: writer, context }) => {
  await writer.goto('/');
  await seedGame(writer);
  const reader = await context.newPage();
  await reader.goto('/');
  await expectReadOnly(reader);
  await writer.close();
  await reader.evaluate(() => localStorage.setItem('storage.park.v2.locked', '{broken'));
  await button(reader, '尝试接管经营').click();
  await expect(reader.getByRole('heading', { name: '存档读取失败' })).toBeVisible();
  await expect(button(reader, '本页经营')).toHaveCount(0);
  expect(await reader.evaluate(() => localStorage.getItem('storage.park.v2.locked'))).toBe(
    '{broken',
  );
});
