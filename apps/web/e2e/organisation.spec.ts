import { expect, test, type Page } from '@playwright/test';
import {
  clearWeekly,
  ensurePerson,
  ensureUser,
  localSupabaseEnabled,
  signIn,
} from './support/local-supabase';

// S17 PR 1 (D-069): Settings › Organisation. Local Supabase only. The spec changes the one
// response-hours setting and puts it back, so other specs see the seeded hours.
/** The Tier 2–3 editor's To select (its native select; the panel holds Days, From, To). */
const toField = (page: Page) =>
  page
    .getByRole('heading', { name: 'Tier 2–3 · response hours' })
    .locator('xpath=ancestor::div[contains(@class, "rounded-aura-md")][1]')
    .locator('select.aura-select__native')
    .nth(2);

test.describe('organisation (local Supabase)', () => {
  test.skip(!localSupabaseEnabled, 'needs the local Supabase stack: E2E_LOCAL_SUPABASE=1');

  test('an Admin changes the response hours with a note; the confirm says who it affects (Done-when 1)', async ({
    page,
    context,
    baseURL,
  }, info) => {
    test.skip(info.project.name === 'mobile', 'view only on phones (§22.5)');
    await ensureUser('tao@example.test');
    await signIn(context, baseURL!, 'tao@example.test');
    await page.goto('/settings/organisation');
    await expect(page.getByRole('heading', { name: 'Tier 2–3 · response hours' })).toBeVisible();

    const to = toField(page);
    const was = await to.inputValue();
    const next = was === '17:30' ? '18:00' : '17:30';
    try {
      await to.selectOption(next);
      await expect(page.getByRole('region', { name: 'Unsaved changes' })).toBeVisible();
      await page.getByRole('button', { name: 'Save', exact: true }).click();

      const dialog = page.getByRole('dialog', { name: 'Change response hours?' });
      await expect(dialog.getByText(/^Affects \d+ sites? · \d+ in Tier 2, \d+ in Tier 3$/)).toBeVisible();
      await expect(dialog.getByText('Tier 1 · owner hours')).toBeVisible();
      await dialog.getByRole('button', { name: 'Save and log' }).click();
      await expect(
        dialog.getByText('Add a short note — it goes in the audit log with the change'),
      ).toBeVisible();
      await dialog.getByRole('textbox', { name: /Change note/ }).fill('e2e: response hours');
      await dialog.getByRole('button', { name: 'Save and log' }).click();

      await expect(
        page.getByText(new RegExp(`^Saved — .* 09:00–${next}, in use within a minute\\.$`)),
      ).toBeFocused();
      await expect(page.getByRole('region', { name: 'Unsaved changes' })).toHaveCount(0);
    } finally {
      // Put the seeded hours back.
      await page.goto('/settings/organisation');
      const back = toField(page);
      if ((await back.inputValue()) !== was) {
        await back.selectOption(was);
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: 'Change response hours?' });
        await dialog.getByRole('textbox', { name: /Change note/ }).fill('e2e: put back');
        await dialog.getByRole('button', { name: 'Save and log' }).click();
        await expect(page.getByText(/^Saved — /)).toBeVisible();
      }
    }
  });

  test('an Admin adds, renames and removes a company holiday (PR 3a, §41)', async ({
    page,
    context,
    baseURL,
  }, info) => {
    test.skip(info.project.name === 'mobile', 'view only on phones (§22.5)');
    await ensureUser('tao@example.test');
    await signIn(context, baseURL!, 'tao@example.test');
    await page.goto('/settings/organisation#holidays');
    await expect(page.getByRole('heading', { name: 'Company holidays' })).toBeVisible();

    // A run that stopped half way leaves its "E2E" day: take it out first.
    const leftover = page.getByRole('button', { name: /^Remove E2E /, exact: false });
    while ((await leftover.count()) > 0) {
      await leftover.first().click();
      await page.getByRole('dialog').getByRole('button', { name: 'Remove holiday' }).click();
      await expect(page.getByText(/^Removed .* · logged$/)).toBeFocused();
    }

    // The dialog starts on today; a real holiday today means there's nothing to add.
    await page.getByRole('button', { name: 'Add holiday' }).click();
    const add = page.getByRole('dialog', { name: 'Add a holiday' });
    test.skip(await add.getByText(/ is already /).isVisible(), 'today is already a holiday');
    await add.getByRole('textbox', { name: /Name/ }).fill('E2E outing');
    await add.getByRole('button', { name: 'Add holiday' }).click();
    await expect(page.getByText(/^Added .* “E2E outing” · logged · /)).toBeFocused();

    await page.getByRole('button', { name: /^Rename E2E outing, / }).click();
    const rename = page.getByRole('dialog', { name: 'Rename holiday' });
    await rename.getByRole('textbox', { name: /Name/ }).fill('E2E outing — Hua Hin');
    await rename.getByRole('button', { name: 'Save name' }).click();
    await expect(page.getByText(/^Renamed .* to “E2E outing — Hua Hin” · logged$/)).toBeFocused();

    await page.getByRole('button', { name: /^Remove E2E outing — Hua Hin, / }).click();
    const remove = page.getByRole('dialog', { name: 'Remove “E2E outing — Hua Hin”?' });
    await expect(remove.getByText(/becomes a working day\.|stays a day off\./)).toBeVisible();
    await remove.getByRole('button', { name: 'Remove holiday' }).click();
    await expect(
      page.getByText(/^Removed .* · (it’s a working day now|it stays a day off) · logged$/),
    ).toBeFocused();
    await expect(page.getByRole('button', { name: /^Remove E2E / })).toHaveCount(0);
  });

  test('an Admin checks, adds and removes a shared forbidden phrase with a note (PR 3c, §41)', async ({
    page,
    context,
    baseURL,
  }, info) => {
    test.skip(info.project.name === 'mobile', 'view only on phones (§22.5)');
    await ensureUser('tao@example.test');
    await signIn(context, baseURL!, 'tao@example.test');
    await page.goto('/settings/organisation#forbidden');
    await expect(page.getByRole('heading', { name: 'Shared forbidden words' })).toBeVisible();

    // A run that stopped half way leaves its phrase: take it out first. The group stays open after a
    // change, so it is opened only while closed.
    const toggle = page.getByRole('button', { name: /^(Show|Hide) \d+ phrases? in Gambling · English$/ });
    const openGroup = async () => {
      if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    };
    await openGroup();
    const leftover = page.getByRole('button', { name: /^Remove e2e slot vip room / });
    while ((await leftover.count()) > 0) {
      await leftover.first().click();
      const dialog = page.getByRole('alertdialog');
      await dialog.getByRole('textbox', { name: /Change note/ }).fill('E2E clean-up');
      await dialog.getByRole('button', { name: 'Remove and log' }).click();
      await expect(page.getByText(/^Removed “e2e slot vip room” /)).toBeFocused();
      await openGroup();
    }

    await page.getByRole('button', { name: 'Add phrase' }).click();
    const add = page.getByRole('dialog', { name: 'Add a forbidden phrase' });
    await add.locator('select.aura-select__native').selectOption({ label: 'Gambling · English' });
    const field = add.getByRole('textbox', { name: /Phrase/ });
    await field.fill('slot');
    await expect(add.getByText(/a single short word is refused/)).toBeVisible();
    await field.fill('e2e slot vip room');
    await add.getByRole('button', { name: 'Check phrase' }).click();
    await expect(add.getByText(/^(Not found on|No site has a clean fetch yet)/)).toBeVisible();
    await add.getByRole('textbox', { name: /Change note/ }).fill('E2E check');
    await add.getByRole('button', { name: 'Add and log' }).click();
    await expect(page.getByText(/^Added “e2e slot vip room” to Gambling · English · logged/)).toBeFocused();

    await openGroup();
    await page.getByRole('button', { name: 'Remove e2e slot vip room from Gambling · English' }).click();
    const remove = page.getByRole('alertdialog', { name: 'Remove “e2e slot vip room”?' });
    await remove.getByRole('textbox', { name: /Change note/ }).fill('E2E clean-up');
    await remove.getByRole('button', { name: 'Remove and log' }).click();
    await expect(
      page.getByText(/^Removed “e2e slot vip room” from Gambling · English · logged/),
    ).toBeFocused();
  });

  test('an Admin adds and removes a person on the weekly summary email with a note (D-080)', async ({
    page,
    context,
    baseURL,
  }, info) => {
    test.skip(info.project.name === 'mobile', 'view only on phones');
    await ensureUser('tao@example.test');
    const viewer = await ensurePerson('e2e-weekly@example.test', 'viewer');
    await clearWeekly(viewer.id);
    await signIn(context, baseURL!, 'tao@example.test');
    await page.goto('/settings/organisation#weekly');
    const list = page.getByRole('list', { name: 'Weekly summary email recipients' });
    await expect(list).toBeVisible();

    await page.getByRole('button', { name: 'Add person' }).click();
    const add = page.getByRole('dialog', { name: 'Add to the weekly summary email' });
    await add.locator('select.aura-select__native').selectOption({ label: `${viewer.name} · Viewer` });
    await add.getByRole('textbox', { name: /Change note/ }).fill('e2e: weekly');
    await add.getByRole('button', { name: 'Add person' }).click();
    await expect(page.getByText(`Added ${viewer.name} · logged`, { exact: false })).toBeFocused();
    const row = list.getByRole('listitem').filter({ hasText: viewer.name });
    await expect(row.getByText('To · Added by an Admin')).toBeVisible();
    await page.locator('#weekly').screenshot({ path: info.outputPath('weekly-section.png') });

    await page.getByRole('button', { name: `Remove ${viewer.name} from the weekly summary email` }).click();
    const remove = page.getByRole('dialog', { name: `Remove ${viewer.name}?` });
    await remove.getByRole('textbox', { name: /Change note/ }).fill('E2E clean-up');
    await remove.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(page.getByText(`Removed ${viewer.name} · logged`, { exact: false })).toBeFocused();
    await expect(row).toHaveCount(0);
  });

  test('on a phone it is view only', async ({ page, context, baseURL }, info) => {
    test.skip(info.project.name !== 'mobile', 'phone view');
    await ensureUser('tao@example.test');
    await signIn(context, baseURL!, 'tao@example.test');
    await page.goto('/settings/organisation');
    await expect(page.getByText('View only on phones.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
    // Holidays are listed without their buttons (§41 item 7).
    await expect(page.getByRole('heading', { name: 'Company holidays' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add holiday' })).toBeHidden();
    // Phrases: groups with a count, a tap opens one read-only.
    await expect(page.getByRole('button', { name: 'Add phrase' })).toBeHidden();
    await page.getByRole('button', { name: /^Show \d+ phrases in Pharma$/ }).click();
    await expect(
      page.getByRole('list', { name: 'Pharma phrases' }).getByText('buy viagra').first(),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: /^Remove buy viagra/ })).toBeHidden();
    await expect(
      page.getByText('Holidays and phrases change on a larger screen.', { exact: false }),
    ).toBeVisible();
    // The Settings pages are a select on a phone (§35.1).
    await page.locator('select.aura-select__native').first().selectOption({ label: 'Users & roles' });
    await expect(page).toHaveURL(/\/settings\/users$/);
  });
});
