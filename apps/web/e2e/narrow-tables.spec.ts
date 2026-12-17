import { expect, test, type Page } from '@playwright/test';
import {
  ensureUser,
  localSupabaseEnabled,
  openTestIncident,
  setMutedUntil,
  settleTestIncident,
  signIn,
  siteOf,
} from './support/local-supabase';

/**
 * Settings' tables on a narrow screen: a column that doesn't fit steps aside and its words stand under the
 * person. `layout-consistency.spec.ts` sees that nothing scrolls; this one that the words are there once — a
 * column on a wide table, a line on a narrower one, never neither (the S21 clients table, 16 Dec 2026). Real
 * 15 px scrollbars, as on Windows. Local Supabase only (E2E_LOCAL_SUPABASE=1).
 */
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

// …and one px either side of each fold. The table's box is the window less 63 px below lg (no sidebar) and less
// 319 px from lg (sidebar too): Users' 756 px fold falls between a 1074 and a 1075 px window, Security's 766 between
// 1084 and 1085, and an 820 window (757 px) is just over Users' fold and under Security's.
const WIDTHS = [768, 820, 1024, 1074, 1075, 1084, 1085, 1280, 1440];
/** The table's box at a window width (real 15 px scrollbar), to say where a column must show. */
const box = (width: number) => width - (width >= 1024 ? 319 : 63);

/** The words on screen in a person's row (`innerText` leaves out what CSS hides). */
async function rowWords(page: Page, table: string, name: string): Promise<string> {
  const row = page
    .getByRole('grid', { name: table })
    .or(page.getByRole('table', { name: table }))
    .getByRole('row')
    .filter({ has: page.getByText(name, { exact: true }) });
  await expect(row).toHaveCount(1);
  return (await row.innerText()).replace(/\s+/g, ' ');
}

/**
 * Boxes that scroll sideways. A fold sits on the table's measured need, so a few px more in any fixed column brings
 * the scroll back between the widths `layout-consistency.spec.ts` checks (Users at 1219–1234, 17 Dec 2026).
 */
async function expectNoSidewaysScroll(page: Page, width: number) {
  const boxes = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('main *'))
      .filter((el) => {
        const x = getComputedStyle(el).overflowX;
        if (x !== 'auto' && x !== 'scroll') return false;
        if (el.clientWidth === 0 || el.closest('[data-scroll-x]')) return false;
        return el.scrollWidth > el.clientWidth + 1;
      })
      .map((el) => `${el.tagName.toLowerCase()} ${el.scrollWidth}/${el.clientWidth}`),
  );
  expect(boxes, `scrolls sideways at ${width} px`).toEqual([]);
}

test.describe('tables on a narrow screen (local Supabase)', () => {
  test.skip(!localSupabaseEnabled, 'needs the local Supabase stack: E2E_LOCAL_SUPABASE=1');
  test.beforeEach(async ({ context, baseURL }, info) => {
    test.skip(info.project.name.includes('mobile'), 'sets its own widths; phones have cards');
    await ensureUser('tao@example.test');
    await signIn(context, baseURL!, 'tao@example.test');
  });

  test('Users: on-call is said once at every width', async ({ page }) => {
    const counts: number[] = [];
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/settings/users');
      // Tao is an Admin outside the rotation ("Admin backstop"), on it when an On-call spec runs beside this
      // one, or "—" if tagged Management: never twice, and the same count at every width (never neither).
      const words = await rowWords(page, 'Users', 'Tao');
      counts.push((words.match(/Admin backstop|On call now|Next(:| on call) /g) ?? []).length);
      expect(counts.at(-1), `${width} px: ${words}`).toBeLessThanOrEqual(1);
      // a wrong fold number can't pass by moving both sides together
      await expect(page.getByRole('columnheader', { name: 'On-call' })).toBeVisible({
        visible: box(width) >= 756,
      });
      await expectNoSidewaysScroll(page, width);
    }
    expect(new Set(counts).size, `the same at every width: ${counts.join(', ')}`).toBe(1);
  });

  test('Users: "No Chat id" is said once at every width', async ({ page }) => {
    // Alert channels is a column from a 916 px table (a 1235 px window); below it only "No Chat id" stands
    // under the person. Bua (seed) is a Stakeholder with no Chat id, and no spec gives her one.
    for (const width of [...WIDTHS, 1234, 1235]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/settings/users');
      const words = await rowWords(page, 'Users', 'Bua');
      expect(words.match(/No Chat id/g) ?? [], `${width} px: ${words}`).toHaveLength(1);
      await expect(page.getByRole('columnheader', { name: 'Alert channels' })).toBeVisible({
        visible: box(width) >= 916,
      });
      await expectNoSidewaysScroll(page, width);
    }
  });

  test('Overview: a live issue’s owner is said once at every width', async ({ page }) => {
    const incident = await openTestIncident('nok@example.test');
    try {
      const { name } = await siteOf(incident);
      // the Owner column from xl (a 1280 window); below it "Owner Nok" under the reason
      for (const width of [768, 820, 1024, 1279, 1280, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto('/');
        const words = await rowWords(page, 'Live issues', name);
        expect(words.match(/\bNok\b/g) ?? [], `${width} px: ${words}`).toHaveLength(1);
        await expect(page.getByRole('columnheader', { name: 'Owner' })).toBeVisible({
          visible: width >= 1280,
        });
        await expectNoSidewaysScroll(page, width);
      }
    } finally {
      await settleTestIncident(incident);
    }
  });

  test('Overview and Sites: a mute that ends on a later day stays inside Status', async ({ page }) => {
    const incident = await openTestIncident('nok@example.test');
    const { id, name } = await siteOf(incident);
    // a later day at 23:59 Bangkok (16:59 UTC): "Muted · until Sat 19 Dec 23:59", the longest the badge says. A real
    // mute ends tomorrow at the latest; two days on stays a later day whatever the hour the run starts
    const until = new Date(Date.now() + 2 * 86_400_000);
    until.setUTCHours(16, 59, 0, 0);
    await setMutedUntil(id, until);
    try {
      for (const width of [768, 820, 1024, 1279, 1280, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        for (const path of ['/', '/sites']) {
          await page.goto(path);
          const table = path === '/' ? 'Live issues' : 'Sites';
          const row = page
            .getByRole('grid', { name: table })
            .or(page.getByRole('table', { name: table }))
            .getByRole('row')
            .filter({ has: page.getByText(name, { exact: true }) });
          const words = row.getByText(/^Muted · until \w{3} \d{1,2} \w{3} \d{2}:\d{2}$/);
          await expect(words, `${path} at ${width} px`).toBeVisible();
          // the pill's own box (its border and padding), not just the words in it
          const badge = words.locator('xpath=ancestor-or-self::*[contains(@class, "aura-badge")][1]');
          const cell = badge.locator('xpath=ancestor::*[self::td or @role="gridcell" or @role="cell"][1]');
          const [b, c] = await Promise.all([badge.boundingBox(), cell.boundingBox()]);
          expect(b!.x + b!.width, `${path} at ${width} px: the badge inside its cell`).toBeLessThanOrEqual(
            c!.x + c!.width,
          );
          await expectNoSidewaysScroll(page, width);
        }
      }
    } finally {
      await setMutedUntil(id, null);
      await settleTestIncident(incident);
    }
  });

  test('Sign-in & security: the number of devices is said once at every width', async ({ page }) => {
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/settings/security');
      const words = await rowWords(page, 'People and their sign-in', 'Tao');
      const line = /\b\d+ devices?\b/.test(words);
      const column = await page.getByRole('columnheader', { name: 'Devices' }).isVisible();
      expect(column, `the Devices column at ${width} px`).toBe(box(width) >= 766);
      // who is on call: after the name on a wide table, a line of its own on a narrower one — once either way
      const oncall = (await rowWords(page, 'People and their sign-in', 'Arm')).match(/On call/g) ?? [];
      expect(oncall.length, `Arm's on-call words at ${width} px`).toBeLessThanOrEqual(1);
      expect([line, column].filter(Boolean), `${width} px: ${words}`).toHaveLength(1);
      await expect(page.getByRole('button', { name: 'Sign out other devices' })).toBeInViewport({ ratio: 1 });
      await expectNoSidewaysScroll(page, width);
    }
  });
});
