import { expect, test, type Page, type Route } from '@playwright/test';
import { ensureUser, localSupabaseEnabled, signIn } from './support/local-supabase';

const ADMIN = 'tao@example.test';

/**
 * Next loads a linked page's loading state ahead of the click. When that request is still under way at
 * the click and then fails (a phone losing its signal, a 5xx), the page's own answer must still show:
 * Next 16.5.0–16.5.3 leave the page blank until a reload (vercel/next.js#103027).
 */
test.describe('a link whose prefetch fails (local Supabase)', () => {
  test.skip(!localSupabaseEnabled, 'needs the local Supabase stack: E2E_LOCAL_SUPABASE=1');

  /** Holds the prefetch and the navigation to /incidents, so a test decides which answers first. */
  async function holdIncidents(page: Page) {
    const held = { prefetch: [] as Route[], navigation: [] as Route[] };
    await page.route(
      (url) => url.pathname === '/incidents',
      async (route) => {
        const headers = route.request().headers();
        if (headers['next-router-segment-prefetch']) return route.continue();
        if (headers['next-router-prefetch']) held.prefetch.push(route);
        else if (headers['rsc']) held.navigation.push(route);
        else await route.continue();
      },
    );
    return held;
  }

  const FAILURES = {
    'loses the network': (route: Route) => route.abort('failed'),
    'answers 500': (route: Route) => route.fulfill({ status: 500, body: '' }),
    'arrives (control)': (route: Route) => route.continue(),
  };

  for (const [name, settle] of Object.entries(FAILURES)) {
    for (const order of ['before', 'after'] as const) {
      test(`the page shows when the prefetch ${name}, ${order} the page answers`, async ({
        page,
        context,
        baseURL,
      }) => {
        await ensureUser(ADMIN);
        await signIn(context, baseURL!, ADMIN);
        const held = await holdIncidents(page);
        await page.goto('/sites');
        await expect.poll(() => held.prefetch.length, { message: 'a prefetch to hold' }).toBeGreaterThan(0);

        await page
          .getByRole('navigation')
          .getByRole('link', { name: /^Incidents/ })
          .locator('visible=true')
          .first()
          .click();
        await expect.poll(() => held.navigation.length, { message: 'the navigation' }).toBeGreaterThan(0);

        const answer = async () => {
          const done = page.waitForEvent(
            'requestfinished',
            (request) => request === held.navigation[0]!.request(),
          );
          await held.navigation[0]!.continue();
          await done;
        };
        const settlePrefetch = () => Promise.all(held.prefetch.map(settle));
        if (order === 'before') {
          await settlePrefetch();
          await answer();
        } else {
          await answer();
          await settlePrefetch();
        }

        await expect(page).toHaveURL(/\/incidents$/);
        await expect(page.getByRole('heading', { level: 1, name: 'Incidents' })).toBeAttached();
      });
    }
  }
});
