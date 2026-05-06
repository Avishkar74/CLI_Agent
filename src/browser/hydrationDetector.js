export async function detectFramework(page) {
  return page.evaluate(() => {
    if (window.__NEXT_DATA__) return 'nextjs';
    if (window.__nuxt__) return 'nuxt';
    if (document.querySelector('[data-reactroot]')) return 'react';
    if (document.querySelector('[ng-version]')) return 'angular';
    if (document.querySelector('[data-v-]')) return 'vue';
    if (window.Gatsby) return 'gatsby';
    return 'unknown';
  });
}

export async function waitForStability(page, framework = 'unknown') {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  if (framework === 'nextjs') {
    await page.waitForFunction(
      () => window.__NEXT_DATA__?.buildId && window.next?.router?.isReady,
      { timeout: 30000 }
    ).catch(() => {});
  } else if (framework === 'react') {
    await page.waitForFunction(
      () => {
        const root = document.querySelector('[data-reactroot]')?._reactFiber;
        return !root || root.pendingProps === root.memoizedProps;
      },
      { timeout: 30000 }
    ).catch(() => {});
  } else {
    await sleep(2000);
  }

  await page.waitForFunction(
    () => performance.getEntriesByType('paint').some((e) => e.name === 'first-contentful-paint'),
    { timeout: 15000 }
  ).catch(() => {});

  await waitForDOMStability(page, { timeout: 15000, stableMs: 500 });
}

export async function waitForDOMStability(page, { timeout = 15000, stableMs = 500 } = {}) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const startedAt = Date.now();
  let stableStart = null;

  while (Date.now() - startedAt < timeout) {
    const domChanged = await page.evaluate(() => {
      if (!window.__lastChildCount) {
        window.__lastChildCount = document.body.querySelectorAll('*').length;
        return true;
      }
      const current = document.body.querySelectorAll('*').length;
      const changed = current !== window.__lastChildCount;
      window.__lastChildCount = current;
      return changed;
    });

    if (domChanged) {
      stableStart = null;
    } else {
      if (!stableStart) stableStart = Date.now();
      if (Date.now() - stableStart >= stableMs) return;
    }

    await sleep(100);
  }
}
