import { expect, test } from '@playwright/test';
import type { SaveFileV2 } from '../apps/web/src/persistence/parkStorageAdapter';

// Chromium's default Playwright launch arguments disable the back/forward cache.
test.use({ launchOptions: { ignoreDefaultArgs: ['--disable-back-forward-cache'] } });

test('写满后离页有提醒，后退可导出内存进度，接管从最新存档继续', async ({ page, context }) => {
  await page.addInitScript(() =>
    window.addEventListener('pageshow', (e) => {
      document.documentElement.dataset.restored = String(e.persisted);
    }),
  );
  await page.goto('/');
  await page.getByRole('button', { name: '快速开局' }).click();
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'storage.park.v2.locked')
        throw new DOMException('模拟存储空间已满', 'QuotaExceededError');
      original.call(this, key, value);
    };
  });
  await page.getByRole('button', { name: /一键叉车理货/ }).click();
  await expect(page.getByText(/自动存档失败/)).toBeVisible();
  const prompted = page.waitForEvent('dialog');
  const away = page.goto('data:text/html,<title>away</title>');
  const prompt = await prompted;
  expect(prompt.type()).toBe('beforeunload');
  await prompt.accept();
  await away;

  const other = await context.newPage();
  await other.goto('/');
  await other
    .getByText(/库内湿度|⚠ 超湿/)
    .first()
    .click();
  await other.getByRole('button', { name: '通风', exact: true }).click();
  const saved = await other.evaluate(() =>
    JSON.parse(localStorage.getItem('storage.park.v2.locked')!),
  );
  expect(saved.state.actionLog[0].action.type).toBe('SET_VENTILATION');

  await page.goBack({ waitUntil: 'commit' });
  await expect(page.locator('html')).toHaveAttribute('data-restored', 'true');
  await expect(page.getByRole('heading', { name: /只读查看/ })).toBeVisible();
  await expect(page.getByRole('button', { name: '尝试接管经营' })).toBeDisabled();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出未保存进度' }).click();
  const backupPath = (await (await downloaded).path())!;
  const verifier = await context.browser()!.newPage();
  await verifier.goto(page.url());
  await verifier.locator('input[type=file]').setInputFiles(backupPath);
  await expect(verifier.getByRole('button', { name: '本页经营' })).toBeVisible();
  const backup: SaveFileV2 = await verifier.evaluate(() =>
    JSON.parse(localStorage.getItem('storage.park.v2.locked')!),
  );
  await verifier.close();
  expect(backup.state.actionLog.map(({ action }) => action.type)).toEqual(['QUICK_PUTAWAY']);
  expect(backup.seed).toBe(saved.seed);
  const discard = page.getByRole('button', { name: '放弃未保存进度' });
  page.once('dialog', (d) => d.dismiss());
  await discard.click();
  await expect(discard).toBeVisible();
  page.once('dialog', (d) => d.accept());
  await discard.click();
  await other.close();
  await page.getByRole('button', { name: '尝试接管经营' }).click();
  await expect(page.getByRole('button', { name: /一键叉车理货/ })).toBeVisible();
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem('storage.park.v2.locked')!)),
  ).toEqual(saved);
});
