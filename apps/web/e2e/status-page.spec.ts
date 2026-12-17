import { expect, test, type TestInfo } from '@playwright/test';
import { ensureUser, localSupabaseEnabled, setStatusSlug, signIn } from './support/local-supabase';

// S21 (D-084): the public client status page, signed out, at 1440 (desktop) and 390 (mobile). Local
// Supabase only. The projects run side by side, so each gives its own seeded client an address for
// the run; the global teardown takes them off, so no worker pulls a page from under another.
const CLIENTS = {
  desktop: { client: 'Bangkok Airways', slug: 'e2e-ba-desktop', site: 'Bangkok Airways – Taiwan' },
  mobile: { client: 'WeCare', slug: 'e2e-wecare-mobile', site: 'WeCare Asia' },
} as const;
const mine = (info: TestInfo) => (info.project.name.includes('mobile') ? CLIENTS.mobile : CLIENTS.desktop);
const BANNERS =
  /All websites are operational|Live status temporarily unavailable|Planned maintenance in progress|Outage ·|Degraded performance ·/;

test.describe('client status page (local Supabase)', () => {
  test.skip(!localSupabaseEnabled, 'needs the local Supabase stack: E2E_LOCAL_SUPABASE=1');
  // Set per worker (idempotent); the global teardown takes the addresses off once every worker is done.
  // eslint-disable-next-line no-empty-pattern -- Playwright reads the fixtures from a destructured first argument
  test.beforeAll(({}, info) => setStatusSlug(mine(info).client, mine(info).slug));

  test('signed out: the banner, the sites, the bars and past incidents; no sideways scroll', async ({
    page,
  }, info) => {
    const { slug, site } = mine(info);
    // English, whatever the client's language (WeCare's is Thai: the page opens in it by default).
    await page.goto(`/status/${slug}?lang=en`);
    await expect(page).toHaveURL(new RegExp(`/status/${slug}\\?lang=en$`)); // no redirect to /login
    await expect(page.getByRole('heading', { level: 2 }).first()).toHaveText(BANNERS);
    await expect(page.getByText(site, { exact: true }).filter({ visible: true }).first()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Past incidents' }).filter({ visible: true })).toHaveCount(
      1,
    );
    await expect(page.getByRole('button', { name: /Get updates/ })).toHaveCount(0);
    const scroll = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(scroll).toBeLessThanOrEqual(0);

    if (info.project.name.includes('mobile')) {
      // One button per site opens its days; every target is 44 px tall (§22.3).
      const strip = page.getByRole('button', { name: new RegExp(`^${site} · daily availability`) });
      expect((await strip.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await strip.click();
      await expect(page.getByRole('dialog', { name: site })).toBeVisible();
    } else {
      const bars = page.getByRole('group', {
        name: new RegExp(`^${site} · daily availability, last 90 days`),
      });
      await bars.getByRole('button').last().click();
      await expect(page.getByRole('dialog', { name: /· details$/ })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog', { name: /· details$/ })).toHaveCount(0);
    }
  });

  test('the language switch stands in the middle of the header', async ({ page }, info) => {
    await page.goto(`/status/${mine(info).slug}?lang=en`);
    const header = (await page.locator('header').boundingBox())!;
    const control = (await page
      .locator('header')
      .getByRole('radiogroup', { name: 'Language' })
      .boundingBox())!;
    const above = control.y - header.y;
    const below = header.y + header.height - (control.y + control.height);
    expect(above, 'room above the switch').toBeGreaterThan(4);
    expect(Math.abs(above - below), `above ${above}, below ${below}`).toBeLessThanOrEqual(2);
  });

  test('Thai: the words switch and the address stays', async ({ page }, info) => {
    await page.goto(`/status/${mine(info).slug}?lang=th`);
    // the footer is drawn per layout (one line on the phone, two parts from lg): the one on screen
    await expect(
      page.getByText(/เวลาทั้งหมดเป็นเวลาประเทศไทย \(UTC\+7\)/).filter({ visible: true }),
    ).toHaveCount(1);
    await expect(page).toHaveTitle(/· สถานะเว็บไซต์$/);
    // one h1 on screen at every width (spec-checker)
    await expect(page.getByRole('heading', { level: 1 }).filter({ visible: true })).toHaveCount(1);
  });

  test('an unknown address is the one 404', async ({ page }) => {
    const res = await page.goto('/status/e2e-nobody-here');
    expect(res?.status()).toBe(404);
    const name = 'There’s no status page at this address';
    // the shown title, and the page's one h1 for screen readers (c66d8dfc)
    await expect(page.getByRole('heading', { level: 3, name })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name })).toHaveCount(1);
  });

  test('Organisation › Clients shows the address to an Admin', async ({ page, context, baseURL }, info) => {
    test.skip(
      info.project.name.includes('mobile'),
      'the table is from md; phones show the address read-only',
    );
    const { client, slug } = mine(info);
    await ensureUser('tao@example.test');
    await signIn(context, baseURL!, 'tao@example.test');
    await page.goto('/settings/organisation');
    await expect(page.getByRole('link', { name: `/status/${slug}` })).toBeVisible();
    await page.getByRole('button', { name: `Change the status page for ${client}` }).click();
    const dialog = page.getByRole('dialog', { name: `Status page · ${client}` });
    await expect(dialog.getByRole('textbox', { name: 'Address' })).toHaveValue(slug);
    await page.screenshot({ path: info.outputPath('organisation-status-dialog.png') });
    await dialog.getByRole('button', { name: 'Take down…' }).click();
    await expect(dialog.getByText(`/status/${slug} stops working at once`)).toBeVisible();
    await dialog.getByRole('button', { name: 'Keep it' }).click();
    // nothing changed: Save just closes, the page stays up
    await dialog.getByRole('button', { name: 'Save address' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('link', { name: `/status/${slug}` })).toBeVisible();
  });

  test('Organisation › Clients names the AM and the language once at every width', async ({
    page,
    context,
    baseURL,
  }, info) => {
    test.skip(info.project.name.includes('mobile'), 'sets its own widths, the phone one included');
    await ensureUser('tao@example.test');
    await signIn(context, baseURL!, 'tao@example.test');
    // a column on a wide table, a line under the client on a narrower one, never neither (16 Dec 2026)
    for (const width of [390, 768, 1024, 1280, 1344, 1366, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/settings/organisation');
      const row = page
        .locator(width < 768 ? 'li' : '[role=row]')
        .filter({ visible: true })
        .filter({ hasText: 'ENEOS Industrial' })
        .filter({ hasText: 'Draft, AM sends' });
      await expect(row, `one ENEOS row at ${width}`).toHaveCount(1);
      const words = (await row.innerText()).replace(/\s+/g, ' ');
      expect(words.match(/\bThee\b/g), `the AM at ${width} px: ${words}`).toHaveLength(1);
      expect(words.match(/\b(EN|TH)\b/g), `the language at ${width} px: ${words}`).toHaveLength(1);
    }
  });
});
