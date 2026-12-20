// The website offers the Windows app to Windows visitors: on the start screen, in Settings and in the
// install instructions. The download button points straight at the latest installer (looked up on
// GitHub, here answered by the test), or at the release page when GitHub cannot be reached.
import { expect, test } from './fixtures';
import type { Page } from '@playwright/test';

const WINDOWS_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const EXE = 'https://github.com/amsaleh1998-spec/Quick-DICOM-Planning/releases/download/v0.1.10/Quick-DICOM-Planning-Setup-0.1.10.exe';
const PAGE = 'https://github.com/amsaleh1998-spec/quick-dicom-planning/releases/latest';

async function answerGitHub(page: Page, ok: boolean) {
  let asked = 0;
  await page.route('https://api.github.com/repos/amsaleh1998-spec/quick-dicom-planning/releases/latest', (route) => {
    asked++;
    return route.fulfill({
      status: ok ? 200 : 503,
      headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' },
      body: ok
        ? JSON.stringify({
            tag_name: 'v0.1.10',
            published_at: '2026-12-20T11:03:44Z',
            assets: [{ name: 'Quick-DICOM-Planning-Setup-0.1.10.exe', browser_download_url: EXE, size: 182_452_224 }],
          })
        : '{}',
    });
  });
  return () => asked;
}

test.describe('on Windows', () => {
  test.use({ userAgent: WINDOWS_UA });

  test('the start screen, Settings and the install instructions offer the Windows app', async ({ page }) => {
    const asked = await answerGitHub(page, true);
    await page.goto('./');
    await expect(page.locator('#start-winapp')).toBeVisible();
    expect(asked()).toBe(0); // GitHub is asked only when the app is offered

    await page.click('#btn-start-winapp');
    const modal = page.locator('.modal.install-help');
    await expect(modal.locator('h2')).toHaveText('Quick DICOM Planning for Windows');
    await expect(modal).toContainText('Works offline.');
    await expect(modal).toContainText('Uses the fast graphics card');
    await expect(modal).toContainText('you choose whether and when to install it');
    const dl = modal.locator('a.winapp-dl');
    await expect(dl).toHaveText('Download for Windows');
    await expect(dl).toHaveAttribute('href', EXE);
    await expect(dl).toHaveAttribute('target', '_blank');
    await expect(modal.locator('.winapp-meta')).toHaveText('Version 0.1.10 · 174 MB · Windows 10 or 11, 64-bit');
    await expect(modal).toContainText('More info → Run anyway');
    await modal.locator('.modal-ok').click();
    await expect(modal).toBeHidden();

    // Settings → Desktop
    await page.click('#btn-settings');
    await expect(page.locator('#btn-winapp-get')).toBeVisible();
    await page.click('#btn-winapp-get');
    await expect(modal.locator('h2')).toHaveText('Quick DICOM Planning for Windows');
    await expect(dl).toHaveAttribute('href', EXE);
    expect(asked()).toBe(1); // looked up once per page
    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();

    // the browser's own install instructions point to it first
    await page.click('#btn-settings');
    await page.click('#btn-install');
    await expect(modal.locator('h2')).toHaveText('Install Quick DICOM Planning');
    await expect(modal).toContainText('On Windows, simplest: the Windows app');
    await modal.locator('.winapp-open').click();
    await expect(modal.locator('h2')).toHaveText('Quick DICOM Planning for Windows');
    await expect(dl).toHaveAttribute('href', EXE);
  });

  test('without GitHub the button opens the release page', async ({ page }) => {
    const asked = await answerGitHub(page, false);
    await page.goto('./');
    await page.click('#btn-start-winapp');
    await expect.poll(asked).toBe(1);
    const modal = page.locator('.modal.install-help');
    await expect(modal.locator('a.winapp-dl')).toHaveAttribute('href', PAGE);
    await expect(modal.locator('.winapp-meta')).toHaveText('Windows 10 or 11, 64-bit');
  });
});

test('other systems are not offered the Windows app', async ({ page }) => {
  await page.goto('./');
  await expect(page.locator('#start-screen')).toBeVisible();
  await expect(page.locator('#start-winapp')).toBeHidden();
  await page.click('#btn-settings');
  await expect(page.locator('#btn-winapp-get')).toBeHidden();
});
