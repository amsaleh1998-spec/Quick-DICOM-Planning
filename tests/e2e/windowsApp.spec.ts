// The website offers the Windows app to Windows visitors, and the Mac app to Mac visitors: on the start screen, in Settings and in the
// install instructions. The download button points straight at the latest installer (looked up on
// GitHub, here answered by the test), or at the release page when GitHub cannot be reached.
import { dicomFiles, expect, test } from './fixtures';
import type { Page } from '@playwright/test';

const WINDOWS_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const EXE = 'https://github.com/amsaleh1998-spec/Quick-DICOM-Planning/releases/download/v0.1.10/Quick-DICOM-Planning-Setup-0.1.10.exe';
const DMG = (arch: string) => `https://github.com/amsaleh1998-spec/Quick-DICOM-Planning/releases/download/v0.1.10/Quick-DICOM-Planning-0.1.10-mac-${arch}.dmg`;
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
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
            assets: [
              { name: 'Quick-DICOM-Planning-0.1.10-mac-arm64.dmg', browser_download_url: DMG('arm64'), size: 262_144_000 },
              { name: 'Quick-DICOM-Planning-0.1.10-mac-x64.dmg', browser_download_url: DMG('x64'), size: 272_629_760 },
              { name: 'Quick-DICOM-Planning-Setup-0.1.10.exe', browser_download_url: EXE, size: 182_452_224 },
            ],
          })
        : '{}',
    });
  });
  return () => asked;
}

test.describe('on Windows', () => {
  test.use({ userAgent: WINDOWS_UA });

  test('the first start (from now on) tells once that there is a Windows app – Get it, or Not now', async ({ page }) => {
    await answerGitHub(page, true);
    await page.goto('./');
    const note = page.locator('#winapp-intro');
    await expect(note).toBeVisible();
    await expect(note).toContainText('There is a Windows app');
    await expect(note).toContainText('graphics card');
    await expect(note).toContainText('double-click');
    // Get the Windows app: the note goes, the dialog with the download opens
    await note.locator('.wi-get').click();
    await expect(note).toHaveCount(0);
    const modal = page.locator('.modal.install-help');
    await expect(modal.locator('h2')).toHaveText('Quick DICOM Planning for Windows');
    await expect(modal.locator('a.winapp-dl')).toHaveAttribute('href', EXE);
    // not again at the next start
    await page.reload();
    await page.waitForFunction(() => !!window.app);
    await page.waitForTimeout(2500);
    await expect(note).toHaveCount(0);
    // a first start answered with Not now: also not again
    await page.evaluate(() => localStorage.removeItem('qdp.winappIntroShown'));
    await page.reload();
    await expect(note).toBeVisible();
    await note.locator('.wi-later').click();
    await expect(note).toHaveCount(0);
    await page.reload();
    await page.waitForFunction(() => !!window.app);
    await page.waitForTimeout(2500);
    await expect(note).toHaveCount(0);
  });

  test('a segmentation in the browser on the CPU reminds, every time, that the Windows app would use the graphics card', async ({ page }) => {
    test.setTimeout(120_000);
    await answerGitHub(page, true);
    await page.addInitScript(() => localStorage.setItem('qdp.winappIntroShown', 'test'));
    await page.goto('./?ai=cpu');
    await page.setInputFiles('#file-input', dicomFiles());
    await page.waitForFunction(() => !!window.app.vol);
    for (let run = 1; run <= 2; run++) {
      await page.evaluate(() => document.getElementById('btn-ai-seg')!.click());
      const dlg = page.locator('.ai-seg');
      await expect(dlg).toBeVisible();
      await expect(dlg.locator('#ai-winapp')).toBeHidden();
      await dlg.locator('#ai-go').click();
      const tip = dlg.locator('#ai-winapp');
      await expect(tip).toBeVisible({ timeout: 90_000 });
      await expect(tip).toContainText('Slow: this segmentation runs on the CPU');
      await expect(tip).toContainText('many times faster');
      await expect(tip.locator('a')).toHaveAttribute('href', EXE);
      await expect(tip.locator('a')).toHaveAttribute('target', '_blank');
      // it stays while it runs – also on the pill when the window is hidden
      await page.waitForTimeout(1500);
      await expect(tip).toBeVisible();
      await dlg.locator('#ai-hide').click();
      const pill = page.locator('.ai-pill');
      await expect(pill).toBeVisible();
      await expect(pill).toContainText('slow on the CPU – much faster in the Windows app');
      await expect(pill).toHaveClass(/slow/);
      await pill.click();
      await expect(tip).toBeVisible();
      await dlg.locator('#ai-cancel').click();
      await expect(dlg).toBeHidden();
    }
  });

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

test.describe('on a Mac', () => {
  test.use({ userAgent: MAC_UA });

  test('the Mac app is offered: once at the first start, on the start screen, in Settings and the install instructions', async ({ page }) => {
    await answerGitHub(page, true);
    await page.goto('./');
    const note = page.locator('#winapp-intro');
    await expect(note).toContainText('There is a Mac app');
    await expect(note).not.toContainText('Windows');
    await note.locator('.wi-get').click();
    const modal = page.locator('.modal.install-help');
    await expect(modal.locator('h2')).toHaveText('Quick DICOM Planning for Mac');
    await expect(modal.locator('.macapp-arm')).toHaveAttribute('href', DMG('arm64'));
    await expect(modal.locator('.macapp-intel')).toHaveAttribute('href', DMG('x64'));
    await expect(modal.locator('.winapp-meta')).toHaveText('Version 0.1.10 · 250 MB (Apple silicon), 260 MB (Intel) · macOS 13 or later');
    await expect(modal).toContainText('Open Anyway');
    await expect(modal).not.toContainText('Windows');
    await modal.locator('.modal-ok').click();
    await expect(page.locator('#start-winapp')).toContainText('On a Mac?');
    await page.click('#btn-start-winapp');
    await expect(modal.locator('h2')).toHaveText('Quick DICOM Planning for Mac');
    await page.keyboard.press('Escape');
    await page.click('#btn-settings');
    await expect(page.locator('#btn-winapp-get')).toHaveText('Mac app');
    await page.click('#btn-install');
    await expect(modal).toContainText('On a Mac, simplest: the Mac app');
    await modal.locator('.winapp-open').click();
    await expect(modal.locator('h2')).toHaveText('Quick DICOM Planning for Mac');
  });

  test('without GitHub both buttons open the release page', async ({ page }) => {
    const asked = await answerGitHub(page, false);
    await page.goto('./');
    await page.click('#btn-start-winapp');
    await expect.poll(asked).toBe(1);
    for (const b of ['.macapp-arm', '.macapp-intel']) await expect(page.locator(b)).toHaveAttribute('href', PAGE);
  });
});

test('other systems are not offered the Windows app', async ({ page }) => {
  await page.goto('./');
  await expect(page.locator('#start-screen')).toBeVisible();
  await expect(page.locator('#start-winapp')).toBeHidden();
  await page.click('#btn-settings');
  await expect(page.locator('#btn-winapp-get')).toBeHidden();
  // no note about it either
  await page.waitForTimeout(2500);
  await expect(page.locator('#winapp-intro')).toHaveCount(0);
});
