import { expect, test } from '@playwright/test';
import { ensureUser, localSupabaseEnabled, setStatusSlug, signIn } from './support/local-supabase';

// S21 (D-084): the public client status page, signed out, at 1440 (desktop) and 390 (mobile). Local
// Supabase only: the seeded Bangkok Airways gets an address for the run and loses it after.
const SLUG = 'e2e-bangkok-airways';
const BANNERS =
  /All websites are operational|Live status temporarily unavailable|Planned maintenance in progress|Outage ·|Degraded performance ·/;

test.describe('client status page (local Supabase)', () => {
  test.skip(!localSupabaseEnabled, 'needs the local Supabase stack: E2E_LOCAL_SUPABASE=1');
  test.beforeAll(() => setStatusSlug('Bangkok Airways', SLUG));
  test.afterAll(() => setStatusSlug('Bangkok Airways', null));

  test('signed out: the banner, both sites, the bars and past incidents; no sideways scroll', async ({
    page,
  }, info) => {
    await page.goto(`/status/${SLUG}`);
    await expect(page).toHaveURL(new RegExp(`/status/${SLUG}$`)); // no redirect to /login
    await expect(page.getByRole('heading', { level: 2 }).first()).toHaveText(BANNERS);
    for (const name of ['Bangkok Airways – Taiwan', 'Bangkok Airways – China'])
      await expect(page.getByText(name, { exact: true }).filter({ visible: true }).first()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Past incidents' }).filter({ visible: true })).toHaveCount(
      1,
    );
    await expect(page.getByRole('button', { name: /Get updates/ })).toHaveCount(0);
    const scroll = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(scroll).toBeLessThanOrEqual(0);

    if (info.project.name === 'mobile') {
      // One button per site opens its days; every target is 44 px tall (§22.3).
      const strip = page.getByRole('button', { name: /Bangkok Airways – Taiwan · daily availability/ });
      expect((await strip.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await strip.click();
      await expect(page.getByRole('dialog', { name: 'Bangkok Airways – Taiwan' })).toBeVisible();
    } else {
      const today = page.getByRole('group', {
        name: /Bangkok Airways – Taiwan · daily availability, last 90 days/,
      });
      await today.getByRole('button').last().click();
      await expect(page.getByRole('dialog', { name: /· details$/ })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog', { name: /· details$/ })).toHaveCount(0);
    }
  });

  test('Thai: the words switch and the address stays', async ({ page }) => {
    await page.goto(`/status/${SLUG}?lang=th`);
    await expect(page.getByText('เวลาทั้งหมดเป็นเวลาประเทศไทย (UTC+7)')).toBeVisible();
  });

  test('an unknown address is the one 404', async ({ page }) => {
    const res = await page.goto('/status/e2e-nobody-here');
    expect(res?.status()).toBe(404);
    await expect(page.getByRole('heading', { name: 'There’s no status page at this address' })).toBeVisible();
  });

  test('Organisation › Clients shows the address to an Admin', async ({ page, context, baseURL }, info) => {
    test.skip(info.project.name === 'mobile', 'the table is from md; phones show the address read-only');
    await ensureUser('tao@example.test');
    await signIn(context, baseURL!, 'tao@example.test');
    await page.goto('/settings/organisation');
    await expect(page.getByRole('link', { name: `/status/${SLUG}` })).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Change the status page for Bangkok Airways' }),
    ).toBeVisible();
  });
});
