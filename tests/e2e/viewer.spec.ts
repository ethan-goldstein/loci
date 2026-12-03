import { expect, test } from '@playwright/test';

const stage = '#stage';

async function ready(page: import('@playwright/test').Page): Promise<void> {
  await page.goto('/?debug');
  await expect(page.locator(stage)).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
}

test('draws one particle per chunk and the simulation moves them', async ({ page }) => {
  test.slow(); // the first load on a software renderer is the slowest thing in the suite
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
  await ready(page);
  await expect(page.locator(stage)).toHaveAttribute('data-particles', '6000');
  await expect(page.locator('#demo-badge')).toBeVisible();
  await expect(page.locator('#summary')).toContainText('6,000 chunks');
  await expect(page.locator('#fatal')).toBeHidden();

  // Positions read back from the GPU must change while the layout settles. The page reports its
  // frame count and a sample of positions every 40 frames, and a software renderer on a shared
  // CI machine can manage only two or three frames a second, so these waits are generous.
  await expect.poll(async () => Number(await page.locator(stage).getAttribute('data-frame')), { timeout: 60_000 }).toBeGreaterThanOrEqual(40);
  const first = await page.locator(stage).getAttribute('data-sample');
  await expect.poll(async () => page.locator(stage).getAttribute('data-sample'), { timeout: 60_000 }).not.toBe(first);
  const sample = (await page.locator(stage).getAttribute('data-sample'))!.split(',').map(Number);
  expect(sample.every(Number.isFinite)).toBe(true);
  expect(errors).toEqual([]);
});

test('search returns on-topic results and draws the path the index took', async ({ page }) => {
  await ready(page);
  await page.locator('#q').fill('sourdough starter hydration');
  await page.locator('#q').press('Enter');
  await expect(page.locator('#results')).toBeVisible();
  await expect(page.locator('#results-list li')).toHaveCount(12);
  await expect(page.locator('#results-stats')).toContainText('graph search visited');
  // Every result should come from the topic the query words belong to.
  const metas = await page.locator('#results-list .hit-meta').allTextContents();
  expect(metas.filter((m) => m.includes('kitchen')).length).toBeGreaterThanOrEqual(11);
  await expect(page.locator(stage)).toHaveAttribute('data-hits', '12');
  expect(Number(await page.locator(stage).getAttribute('data-trace-steps'))).toBeGreaterThan(10);

  // Keyword-only mode works without the vector index.
  await page.locator('#search-modes button[data-mode="bm25"]').click();
  await expect(page.locator('#results-stats')).not.toContainText('graph search');
  await expect(page.locator('#results-list li')).toHaveCount(12);

  // Opening a result shows its text and its neighbours in the index.
  await page.locator('#results-list li button').first().click();
  await expect(page.locator('#detail')).toBeVisible();
  await expect(page.locator('#detail-meta')).toContainText('kitchen');
  await expect(page.locator('#detail-neighbours li')).not.toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(page.locator('#results')).toBeHidden();
  await expect(page.locator('#detail')).toBeHidden();
});

test('the time scrubber hides later chunks and project focus works', async ({ page }) => {
  await ready(page);
  await page.locator('#scrub').fill('250');
  await expect(page.locator(stage)).toHaveAttribute('data-reveal', '0.250');
  await expect(page.locator('#scrub-date')).not.toHaveText('');
  const early = await page.locator('#scrub-date').textContent();
  await page.locator('#scrub').fill('1000');
  await expect(page.locator('#scrub-date')).not.toHaveText(early ?? '');

  const firstProject = page.locator('#legend button').first();
  await firstProject.click();
  await expect(firstProject).toHaveAttribute('aria-pressed', 'true');
  await firstProject.click();
  await expect(firstProject).toHaveAttribute('aria-pressed', 'false');
});

test('view options: labels, colour modes, dust, glow and depth', async ({ page }) => {
  await ready(page);
  const canvas = page.locator(stage);

  // Denser field: more dust points than chunks, and region labels drawn from topic words.
  expect(Number(await canvas.getAttribute('data-dust-count'))).toBeGreaterThan(6000);
  expect(Number(await canvas.getAttribute('data-label-count'))).toBeGreaterThanOrEqual(4);
  await expect.poll(async () => page.locator('.cluster-label').evaluateAll((els) => els.filter((e) => Number(getComputedStyle(e).opacity) > 0.2).length), { timeout: 20_000 }).toBeGreaterThan(0);
  const words = (await page.locator('.cluster-label').allTextContents()).join(' ').toLowerCase();
  expect(/sourdough|tokenizer|satellite|tomato|socket|chord|orbit|grammar|compost|latency|melody|hydration/.test(words)).toBe(true);

  await page.locator('#toggle-labels').click();
  await expect(page.locator('#labels')).toBeHidden();
  await expect(page.locator('#toggle-labels')).toHaveAttribute('aria-pressed', 'false');
  for (const name of ['dust', 'glow', 'depth']) {
    await page.locator(`#toggle-${name}`).click();
    await expect(canvas).toHaveAttribute(`data-${name}`, '0');
  }

  // Colour modes change the field, the key and the chart together.
  await page.locator('#color-modes button[data-color="time"]').click();
  await expect(canvas).toHaveAttribute('data-color', 'time');
  await expect(page.locator('#mode-key .ramp')).toBeVisible();
  await page.locator('#color-modes button[data-color="speaker"]').click();
  await expect(page.locator('#mode-key')).toContainText('assistant');
  await expect(page.locator('#activity-table th[scope="col"]')).toHaveText(['Period', 'You', 'Assistant', 'Total']);

  // The choices are remembered for this viewer.
  await page.reload();
  await expect(canvas).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-color', 'speaker');
  await expect(canvas).toHaveAttribute('data-glow', '0');
  await expect(page.locator('#labels')).toBeHidden();
  await expect(page.locator('#color-modes button[data-color="speaker"]')).toHaveAttribute('aria-checked', 'true');
});

test('colour by certainty: only on a sorted history, a lighter blue for proven, a darker one for less sure, grey for none', async ({ page }) => {
  test.slow(); // four page loads on a software renderer
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await ready(page);
  const canvas = page.locator(stage);
  const certainty = page.locator('#color-modes button[data-color="certainty"]');
  // The demo was never sorted, so there is nothing to colour by: the button is not offered, and a link cannot ask for it.
  await expect(certainty).toBeHidden();
  await expect(page.locator('#color-modes button:visible')).toHaveCount(3);
  await page.evaluate(() => {
    location.hash = '#color=certainty&t=900';
  });
  await expect(canvas).toHaveAttribute('data-reveal', '0.900');
  await expect(canvas).toHaveAttribute('data-color', 'project');

  // A sorted history: the same demo, with a way of being placed made up for every chunk. The
  // page is told the two things a sorted store tells it: the counts, and a code per chunk.
  const pattern = [1, 1, 1, 1, 2, 2, 3, 3, 4, 0];
  await page.route('**/api/manifest', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), placed: [600, 2400, 1200, 1200, 600] } });
  });
  await page.route('**/api/buffers/placed', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: Buffer.from(Uint8Array.from({ length: 6000 }, (_, i) => pattern[i % 10]!)) });
  });
  await page.goto('/?debug');
  await expect(canvas).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(certainty).toBeVisible();
  // Four ways to colour: two rows of two.
  const at = await page.locator('#color-modes button').evaluateAll((els) => els.map((e) => ({ left: Math.round(e.getBoundingClientRect().left), top: Math.round(e.getBoundingClientRect().top) })));
  expect(at).toHaveLength(4);
  expect(at[1]!.top).toBe(at[0]!.top);
  expect(at[3]!.top).toBe(at[2]!.top);
  expect(at[2]!.top).toBeGreaterThan(at[0]!.top);
  expect(at[2]!.left).toBe(at[0]!.left);

  // The field, the key and the chart change together.
  await certainty.click();
  await expect(canvas).toHaveAttribute('data-color', 'certainty');
  await expect(certainty).toHaveAttribute('aria-checked', 'true');
  // Three colours, surest first. The one that stands for several ways of being placed says how many came by each.
  await expect(page.locator('#mode-key .key-item')).toHaveText(['proven2,400', 'less sure3,000shared 1,200 · follows 1,200 · as started 600', 'unsorted600']);
  await expect(page.locator('#mode-key .key-item').first()).toHaveAttribute('title', /files it worked on/);
  await expect(page.locator('#mode-key .key-item').nth(1)).toHaveAttribute('title', /Shared: .*Follows: .*As started: /);
  await expect(page.locator('#mode-key')).toContainText('Lighter blue is proven');
  await expect(page.locator('#activity-table th[scope="col"]')).toHaveText(['Period', 'Proven', 'Less sure', 'Unsorted', 'Total']);
  // Each point takes the colour of the way it was placed: the lighter blue, the darker blue, grey.
  const colours = await page.evaluate(() => {
    const { cloud } = (window as unknown as { __loci: { cloud: { colorOf: (particle: number, mode: string) => number[] } } }).__loci;
    const hex = (rgb: number[]) => `#${rgb.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')}`;
    return [0, 4, 6, 8, 9].map((particle) => hex(cloud.colorOf(particle, 'certainty')));
  });
  expect(colours).toEqual(['#6da7ec', '#256abf', '#256abf', '#256abf', '#898781']);
  // A project's swatch means nothing while colour says something else.
  expect(await page.locator('#legend .dot').first().evaluate((e) => getComputedStyle(e).backgroundColor)).toBe('rgba(0, 0, 0, 0)');

  // It goes into the address like any other colouring, and is remembered.
  await expect.poll(() => page.evaluate(() => location.hash), { timeout: 20_000 }).toBe('#view=map&color=certainty');
  await page.reload();
  await expect(canvas).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-color', 'certainty');

  // The same viewer on a history that was never sorted falls back, without forgetting the choice.
  await page.unroute('**/api/manifest');
  await page.unroute('**/api/buffers/placed');
  await page.goto('/?debug');
  await expect(canvas).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-color', 'project');
  await expect(certainty).toBeHidden();
  await expect(page.locator('#color-modes button[data-color="project"]')).toHaveAttribute('aria-checked', 'true');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('loci.view') ?? '{}').color)).toBe('certainty');
  expect(errors).toEqual([]);
});

/** Where the particles are, read from the page's own copy of the GPU state. Numbers only. */
async function spread(page: import('@playwright/test').Page): Promise<{ maxX: number; maxY: number; maxZ: number; firstX: number; lastX: number }> {
  return page.evaluate(() => {
    const { cloud } = (window as unknown as { __loci: { cloud: { n: number; positions: Float32Array } } }).__loci;
    const p = cloud.positions;
    let maxX = 0;
    let maxY = 0;
    let maxZ = 0;
    for (let i = 0; i < cloud.n; i++) {
      maxX = Math.max(maxX, Math.abs(p[i * 4]!));
      maxY = Math.max(maxY, Math.abs(p[i * 4 + 1]!));
      maxZ = Math.max(maxZ, Math.abs(p[i * 4 + 2]!));
    }
    return { maxX, maxY, maxZ, firstX: p[0]!, lastX: p[(cloud.n - 1) * 4]! };
  });
}

const tab = (name: string) => `#arrange-modes button[data-arrange="${name}"]`;

test('arrange by: the same particles glide into a timeline and back', async ({ page }) => {
  test.slow(); // two glides and two page loads on a software renderer
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await ready(page);
  const canvas = page.locator(stage);
  await expect(canvas).toHaveAttribute('data-arrange', 'map');
  await expect(page.locator(tab('map'))).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#arrange-note')).toContainText('meaning');

  await page.locator(tab('timeline')).click();
  await expect(canvas).toHaveAttribute('data-arrange', 'timeline');
  await expect(page.locator(tab('timeline'))).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator(tab('map'))).toHaveAttribute('aria-checked', 'false');
  await expect(page.locator('#arrange-note')).toContainText('each bar is a week');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  // Region names describe the map, so they leave with it.
  await expect(page.locator('#labels')).toBeHidden();

  // Every particle is now flat, inside the box the page reports, and time runs left to right.
  const [halfW, halfH] = (await canvas.getAttribute('data-extent'))!.split(',').map(Number) as [number, number];
  const flat = await spread(page);
  expect(flat.maxZ).toBeLessThan(1e-3);
  expect(flat.maxX).toBeLessThanOrEqual(halfW + 1e-3);
  expect(flat.maxY).toBeLessThanOrEqual(halfH + 1e-3);
  expect(flat.maxX).toBeGreaterThan(halfW * 0.8);
  expect(flat.firstX).toBeLessThan(flat.lastX);

  // The timeline brings its own marks: a name for each of the six lanes, and dates along the bottom.
  const names = page.locator('#marks button.mark-name');
  await expect(names).toHaveCount(6);
  expect(Number(await canvas.getAttribute('data-marks'))).toBeGreaterThan(8);
  await expect.poll(async () => page.locator('#marks .mark').evaluateAll((els) => els.filter((e) => Number(getComputedStyle(e).opacity) > 0.5).length), { timeout: 20_000 }).toBeGreaterThan(8);
  expect((await page.locator('#marks .mark-tick').allTextContents()).join(' ')).toMatch(/2026/);
  // A lane's name is its project: clicking it is the legend's click, and clicking again undoes it.
  await names.first().click();
  await expect(names.first()).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#legend button').first()).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#legend button').first().click();
  await expect(names.first()).toHaveAttribute('aria-pressed', 'false');

  // Search still works on the rearranged particles.
  await page.locator('#q').fill('satellite orbit');
  await page.locator('#q').press('Enter');
  await expect(page.locator('#results-list li')).toHaveCount(12);
  // A digit typed into the search box is text, not a shortcut.
  await page.locator('#q').press('1');
  await expect(page.locator('#q')).toHaveValue('satellite orbit1');
  await expect(canvas).toHaveAttribute('data-arrange', 'timeline');
  await page.keyboard.press('Escape');

  // The key 1 goes back to the map, which has depth again.
  await page.keyboard.press('1');
  await expect(canvas).toHaveAttribute('data-arrange', 'map');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  await expect(page.locator('#labels')).toBeVisible();
  await expect(page.locator('#marks .mark')).toHaveCount(0);
  expect((await spread(page)).maxZ).toBeGreaterThan(0.05);

  // The choice is remembered, and the address can ask for another without changing what is remembered.
  await page.keyboard.press('2');
  await expect(canvas).toHaveAttribute('data-arrange', 'timeline');
  await page.reload();
  await expect(canvas).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-arrange', 'timeline');
  await expect(page.locator(tab('timeline'))).toHaveAttribute('aria-checked', 'true');
  await page.goto('/?debug#view=map');
  await page.reload();
  await expect(canvas).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-arrange', 'map');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('loci.view') ?? '{}').arrange)).toBe('timeline');
  // A name the viewer does not know is ignored.
  await page.goto('/?debug#view=%3Cscript%3E');
  await page.reload();
  await expect(canvas).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-arrange', 'timeline');
  expect(errors).toEqual([]);
});

test('arrange by: reduced motion jumps instead of gliding, and the tour borrows the map', async ({ page }) => {
  test.slow();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await ready(page);
  const canvas = page.locator(stage);
  await page.locator(tab('timeline')).click();
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 30_000 });
  expect((await spread(page)).maxZ).toBeLessThan(1e-3);

  // The tour explains the map: it switches to it, hides the tabs, and gives the timeline back.
  await page.locator('#tour-open').click();
  await expect(page.locator('#tour')).toBeVisible();
  await expect(canvas).toHaveAttribute('data-arrange', 'map');
  await expect(page.locator('#arrange')).toBeHidden();
  await page.keyboard.press('2'); // not a shortcut while touring
  await expect(canvas).toHaveAttribute('data-arrange', 'map');
  await page.keyboard.press('Escape');
  await expect(page.locator('#tour')).toBeHidden();
  await expect(canvas).toHaveAttribute('data-arrange', 'timeline');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 30_000 });
  expect((await spread(page)).maxZ).toBeLessThan(1e-3);
  // Borrowing the map did not change what is remembered.
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('loci.view') ?? '{}').arrange)).toBe('timeline');
});

test('arrange by: each project becomes an island of its own', async ({ page }) => {
  test.slow(); // a glide and two page loads on a software renderer
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await ready(page);
  const canvas = page.locator(stage);
  await page.keyboard.press('3');
  await expect(canvas).toHaveAttribute('data-arrange', 'projects');
  await expect(page.locator(tab('projects'))).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#arrange-note')).toContainText('island');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  await expect(page.locator('#labels')).toBeHidden();

  // Every particle has arrived where the arrangement put it, and the islands keep to themselves.
  const seen = await page.evaluate(() => {
    type Hook = { cloud: { n: number; positions: Float32Array }; meta: ArrayLike<number>; view: () => { shape: { targets: Float32Array } | null } };
    const { cloud, meta, view } = (window as unknown as { __loci: Hook }).__loci;
    const targets = view().shape!.targets;
    const p = cloud.positions;
    let off = 0;
    let depth = 0;
    const sum = new Map<number, { x: number; y: number; n: number; r: number }>();
    for (let i = 0; i < cloud.n; i++) {
      for (let k = 0; k < 3; k++) off = Math.max(off, Math.abs(p[i * 4 + k]! - targets[i * 3 + k]!));
      depth = Math.max(depth, Math.abs(p[i * 4 + 2]!));
      const s = sum.get(meta[i * 3 + 1]!) ?? { x: 0, y: 0, n: 0, r: 0 };
      s.x += p[i * 4]!;
      s.y += p[i * 4 + 1]!;
      s.n++;
      sum.set(meta[i * 3 + 1]!, s);
    }
    for (const s of sum.values()) {
      s.x /= s.n;
      s.y /= s.n;
    }
    // How far the typical chunk of a project is from that project's middle.
    for (let i = 0; i < cloud.n; i++) {
      const s = sum.get(meta[i * 3 + 1]!)!;
      s.r += (p[i * 4]! - s.x) ** 2 + (p[i * 4 + 1]! - s.y) ** 2;
    }
    const islands = [...sum.values()].map((s) => ({ x: s.x, y: s.y, n: s.n, r: Math.sqrt(s.r / s.n) }));
    let nearest = Infinity;
    for (let a = 0; a < islands.length; a++) for (let b = 0; b < a; b++) nearest = Math.min(nearest, Math.hypot(islands[a]!.x - islands[b]!.x, islands[a]!.y - islands[b]!.y) / (islands[a]!.r + islands[b]!.r));
    return { off, depth, count: islands.length, nearest };
  });
  expect(seen.off).toBeLessThan(1e-3);
  expect(seen.count).toBe(6);
  // Two islands' middles are further apart than their chunks reach: nothing is mixed.
  expect(seen.nearest).toBeGreaterThan(1.5);
  // Unlike the timeline this is still a cloud with some depth, inside the box the page reports.
  expect(seen.depth).toBeGreaterThan(0.01);
  const [halfW, halfH] = (await canvas.getAttribute('data-extent'))!.split(',').map(Number) as [number, number];
  const box = await spread(page);
  expect(box.maxX).toBeLessThanOrEqual(halfW + 1e-3);
  expect(box.maxY).toBeLessThanOrEqual(halfH + 1e-3);

  // One name per island, with its count, matching the legend. Text only.
  const names = page.locator('#marks button.mark-name');
  await expect(names).toHaveCount(6);
  await expect.poll(async () => names.evaluateAll((els) => els.filter((e) => Number(getComputedStyle(e).opacity) > 0.5).length), { timeout: 20_000 }).toBe(6);
  await expect(names.first()).toHaveText(/^garden\s*1,065$/);
  await expect(page.locator('#marks .mark-note')).toHaveCount(6);
  expect(await page.locator('#marks').evaluate((el) => el.querySelectorAll('*:not(button):not(span)').length)).toBe(0);
  // A name is its project: clicking it shows that island alone.
  await names.nth(1).click();
  await expect(names.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#legend button').nth(1)).toHaveAttribute('aria-pressed', 'true');
  await names.nth(1).click();
  await expect(page.locator('#legend button').nth(1)).toHaveAttribute('aria-pressed', 'false');

  // Remembered across a reload, and the address can ask for it.
  await page.reload();
  await expect(canvas).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-arrange', 'projects');
  await page.keyboard.press('1');
  await expect(canvas).toHaveAttribute('data-arrange', 'map');
  await page.goto('/?debug#view=projects');
  await page.reload();
  await expect(canvas).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-arrange', 'projects');
  await expect(names).toHaveCount(6);
  expect(errors).toEqual([]);
});

test('arrange by: each conversation becomes a disc, in the order they began', async ({ page }) => {
  test.slow(); // a glide and a page load on a software renderer
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await ready(page);
  const canvas = page.locator(stage);
  await page.locator(tab('sessions')).click();
  await expect(canvas).toHaveAttribute('data-arrange', 'sessions');
  await expect(page.locator(tab('sessions'))).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#arrange-note')).toContainText('378 conversations');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });

  // Flat, inside the box, and every particle where the arrangement put it.
  const [halfW, halfH] = (await canvas.getAttribute('data-extent'))!.split(',').map(Number) as [number, number];
  const flat = await spread(page);
  expect(flat.maxZ).toBeLessThan(1e-3);
  expect(flat.maxX).toBeLessThanOrEqual(halfW + 1e-3);
  expect(flat.maxY).toBeLessThanOrEqual(halfH + 1e-3);
  // The first conversation is top left and the last one is on the bottom row.
  const ends = await page.evaluate(() => {
    const { cloud } = (window as unknown as { __loci: { cloud: { n: number; positions: Float32Array } } }).__loci;
    const p = cloud.positions;
    let lowest = Infinity;
    let highest = -Infinity;
    for (let i = 0; i < cloud.n; i++) {
      lowest = Math.min(lowest, p[i * 4 + 1]!);
      highest = Math.max(highest, p[i * 4 + 1]!);
    }
    return { firstX: p[0]!, firstY: p[1]!, lastY: p[(cloud.n - 1) * 4 + 1]!, lowest, highest };
  });
  expect(ends.firstX).toBeLessThan(0);
  expect(ends.highest - ends.firstY).toBeLessThan((ends.highest - ends.lowest) * 0.1);
  expect(ends.lastY - ends.lowest).toBeLessThan((ends.highest - ends.lowest) * 0.1);

  // Rows are dated, the year named once. Dates are text, not buttons: a row is not a project.
  const dates = page.locator('#marks .mark-tick');
  expect(await dates.count()).toBeGreaterThan(5);
  await expect(dates.first()).toHaveText(/^Jan \d+, 2026$/);
  expect((await dates.allTextContents()).filter((t) => /\d{4}/.test(t))).toHaveLength(1);
  await expect(page.locator('#marks button')).toHaveCount(0);
  await expect.poll(async () => dates.evaluateAll((els) => els.filter((e) => Number(getComputedStyle(e).opacity) > 0.5).length), { timeout: 20_000 }).toBeGreaterThan(5);

  // A chunk can still be found and opened here.
  await page.locator('#q').fill('sourdough starter');
  await page.locator('#q').press('Enter');
  await expect(page.locator('#results-list li')).toHaveCount(12);
  await page.keyboard.press('Escape');

  // Remembered, and the key 4 is its shortcut.
  await page.keyboard.press('1');
  await expect(canvas).toHaveAttribute('data-arrange', 'map');
  await page.keyboard.press('4');
  await expect(canvas).toHaveAttribute('data-arrange', 'sessions');
  await page.reload();
  await expect(canvas).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-arrange', 'sessions');
  expect(errors).toEqual([]);
});

test('arrange by: a 24-hour dial, the time of day round it and the date outward', async ({ page }) => {
  test.slow(); // a glide and a page load on a software renderer
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await ready(page);
  const canvas = page.locator(stage);
  await page.keyboard.press('6');
  await expect(canvas).toHaveAttribute('data-arrange', 'clock');
  await expect(page.locator(tab('clock'))).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#arrange-note')).toContainText('24-hour dial');
  // The demo store is read by Greenwich's clock, so the dial is the same on every machine.
  await expect(page.locator('#arrange-note')).toContainText('in UTC');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  await expect(page.locator('#labels')).toBeHidden();

  // Flat, round, and inside the box.
  const [halfW, halfH] = (await canvas.getAttribute('data-extent'))!.split(',').map(Number) as [number, number];
  expect(halfW).toBe(halfH);
  const flat = await spread(page);
  expect(flat.maxZ).toBeLessThan(1e-3);
  expect(flat.maxX).toBeLessThanOrEqual(halfW + 1e-3);
  expect(flat.maxY).toBeLessThanOrEqual(halfH + 1e-3);

  // Every particle sits at its own time of day, give or take the room a busy hour needs, and
  // the oldest are nearer the centre than the newest.
  const dial = await page.evaluate(() => {
    const { cloud, meta } = (window as unknown as { __loci: { cloud: { n: number; positions: Float32Array }; meta: ArrayLike<number> } }).__loci;
    const p = cloud.positions;
    const late: number[] = [];
    const radius = (i: number) => Math.hypot(p[i * 4]!, p[i * 4 + 1]!);
    let early = 0;
    let recent = 0;
    const tenth = Math.floor(cloud.n / 10);
    for (let i = 0; i < cloud.n; i++) {
      const shown = (((Math.atan2(p[i * 4]!, p[i * 4 + 1]!) / (2 * Math.PI)) * 24) % 24 + 24) % 24;
      const said = (meta[i * 3]! % 86400) / 3600;
      late.push(Math.min(Math.abs(shown - said), 24 - Math.abs(shown - said)));
      if (i < tenth) early += radius(i) / tenth;
      if (i >= cloud.n - tenth) recent += radius(i) / tenth;
    }
    late.sort((a, b) => a - b);
    return { median: late[late.length >> 1]!, worst: late[late.length - 1]!, early, recent };
  });
  expect(dial.median).toBeLessThan(0.15);
  expect(dial.worst).toBeLessThan(1.5);
  expect(dial.recent).toBeGreaterThan(dial.early * 1.5);

  // The quarters of the day and the months are text, not buttons: nothing here stands for a project.
  const ticks = page.locator('#marks .mark-tick');
  for (const hour of ['0h', '6h', '12h', '18h']) await expect(ticks.filter({ hasText: new RegExp(`^${hour}$`) })).toHaveCount(1);
  expect(await ticks.count()).toBeGreaterThan(6);
  await expect(page.locator('#marks button')).toHaveCount(0);

  // A chunk can still be found and opened here.
  await page.locator('#q').fill('sourdough starter');
  await page.locator('#q').press('Enter');
  await expect(page.locator('#results-list li')).toHaveCount(12);
  await page.keyboard.press('Escape');

  // Remembered, and it can be asked for in the address.
  await page.reload();
  await expect(canvas).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-arrange', 'clock');
  await page.keyboard.press('1');
  await expect(canvas).toHaveAttribute('data-arrange', 'map');
  await page.goto('/?debug#view=clock');
  await page.reload();
  await expect(canvas).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-arrange', 'clock');
  expect(errors).toEqual([]);
});

test('arrange by: strata, the map laid flat with the date rising through it', async ({ page }) => {
  test.slow(); // a glide and two page loads on a software renderer
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await ready(page);
  const canvas = page.locator(stage);
  await page.keyboard.press('7');
  await expect(canvas).toHaveAttribute('data-arrange', 'strata');
  await expect(page.locator(tab('strata'))).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#arrange-note')).toContainText('laid flat');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  await expect(page.locator('#labels')).toBeHidden();

  // It says how deep it is, and it is at least as tall as it is wide.
  const [halfW, halfH, halfD] = (await canvas.getAttribute('data-extent'))!.split(',').map(Number) as [number, number, number];
  expect(halfD).toBe(halfW);
  expect(halfH).toBeGreaterThanOrEqual(halfW);

  type Hook = { cloud: { n: number; positions: Float32Array }; rig: { phi: number }; view: () => { shape: { targets: Float32Array } | null } };
  const seen = await page.evaluate(() => {
    const { cloud, rig, view } = (window as unknown as { __loci: Hook }).__loci;
    const targets = view().shape!.targets;
    const p = cloud.positions;
    let off = 0;
    let deep = 0;
    let wide = 0;
    let rising = true;
    for (let i = 0; i < cloud.n; i++) {
      for (let k = 0; k < 3; k++) off = Math.max(off, Math.abs(p[i * 4 + k]! - targets[i * 3 + k]!));
      deep = Math.max(deep, Math.abs(p[i * 4 + 2]!));
      wide = Math.max(wide, Math.abs(p[i * 4]!));
      if (i > 0 && targets[i * 3 + 1]! < targets[(i - 1) * 3 + 1]!) rising = false;
    }
    return { off, deep, wide, rising, floor: p[1]!, top: p[(cloud.n - 1) * 4 + 1]!, phi: rig.phi };
  });
  // Every particle is where the arrangement put it: later is higher, and the floor has depth as well as width.
  expect(seen.off).toBeLessThan(2e-3);
  expect(seen.rising).toBe(true);
  expect(seen.floor).toBeCloseTo(-halfH, 2);
  expect(seen.top).toBeCloseTo(halfH, 2);
  expect(seen.deep).toBeGreaterThan(halfD * 0.5);
  expect(seen.deep).toBeLessThanOrEqual(halfD + 1e-3);
  expect(seen.wide).toBeLessThanOrEqual(halfW + 1e-3);
  // Looked at from above, not from the side and not straight down.
  expect(seen.phi).toBeGreaterThan(0.9);
  expect(seen.phi).toBeLessThan(1.4);

  // The months are named, as text.
  const months = page.locator('#marks .mark-tick');
  expect(await months.count()).toBeGreaterThan(5);
  await expect(page.locator('#marks button')).toHaveCount(0);
  await expect.poll(async () => months.evaluateAll((els) => els.filter((e) => Number(getComputedStyle(e).opacity) > 0.5).length), { timeout: 20_000 }).toBeGreaterThan(3);

  // A chunk can still be found and opened here.
  await page.locator('#q').fill('sourdough starter');
  await page.locator('#q').press('Enter');
  await expect(page.locator('#results-list li')).toHaveCount(12);
  await page.keyboard.press('Escape');

  // With reduced motion it arrives at once, and still from above: never edge on.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await expect(canvas).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-arrange', 'strata'); // remembered
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  const still = await page.evaluate(() => (window as unknown as { __loci: Hook }).__loci.rig.phi);
  expect(still).toBeGreaterThan(0.9);
  expect(still).toBeLessThan(1.4);
  await page.keyboard.press('2');
  await expect(canvas).toHaveAttribute('data-arrange', 'timeline');
  // A flat view after it is looked at straight on again.
  await expect.poll(async () => page.evaluate(() => (window as unknown as { __loci: Hook }).__loci.rig.phi), { timeout: 20_000 }).toBeCloseTo(Math.PI / 2, 2);
  expect(errors).toEqual([]);
});

test('arrange by: ties, projects round a ring, joined where they talk about the same things', async ({ page }) => {
  test.slow(); // two glides and a page load on a software renderer
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await ready(page);
  const canvas = page.locator(stage);
  type Hook = { cloud: { n: number; positions: Float32Array; tiesShown: number; crossLinks: number }; meta: ArrayLike<number> };
  const tiesShown = () => page.evaluate(() => (window as unknown as { __loci: Hook }).__loci.cloud.tiesShown);
  // In the map every link is drawn as the map draws it: none is picked out.
  expect(await tiesShown()).toBe(0);

  await page.keyboard.press('8');
  await expect(canvas).toHaveAttribute('data-arrange', 'ties');
  await expect(page.locator(tab('ties'))).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#arrange-note')).toContainText('one arc per project');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  await expect(page.locator('#labels')).toBeHidden();

  // A flat ring: every particle in one thin band, each project's together on its own arc.
  const ring = await page.evaluate(() => {
    const { cloud, meta } = (window as unknown as { __loci: Hook }).__loci;
    const p = cloud.positions;
    let inner = Infinity;
    let outer = 0;
    let depth = 0;
    const span = new Map<number, { from: number; to: number }>();
    for (let i = 0; i < cloud.n; i++) {
      const r = Math.hypot(p[i * 4]!, p[i * 4 + 1]!);
      inner = Math.min(inner, r);
      outer = Math.max(outer, r);
      depth = Math.max(depth, Math.abs(p[i * 4 + 2]!));
      const at = (Math.atan2(p[i * 4]!, p[i * 4 + 1]!) + 2 * Math.PI) % (2 * Math.PI);
      const s = span.get(meta[i * 3 + 1]!) ?? { from: Infinity, to: -Infinity };
      s.from = Math.min(s.from, at);
      s.to = Math.max(s.to, at);
      span.set(meta[i * 3 + 1]!, s);
    }
    const arcs = [...span.entries()].sort((a, b) => a[0] - b[0]).map(([, s]) => s);
    return { inner, outer, depth, arcs, cross: cloud.crossLinks };
  });
  expect(ring.depth).toBeLessThan(1e-3);
  expect(ring.inner).toBeGreaterThan(ring.outer * 0.8);
  expect(ring.arcs).toHaveLength(6);
  // Clockwise from the top, largest project first, and no arc runs into the next.
  for (let k = 1; k < ring.arcs.length; k++) expect(ring.arcs[k]!.from).toBeGreaterThan(ring.arcs[k - 1]!.to);
  const [halfW, halfH] = (await canvas.getAttribute('data-extent'))!.split(',').map(Number) as [number, number];
  expect(ring.outer).toBeLessThanOrEqual(Math.min(halfW, halfH));

  // The links that join two projects are drawn, and the line under the tabs counts the same ones.
  await expect.poll(tiesShown, { timeout: 20_000 }).toBe(1);
  expect(ring.cross).toBeGreaterThan(100);
  await expect(page.locator('#arrange-note')).toContainText(`${ring.cross.toLocaleString('en-US')} of 24,000`);

  // Every project is named beside its arc, with the share of its links that leave it.
  const names = page.locator('#marks button.mark-name');
  await expect(names).toHaveCount(6);
  await expect(page.locator('#marks .mark-note')).toHaveText(Array.from({ length: 6 }, () => /^\d+% out$/));
  await expect.poll(async () => names.evaluateAll((els) => els.filter((e) => Number(getComputedStyle(e).opacity) > 0.5 && e.getBoundingClientRect().left >= 0 && e.getBoundingClientRect().right <= innerWidth).length), { timeout: 20_000 }).toBe(6);
  // A name shows its project alone, as it does everywhere else.
  await names.first().click();
  await expect(names.first()).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#legend button').first()).toHaveAttribute('aria-pressed', 'true');
  await names.first().click();
  await expect(names.first()).toHaveAttribute('aria-pressed', 'false');

  // No other arrangement keeps the lines: not a flat one, and not the map, which gets its own back.
  await page.keyboard.press('2');
  await expect(canvas).toHaveAttribute('data-arrange', 'timeline');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  expect(await tiesShown()).toBe(0);
  await page.keyboard.press('8');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  await expect.poll(tiesShown, { timeout: 20_000 }).toBe(1);
  await page.keyboard.press('1');
  await expect(canvas).toHaveAttribute('data-arrange', 'map');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  expect(await tiesShown()).toBe(0);

  // Remembered.
  await page.keyboard.press('8');
  await page.reload();
  await expect(canvas).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-arrange', 'ties');
  expect(errors).toEqual([]);
});

test('arrange by: echoes, a row for each thing that keeps being said', async ({ page }) => {
  test.slow(); // several glides and a page load on a software renderer
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await ready(page);
  const canvas = page.locator(stage);
  type Hook = { cloud: { n: number; positions: Float32Array; quietShown: number; quietParticles: number }; rig: { distance: number } };
  const quietShown = () => page.evaluate(() => (window as unknown as { __loci: Hook }).__loci.cloud.quietShown);
  const echoesTab = page.locator(tab('echoes'));
  // The tile is offered once the list of what is repeated has been read, and says how many rows there will be.
  await expect(echoesTab).toHaveAttribute('aria-disabled', 'false');
  await expect(canvas).toHaveAttribute('data-echoes', '12');
  // In the map no chunk is background.
  expect(await quietShown()).toBe(0);

  await page.keyboard.press('9');
  await expect(canvas).toHaveAttribute('data-arrange', 'echoes');
  await expect(echoesTab).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#arrange-note')).toContainText('each of the 12 things you repeat most');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  await expect(page.locator('#labels')).toBeHidden();

  // Twelve numbered rows, in the order of the list, each with how many chunks it holds. No words.
  const rows = page.locator('#marks button.mark-row');
  await expect(rows).toHaveCount(12);
  const read = await rows.evaluateAll((els) => els.map((e) => ({ number: e.firstChild?.textContent ?? '', count: Number(e.querySelector('.mark-note')?.textContent) })));
  expect(read.map((r) => r.number)).toEqual(Array.from({ length: 12 }, (_, i) => `#${i + 1}`));
  for (const r of read) expect(r.count).toBeGreaterThanOrEqual(1);
  for (let k = 1; k < 4; k++) expect(read[k]!.count).toBeLessThanOrEqual(read[k - 1]!.count);
  await expect.poll(async () => rows.evaluateAll((els) => els.filter((e) => Number(getComputedStyle(e).opacity) > 0.5 && e.getBoundingClientRect().left >= 0).length), { timeout: 20_000 }).toBe(12);
  // The rows are above one another, top to bottom.
  const tops = await rows.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
  for (let k = 1; k < tops.length; k++) expect(tops[k]!).toBeGreaterThan(tops[k - 1]!);

  // Every other chunk is the strip: the rows and the strip account for every chunk between them.
  const strip = page.locator('#marks .mark-tick', { hasText: 'everything else' });
  const rest = Number((await strip.locator('.mark-note').textContent())!.replace(/,/g, ''));
  expect(read.reduce((a, r) => a + r.count, 0) + rest).toBe(6000);
  await expect(page.locator('#arrange-note')).toContainText(`the other ${rest.toLocaleString('en-US')} chunks`);
  await expect.poll(quietShown, { timeout: 20_000 }).toBe(1);
  expect(await page.evaluate(() => (window as unknown as { __loci: Hook }).__loci.cloud.quietParticles)).toBe(rest);

  // Flat, inside its box, and the strip is under every row: most chunks are low in the picture.
  const [halfW, halfH] = (await canvas.getAttribute('data-extent'))!.split(',').map(Number) as [number, number];
  const shape = await page.evaluate(() => {
    const { cloud } = (window as unknown as { __loci: Hook }).__loci;
    const p = cloud.positions;
    let wide = 0;
    let tall = 0;
    let depth = 0;
    const ys: number[] = [];
    for (let i = 0; i < cloud.n; i++) {
      wide = Math.max(wide, Math.abs(p[i * 4]!));
      tall = Math.max(tall, Math.abs(p[i * 4 + 1]!));
      depth = Math.max(depth, Math.abs(p[i * 4 + 2]!));
      ys.push(p[i * 4 + 1]!);
    }
    ys.sort((a, b) => a - b);
    return { wide, tall, depth, median: ys[Math.floor(ys.length / 2)]! };
  });
  expect(shape.depth).toBeLessThan(1e-3);
  expect(shape.wide).toBeLessThanOrEqual(halfW + 1e-3);
  expect(shape.tall).toBeLessThanOrEqual(halfH + 1e-3);
  expect(shape.median).toBeLessThan(-halfH * 0.3);

  // A row's number opens the list on that row's thing and lights its chunks where they stand.
  await expect(page.locator('#repeats')).toBeHidden();
  await rows.nth(2).click();
  await expect(page.locator('#repeats')).toBeVisible();
  const items = page.locator('#repeats-list li button');
  await expect(items.nth(2)).toHaveAttribute('aria-current', 'true');
  await expect(items.nth(2).locator('.ordinal')).toHaveText('#3');
  await expect(rows.nth(2)).toHaveAttribute('aria-pressed', 'true');
  expect(Number(await canvas.getAttribute('data-repeat'))).toBeGreaterThanOrEqual(read[2]!.count);
  // The picture is still echoes, laid out again beside the list, and every row keeps its number.
  await expect(canvas).toHaveAttribute('data-arrange', 'echoes');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  await expect(rows).toHaveCount(12);
  const panelLeft = (await page.locator('#repeats').boundingBox())!.x;
  await expect.poll(async () => rows.evaluateAll((els) => Math.max(...els.map((e) => e.getBoundingClientRect().right))), { timeout: 20_000 }).toBeLessThan(panelLeft);
  // Choosing in the list marks the row, and the other way about.
  await items.nth(0).click();
  await expect(rows.nth(0)).toHaveAttribute('aria-pressed', 'true');
  await expect(rows.nth(2)).toHaveAttribute('aria-pressed', 'false');
  await page.locator('#repeats-close').click();
  await expect(rows.nth(0)).toHaveAttribute('aria-pressed', 'false');
  await expect(canvas).toHaveAttribute('data-repeat', '0');

  // No other arrangement has a background.
  await page.keyboard.press('2');
  await expect(canvas).toHaveAttribute('data-arrange', 'timeline');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  expect(await quietShown()).toBe(0);
  await expect(page.locator('#marks button.mark-row')).toHaveCount(0);

  // Remembered, though it has to ask for the list again before it can lay itself out.
  await page.keyboard.press('9');
  await expect(canvas).toHaveAttribute('data-arrange', 'echoes');
  await page.reload();
  await expect(canvas).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-arrange', 'echoes', { timeout: 20_000 });
  await expect(page.locator('#marks button.mark-row')).toHaveCount(12);
  expect(errors).toEqual([]);
});

test('arrange by: echoes says what it needs when nothing has been found to repeat', async ({ page }) => {
  // A store whose repeats have not been worked out yet.
  await page.route('**/api/repeats', (route) => route.fulfill({ json: { available: false, reason: 'Run `loci repeats` to compute this.' } }));
  await ready(page);
  const canvas = page.locator(stage);
  const echoesTab = page.locator(tab('echoes'));
  await expect(echoesTab).toHaveAttribute('aria-disabled', 'true');
  await expect(canvas).toHaveAttribute('data-echoes', '0');
  // It can still be pressed, and says why nothing happened, where a narrow screen can see it too.
  await echoesTab.click({ force: true });
  await expect(page.locator('#notice')).toBeVisible();
  await expect(page.locator('#notice')).toContainText('loci repeats');
  await expect(page.locator('#arrange-note')).toContainText('loci repeats');
  await page.keyboard.press('9');
  await expect(canvas).toHaveAttribute('data-arrange', 'map');
  await expect(echoesTab).toHaveAttribute('aria-checked', 'false');

  // The same when the list is there and empty.
  await page.unroute('**/api/repeats');
  await page.route('**/api/repeats', (route) => route.fulfill({ json: { available: true, minSessions: 3, groups: 0, share: 0, items: [] } }));
  await page.reload();
  await expect(canvas).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(echoesTab).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('9');
  await expect(page.locator('#notice')).toContainText('nothing here has been said in enough separate conversations');
  await expect(canvas).toHaveAttribute('data-arrange', 'map');
});

test('arrange by: around the selected point, by how alike everything is', async ({ page }) => {
  test.slow(); // two glides and three page loads on a software renderer
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await ready(page);
  const canvas = page.locator(stage);
  const aroundTab = page.locator(tab('around'));

  // With nothing selected there is nothing to be around: the tab says so and nothing moves.
  await expect(aroundTab).toHaveAttribute('aria-disabled', 'true');
  // It can still be pressed, which is how a person finds out what it needs. (The test runner will
  // not press a control marked unavailable unless told to.)
  await aroundTab.click({ force: true });
  await expect(page.locator('#arrange-note')).toContainText('select a point first');
  // The same reason is said in the notice line, which a narrow screen can see too.
  await expect(page.locator('#notice')).toBeVisible();
  await expect(page.locator('#notice')).toContainText('select a point first');
  await page.keyboard.press('5');
  await expect(canvas).toHaveAttribute('data-arrange', 'map');

  await page.locator('#q').fill('sourdough starter');
  await page.locator('#q').press('Enter');
  await expect(page.locator('#results-list li')).toHaveCount(12);
  await page.locator('#results-list li button').first().click();
  await expect(page.locator('#detail')).toBeVisible();
  await expect(aroundTab).toHaveAttribute('aria-disabled', 'false');
  const chosen = Number(await canvas.getAttribute('data-selected'));
  expect(chosen).toBeGreaterThanOrEqual(0);

  await aroundTab.click();
  await expect(canvas).toHaveAttribute('data-arrange', 'around');
  await expect(canvas).toHaveAttribute('data-around', String(chosen));
  await expect(aroundTab).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#arrange-note')).toContainText('more alike');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });

  // The chosen chunk is in the middle, everything is flat and inside the rim, and the chunks the
  // server calls most alike are nearer the middle than most. Numbers only.
  const seen = await page.evaluate(async (focus) => {
    const { cloud } = (window as unknown as { __loci: { cloud: { n: number; positions: Float32Array } } }).__loci;
    const sims = new Float32Array(await (await fetch(`/api/similar?particle=${focus}`)).arrayBuffer());
    const p = cloud.positions;
    const r = Array.from({ length: cloud.n }, (_, i) => Math.hypot(p[i * 4]!, p[i * 4 + 1]!));
    let maxZ = 0;
    for (let i = 0; i < cloud.n; i++) maxZ = Math.max(maxZ, Math.abs(p[i * 4 + 2]!));
    const alike = Array.from({ length: cloud.n }, (_, i) => i)
      .filter((i) => i !== focus)
      .sort((a, b) => sims[b]! - sims[a]!)
      .slice(0, 20);
    const sorted = [...r].sort((a, b) => a - b);
    return { length: sims.length, centre: r[focus]!, maxZ, rim: sorted.at(-1)!, median: sorted[Math.floor(sorted.length / 2)]!, alike: Math.max(...alike.map((i) => r[i]!)) };
  }, chosen);
  expect(seen.length).toBe(6000);
  expect(seen.centre).toBeLessThan(1e-3);
  expect(seen.maxZ).toBeLessThan(1e-3);
  expect(seen.rim).toBeLessThanOrEqual(1.5 + 1e-3);
  expect(seen.alike).toBeLessThan(seen.median);

  // Rings carry similarity values, and the rim says what it stands for.
  const ticks = page.locator('#marks .mark-tick');
  expect(await ticks.count()).toBeGreaterThan(1);
  await expect(ticks.first()).toHaveText(/^\d\.\d\d$/);
  await expect(ticks.last()).toHaveText(/^-?\d\.\d\d or less$/);
  await expect(page.locator('#marks button')).toHaveCount(0);

  // Choosing one of its neighbours re-centres on that one.
  await page.locator('#detail-neighbours li button').first().click();
  await expect.poll(async () => canvas.getAttribute('data-around'), { timeout: 20_000 }).not.toBe(String(chosen));
  // The page writes the selection once per frame, so give it a frame.
  await expect(canvas).toHaveAttribute('data-selected', (await canvas.getAttribute('data-around'))!);
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });

  // The address carries the view and its point, so a reload comes back to it.
  const centred = (await canvas.getAttribute('data-around'))!;
  expect(await page.evaluate(() => location.hash)).toBe(`#view=around&color=project&p=${centred}&n=6000`);
  await page.reload();
  await expect(canvas).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-arrange', 'around', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-around', centred);
  // It needs a point, so it is not the arrangement remembered for a page opened without a link,
  // and an address that names it without a point gets the map.
  await page.goto('/?debug');
  await expect(canvas).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-arrange', 'map');
  await expect(canvas).toHaveAttribute('data-selected', '-1');
  await page.goto('/?debug#view=around');
  await page.reload();
  await expect(canvas).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-arrange', 'map');
  await expect(page.locator(tab('around'))).toHaveAttribute('aria-disabled', 'true');
  expect(errors).toEqual([]);
});

test('show this conversation: a path through one conversation, in any arrangement', async ({ page }) => {
  test.slow();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await ready(page);
  const canvas = page.locator(stage);
  const button = page.locator('#detail-thread');
  await expect(canvas).toHaveAttribute('data-thread', '0');

  await page.locator('#q').fill('sourdough starter');
  await page.locator('#q').press('Enter');
  await expect(page.locator('#results-list li')).toHaveCount(12);
  await page.locator('#results-list li button').first().click();
  await expect(page.locator('#detail')).toBeVisible();
  // The button says how long the conversation is, and nothing else about it.
  await expect(button).toBeVisible();
  await expect(button).toHaveText(/^show this conversation · \d+ chunks$/);
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  const chunks = Number(((await button.textContent()) ?? '').match(/(\d+) chunks/)![1]);
  expect(chunks).toBeGreaterThan(1);

  await button.click();
  await expect(canvas).toHaveAttribute('data-thread', String(chunks));
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await expect(button).toHaveText('hide this conversation');
  // The path is drawn on the particles themselves, so it comes along to another arrangement.
  await page.locator(tab('sessions')).click();
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  await expect(canvas).toHaveAttribute('data-thread', String(chunks));
  await expect(button).toHaveAttribute('aria-pressed', 'true');

  // Pressing it again takes the path away; a new search does too.
  await button.click();
  await expect(canvas).toHaveAttribute('data-thread', '0');
  await expect(button).toHaveText(/^show this conversation/);
  await button.click();
  await expect(canvas).toHaveAttribute('data-thread', String(chunks));
  await page.locator('#q').fill('satellite orbit');
  await page.locator('#q').press('Enter');
  await expect(page.locator('#results-list li')).toHaveCount(12);
  await expect(canvas).toHaveAttribute('data-thread', '0');
  await expect(button).toHaveAttribute('aria-pressed', 'false');

  // Closing the panel takes it away as well.
  await button.click();
  await expect(canvas).not.toHaveAttribute('data-thread', '0');
  await page.locator('#detail-close').click();
  await expect(canvas).toHaveAttribute('data-thread', '0');
  await expect(page.locator('#detail')).toBeHidden();
  expect(errors).toEqual([]);
});

test('a link to the view: the address follows it, opens it again and can be copied', async ({ page, context }) => {
  test.slow(); // four page loads on a software renderer
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await ready(page);
  const canvas = page.locator(stage);
  const address = () => page.evaluate(() => location.hash);
  const pressed = page.locator('#legend button[aria-pressed="true"]');
  // A page that has just opened leaves its address as it was typed.
  expect(await address()).toBe('');
  const steps = await page.evaluate(() => history.length);

  // The address follows the view: the arrangement and colours always, the rest once it is set.
  await page.keyboard.press('2');
  await expect(canvas).toHaveAttribute('data-arrange', 'timeline');
  await expect.poll(address, { timeout: 20_000 }).toBe('#view=timeline&color=project');
  await page.locator('#color-modes button[data-color="time"]').click();
  await page.locator('#legend button').nth(2).click();
  await page.locator('#scrub').fill('600');
  await expect.poll(address, { timeout: 20_000 }).toBe('#view=timeline&color=time&project=2&t=600&n=6000');
  // A search selects a point. What was searched for never goes into the address.
  await page.locator('#q').fill('sourdough starter');
  await page.locator('#q').press('Enter');
  await expect(page.locator('#results-list li').first()).toBeVisible();
  await page.locator('#results-list li button').first().click();
  await expect(page.locator('#detail')).toBeVisible();
  // The page writes the selection once per frame, so give it a frame.
  await expect(canvas).not.toHaveAttribute('data-selected', '-1');
  const chosen = Number(await canvas.getAttribute('data-selected'));
  expect(chosen).toBeGreaterThanOrEqual(0);
  // The answer may be newer than where the slider stood, so the search moved it to the end.
  const full = `#view=timeline&color=time&project=2&p=${chosen}&n=6000`;
  await expect.poll(address, { timeout: 20_000 }).toBe(full);
  // None of that added a step to the browser's history: Back still leaves the page.
  expect(await page.evaluate(() => history.length)).toBe(steps);

  // The button copies the same link, and says what it leaves out.
  await page.locator('#copy-link').click();
  await expect(page.locator('#notice')).toContainText('link copied');
  await expect(page.locator('#notice')).toContainText('without the words you searched for');
  const link = (await canvas.getAttribute('data-link'))!;
  expect(link).toBe(`http://127.0.0.1:4329/?debug${full}`);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
  expect(link).not.toContain('sourdough');

  // The link opens that view on a page that remembers nothing, and leaves nothing to remember.
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/?debug${full.replace('p=', 't=600&p=')}`);
  await page.reload();
  await expect(canvas).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-arrange', 'timeline');
  await expect(canvas).toHaveAttribute('data-color', 'time');
  await expect(page.locator('#color-modes button[data-color="time"]')).toHaveAttribute('aria-checked', 'true');
  await expect(canvas).toHaveAttribute('data-reveal', '0.600');
  await expect(pressed).toHaveCount(1);
  await expect(page.locator('#legend button').nth(2)).toHaveAttribute('aria-pressed', 'true');
  await expect(canvas).toHaveAttribute('data-selected', String(chosen));
  await expect(page.locator('#detail')).toBeVisible();
  await expect(page.locator('#results')).toBeHidden();
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('loci.view') ?? '{}'));
  expect(kept.arrange).toBeUndefined();
  expect(kept.color).toBeUndefined();

  // The address changing under an open page is the same request. A link that names a view is the
  // whole view: what it leaves out goes back to every project, the whole history, nothing selected.
  await page.evaluate(() => {
    location.hash = '#view=clock&color=speaker';
  });
  await expect(canvas).toHaveAttribute('data-arrange', 'clock');
  await expect(canvas).toHaveAttribute('data-color', 'speaker');
  await expect(canvas).toHaveAttribute('data-reveal', '1.000');
  await expect(canvas).toHaveAttribute('data-selected', '-1');
  await expect(pressed).toHaveCount(0);
  await expect(page.locator('#detail')).toBeHidden();
  // One that names no view changes only what it names.
  await page.evaluate(() => {
    location.hash = '#color=project&t=250';
  });
  await expect(canvas).toHaveAttribute('data-color', 'project');
  await expect(canvas).toHaveAttribute('data-reveal', '0.250');
  await expect(canvas).toHaveAttribute('data-arrange', 'clock');

  // A link written for a history of another size keeps its view and lets go of the project and
  // the point, whose numbers would mean something else here.
  await page.evaluate(() => {
    location.hash = '#view=sessions&color=time&project=1&p=40&n=5999';
  });
  await expect(canvas).toHaveAttribute('data-arrange', 'sessions');
  await expect(canvas).toHaveAttribute('data-color', 'time');
  await expect(canvas).toHaveAttribute('data-selected', '-1');
  await expect(pressed).toHaveCount(0);
  await page.evaluate(() => {
    location.hash = '#view=sessions&color=time&project=1&p=40&n=6000';
  });
  await expect(canvas).toHaveAttribute('data-selected', '40');
  await expect(page.locator('#legend button').nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#detail')).toBeVisible();

  // Anything that is not a name from the list or a plain number is ignored.
  await page.evaluate(() => {
    location.hash = '#view=%3Cscript%3E&color=red&project=abc&p=1e3&t=-5';
  });
  await page.evaluate(() => {
    location.hash = '#color=speaker';
  });
  await expect(canvas).toHaveAttribute('data-color', 'speaker');
  await expect(canvas).toHaveAttribute('data-arrange', 'sessions');
  await expect(canvas).toHaveAttribute('data-selected', '40');
  await expect(page.locator('#legend button').nth(1)).toHaveAttribute('aria-pressed', 'true');

  // Around is around a point, so a link to it carries one, and the page asks how alike everything is.
  await page.goto('/?debug#view=around&p=40&n=6000');
  await page.reload();
  await expect(canvas).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-arrange', 'around', { timeout: 30_000 });
  await expect(canvas).toHaveAttribute('data-around', '40');
  await expect(canvas).toHaveAttribute('data-selected', '40');
  await expect(page.locator('#detail')).toBeVisible();
  expect(errors).toEqual([]);
});

/** A saved picture: the name the page gave it, whether it is a PNG, and the size its header gives. */
async function saved(download: import('@playwright/test').Download): Promise<{ name: string; png: boolean; size: string; bytes: number }> {
  const stream = await download.createReadStream();
  const parts: Buffer[] = [];
  for await (const part of stream) parts.push(part as Buffer);
  const file = Buffer.concat(parts);
  return { name: download.suggestedFilename(), png: file.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', size: `${file.readUInt32BE(16)}x${file.readUInt32BE(20)}`, bytes: file.length };
}

test('save a picture: the view as a PNG, with names or without, made in the page', async ({ page }) => {
  test.slow(); // three glides on a software renderer
  const errors: string[] = [];
  const sent: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => (r.method() !== 'GET' || r.postData() !== null) && sent.push(`${r.method()} ${r.url()}`));
  await ready(page);
  const canvas = page.locator(stage);
  const button = page.locator('#save-picture');
  const menu = page.locator('#picture-menu');
  const pictured = () => page.evaluate(() => (window as unknown as { __loci: { pictured: () => { names: boolean; texts: string[] } | null } }).__loci.pictured());
  const save = async (names: boolean) => {
    await button.click();
    const [download] = await Promise.all([page.waitForEvent('download'), menu.locator(`button[data-names="${names ? 1 : 0}"]`).click()]);
    await expect(menu).toBeHidden();
    const file = await saved(download);
    // The file is a real picture of the size the page said it made, and it is not an empty one.
    expect(file.png).toBe(true);
    expect(file.size).toBe(await canvas.getAttribute('data-picture'));
    expect(file.bytes).toBeGreaterThan(20_000);
    expect(Number(await canvas.getAttribute('data-picture-lit'))).toBeGreaterThan(0.02);
    const made = (await pictured())!;
    expect(made.names).toBe(names);
    // The page counts the names it wrote. A picture without names has none.
    const nameCount = Number(await canvas.getAttribute('data-picture-names'));
    if (!names) expect(nameCount).toBe(0);
    return { file, texts: made.texts, painted: Number(await canvas.getAttribute('data-picture-marks')), names: nameCount };
  };
  const projects = await page.locator('#legend .name').allTextContents();
  expect(projects).toHaveLength(6);
  const named = (texts: string[]) => texts.filter((t) => projects.some((p) => t.toLowerCase().includes(p.toLowerCase())));

  // The button asks one thing first, and Esc puts the question away without touching anything else.
  await page.locator('#q').fill('sourdough starter hydration');
  await page.locator('#q').press('Enter');
  await expect(page.locator('#results')).toBeVisible();
  await expect(menu).toBeHidden();
  await button.click();
  await expect(menu).toBeVisible();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(menu.locator('button')).toHaveText(['with names', 'without names']);
  await expect(menu.locator('button').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(button).toBeFocused();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#results')).toBeVisible();
  // A press anywhere else puts it away too. Nothing has been saved yet.
  await button.click();
  await expect(menu).toBeVisible();
  await page.locator('#q').click();
  await expect(menu).toBeHidden();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  expect(await canvas.getAttribute('data-picture')).toBeNull();
  await page.keyboard.press('Escape');
  await expect(page.locator('#results')).toBeHidden();

  // The map: its words are the regions' names, which come from what was said.
  const shownLabels = () => page.locator('.cluster-label').evaluateAll((els) => els.filter((e) => Number((e as HTMLElement).style.opacity) > 0.05).map((e) => e.textContent ?? ''));
  await expect.poll(async () => (await shownLabels()).length, { timeout: 30_000 }).toBeGreaterThan(2);
  const everyLabel = await page.locator('.cluster-label').allTextContents();
  const map = await save(true);
  expect(map.file.name).toMatch(/^loci-map-\d{4}-\d{2}-\d{2}\.png$/);
  expect(map.texts.length).toBeGreaterThan(2);
  expect(map.painted).toBe(map.texts.length);
  expect(map.names).toBe(map.texts.length);
  for (const text of map.texts) expect(everyLabel).toContain(text);
  await expect(page.locator('#notice')).toContainText(`picture saved as ${map.file.name}, with names.`);
  // The picture is the part of the view the panels leave free, at the canvas's own sharpness, with a caption under it.
  const [w, h] = map.file.size.split('x').map(Number) as [number, number];
  const full = await canvas.evaluate((c) => ({ w: (c as HTMLCanvasElement).width, h: (c as HTMLCanvasElement).height, ratio: (c as HTMLCanvasElement).width / c.clientWidth }));
  expect(w).toBeGreaterThan(full.w * 0.4);
  expect(w).toBeLessThanOrEqual(full.w);
  expect(h).toBeGreaterThan(full.h * 0.4);
  expect(h).toBeLessThanOrEqual(full.h + Math.round(30 * full.ratio));
  // Without names the map has nothing written on it at all, and it is still a picture of the points.
  const bareMap = await save(false);
  expect(bareMap.texts).toEqual([]);
  expect(bareMap.painted).toBe(0);
  await expect(page.locator('#notice')).toContainText("without project names or the map's words.");

  // Islands: a name and a count under each. Without names the counts stay where the names stood.
  await page.keyboard.press('3');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  await expect(page.locator('.mark-name:visible')).toHaveCount(6);
  const islands = await save(true);
  expect(islands.file.name).toMatch(/^loci-projects-/);
  expect(islands.painted).toBe(6);
  expect(islands.names).toBe(6);
  expect(await canvas.getAttribute('data-picture-caption')).toBe('projects · 6,000 chunks');
  expect(named(islands.texts)).toHaveLength(6);
  expect(islands.texts).toHaveLength(12);
  const counts = islands.texts.filter((t) => /^[\d,]+$/.test(t));
  expect(counts).toHaveLength(6);
  const bareIslands = await save(false);
  expect(bareIslands.painted).toBe(6);
  expect(bareIslands.texts).toEqual(counts);
  expect(named(bareIslands.texts)).toEqual([]);
  expect(bareIslands.file.size).toBe(islands.file.size);

  // The timeline: each lane's name goes and the dates under the lanes stay.
  await page.keyboard.press('2');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  const timeline = await save(true);
  expect(named(timeline.texts)).toHaveLength(6);
  const bareTimeline = await save(false);
  expect(named(bareTimeline.texts)).toEqual([]);
  expect(bareTimeline.texts).toEqual(timeline.texts.filter((t) => !projects.includes(t)));
  expect(bareTimeline.texts.length).toBeGreaterThan(3);
  for (const text of bareTimeline.texts) expect(text).toMatch(/^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)( \d{4})?$/);

  // Glow off draws the points straight to the screen, with no second pass. The picture still comes out.
  await page.locator('#toggle-glow').click();
  await expect(canvas).toHaveAttribute('data-glow', '0');
  await save(true);

  // A picture of part of a history says so under it, and names the project only when names are wanted.
  await page.locator('#legend button').first().click();
  await page.locator('#scrub').fill('500');
  await expect(canvas).toHaveAttribute('data-reveal', '0.500');
  const until = (await page.locator('#scrub-date').textContent())!.trim();
  expect(until).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  await save(true);
  expect(await canvas.getAttribute('data-picture-caption')).toBe(`timeline · 6,000 chunks · ${projects[0]} only · up to ${until}`);
  await save(false);
  expect(await canvas.getAttribute('data-picture-caption')).toBe(`timeline · 6,000 chunks · one project only · up to ${until}`);

  // Saving sent nothing anywhere: the page only ever asked to read.
  expect(sent).toEqual([]);
  expect(errors).toEqual([]);
});

test('the activity chart shows weekly counts, a tooltip and moves the time slider', async ({ page }) => {
  await ready(page);
  const chart = page.locator('#activity');
  await expect(chart).toBeVisible();
  // The table behind the picture carries the same numbers and adds up to the corpus.
  const rows = page.locator('#activity-table tr');
  expect(await rows.count()).toBeGreaterThan(10);
  const totals = await page.locator('#activity-table tr td:last-child').allTextContents();
  expect(totals.map(Number).reduce((a, b) => a + b, 0)).toBe(6000);
  await expect(page.locator('#activity-table th[scope="col"]').first()).toHaveText('Period');

  const box = (await chart.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.6);
  await expect(page.locator('#activity-tip')).toBeVisible();
  await expect(page.locator('#activity-tip .tip-head')).toContainText('chunks');
  expect(await page.locator('#activity-tip .tip-row').count()).toBeGreaterThan(1);

  await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.6);
  const reveal = Number(await page.locator(stage).getAttribute('data-reveal'));
  expect(reveal).toBeGreaterThan(0.1);
  expect(reveal).toBeLessThan(0.4);
  await expect(page.locator('#scrub')).not.toHaveValue('1000');
});

test('what you keep repeating: lists habits and lights up where they were said', async ({ page }) => {
  await ready(page);
  const canvas = page.locator(stage);
  await page.locator('#open-repeats').click();
  await expect(page.locator('#repeats')).toBeVisible();
  await expect(page.locator('#open-repeats')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#repeats-stats')).toContainText('sessions on 2+ days');
  const items = page.locator('#repeats-list li button');
  expect(await items.count()).toBeGreaterThanOrEqual(3);
  // The demo plants three standing instructions; they should lead the list.
  const texts = await page.locator('#repeats-list .hit-text').allTextContents();
  expect(texts.slice(0, 3).every((t) => /unit tests before you commit|answer short|push to the remote/.test(t))).toBe(true);
  await expect(page.locator('#repeats-list .kind').first()).toHaveText('instruction');

  await items.first().click();
  await expect(items.first()).toHaveAttribute('aria-current', 'true');
  expect(Number(await canvas.getAttribute('data-repeat'))).toBeGreaterThanOrEqual(3);

  // A search takes over the right-hand panel; closing clears the highlight.
  await page.locator('#q').fill('satellite orbit');
  await page.locator('#q').press('Enter');
  await expect(page.locator('#results')).toBeVisible();
  await expect(page.locator('#repeats')).toBeHidden();
  await page.locator('#open-repeats').click();
  await expect(page.locator('#repeats')).toBeVisible();
  await expect(page.locator('#results')).toBeHidden();
  await page.locator('#repeats-close').click();
  await expect(page.locator('#repeats')).toBeHidden();
  await expect(canvas).toHaveAttribute('data-repeat', '0');
});

test('where the time goes: figures and charts from counts only', async ({ page }) => {
  await ready(page);
  await page.locator('#open-profile').click();
  await expect(page.locator('#profile')).toBeVisible();
  await expect(page.locator('#open-profile')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator(stage)).toHaveAttribute('data-profile', '1');
  await expect(page.locator('#profile-stats')).toContainText('counts only, no text');
  await expect(page.locator('#profile .tile')).toHaveCount(4);
  // One cell per hour of the week, and the invented history keeps the small hours empty.
  await expect(page.locator('#profile svg.rhythm rect')).toHaveCount(168);
  const cells = await page.locator('#profile svg.rhythm rect').evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-v'))));
  expect(cells.reduce((a, b) => a + b, 0)).toBeGreaterThan(500);
  for (let d = 0; d < 7; d++) for (let h = 2; h <= 7; h++) expect(cells[d * 24 + h]).toBe(0);
  await expect(page.locator('#profile .bar')).toHaveCount(6);
  await expect(page.locator('#profile svg.trend polyline')).toHaveCount(1);
  // Every chart has a table for screen readers.
  await expect(page.locator('#profile table.sr-only')).toHaveCount(3);
  // The value under the pointer is shown beside the mark.
  await page.locator('#profile .bar').first().hover();
  await expect(page.locator('#profile-tip')).toBeVisible();
  await expect(page.locator('#profile-tip')).toContainText('session');
  // No message text and no project name appears in the panel.
  const text = (await page.locator('#profile').textContent()) ?? '';
  expect(/sourdough|tokenizer|satellite|kitchen|parser|garden|network|music|orbit/i.test(text)).toBe(false);

  // One right-hand panel at a time.
  await page.locator('#open-repeats').click();
  await expect(page.locator('#repeats')).toBeVisible();
  await expect(page.locator('#profile')).toBeHidden();
  await page.locator('#open-profile').click();
  await expect(page.locator('#repeats')).toBeHidden();
  await page.locator('#profile-close').click();
  await expect(page.locator('#profile')).toBeHidden();
  await expect(page.locator('#open-profile')).toHaveAttribute('aria-pressed', 'false');
});

test('the guided tour opens over the local viewer and leaves it as it was', async ({ page }) => {
  test.slow(); // eight steps, each waiting on a software renderer
  await ready(page);
  await page.locator('#tour-open').click();
  await expect(page.locator('#tour')).toBeVisible();
  await expect(page.locator(stage)).toHaveAttribute('data-tour-done', '0', { timeout: 15_000 });
  for (let i = 1; i < 8; i++) {
    await page.keyboard.press('ArrowDown');
    await expect(page.locator(stage)).toHaveAttribute('data-tour-done', String(i), { timeout: 15_000 });
  }
  await page.keyboard.press('Escape');
  await expect(page.locator('#tour')).toBeHidden();
  await expect(page.locator(stage)).toHaveAttribute('data-hits', '0');
  // The viewer still works afterwards.
  await page.locator('#q').fill('satellite orbit');
  await page.locator('#q').press('Enter');
  await expect(page.locator('#results-list li')).toHaveCount(12);
});

test('the story on a sorted history: one more card, coloured by how sure each project is', async ({ page }) => {
  test.slow(); // nine cards on a software renderer
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // The same demo, told it was sorted: counts by the way each chunk was placed, and a code per chunk.
  const pattern = [1, 1, 1, 1, 2, 2, 3, 3, 4, 0];
  await page.route('**/api/manifest', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), placed: [600, 2400, 1200, 1200, 600] } });
  });
  await page.route('**/api/buffers/placed', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: Buffer.from(Uint8Array.from({ length: 6000 }, (_, i) => pattern[i % 10]!)) });
  });
  await ready(page);
  const canvas = page.locator(stage);
  const done = (i: number) => expect(canvas).toHaveAttribute('data-story-done', String(i), { timeout: 15_000 });
  // The page's own colours, to be given back.
  await page.locator('#color-modes button[data-color="speaker"]').click();
  await expect(canvas).toHaveAttribute('data-color', 'speaker');

  await page.locator('#story-open').click();
  await expect(page.locator('#story')).toBeVisible();
  await expect(page.locator('#story .tour-step')).toHaveCount(9);
  await done(0);
  await expect(canvas).toHaveAttribute('data-color', 'project');

  // The card about sorting: its shares are the manifest's counts, and the points take those colours.
  await page.locator('#story .tour-dot').nth(7).click();
  await done(7);
  await expect(canvas).toHaveAttribute('data-arrange', 'map');
  await expect(canvas).toHaveAttribute('data-color', 'certainty');
  const sure = page.locator('#story .tour-step[data-step="7"] .tour-card');
  await expect(sure).toContainText('How sure the sorting is');
  await expect(sure).toContainText('40% of the chunks are proven: the files they worked on are in their project. 50% were placed with less to go on, and 10% could not be placed at all.');

  // The last card is in project colours again, and going back colours by certainty again.
  await page.keyboard.press('ArrowDown');
  await done(8);
  await expect(canvas).toHaveAttribute('data-color', 'project');
  await page.keyboard.press('ArrowUp');
  await done(7);
  await expect(canvas).toHaveAttribute('data-color', 'certainty');

  // Leaving from that card gives back the page's colours, not the card's, and remembers nothing new.
  await page.keyboard.press('Escape');
  await expect(page.locator('#story')).toBeHidden();
  await expect(canvas).toHaveAttribute('data-color', 'speaker');
  await expect(page.locator('#color-modes button[data-color="speaker"]')).toHaveAttribute('aria-checked', 'true');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('loci.view') ?? '{}').color)).toBe('speaker');
  await expect.poll(() => page.evaluate(() => location.hash), { timeout: 20_000 }).toBe('#view=map&color=speaker');

  // The tour and the story do not open over each other.
  await page.locator('#tour-open').click();
  await expect(page.locator('#tour')).toBeVisible();
  await page.evaluate(() => {
    location.hash = '#story';
  });
  await expect(canvas).toHaveAttribute('data-tour-done', '0', { timeout: 15_000 });
  await expect(page.locator('#story')).toBeHidden();
  await expect(canvas).toHaveAttribute('data-story', '0');
  await page.keyboard.press('Escape');
  await expect(page.locator('#tour')).toBeHidden();
  expect(errors).toEqual([]);
});

test('conversation text is never interpreted as markup', async ({ page }) => {
  // The demo server is the real server code path; intercept one response to inject hostile text.
  await page.route('**/api/search?**', async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    body.hits[0].text = '<img src=x onerror="window.__pwned = 1"><script>window.__pwned = 1</script>';
    body.hits[0].project = '<b>bold</b>';
    await route.fulfill({ response: res, json: body });
  });
  // Region labels and project names also come from conversation-derived data.
  await page.route('**/api/manifest', async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    body.clusters[0].words = ['<img src=x onerror="window.__pwned = 1">', '<b>bold</b>'];
    body.projects[0].name = '<i>italic</i><script>window.__pwned = 1</script>';
    await route.fulfill({ response: res, json: body });
  });
  // So do the sentences in the repeats panel.
  await page.route('**/api/repeats', async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    body.items[0].text = '<img src=x onerror="window.__pwned = 1">said again';
    body.items[0].variants = ['"><script>window.__pwned = 1</script>'];
    await route.fulfill({ response: res, json: body });
  });
  await ready(page);
  await page.locator('#open-repeats').click();
  await expect(page.locator('#repeats-list .hit-text').first()).toContainText('<img src=x');
  expect(await page.locator('#repeats img, #repeats script').count()).toBe(0);
  await page.locator('#repeats-close').click();
  expect(await page.locator('#labels img, #labels b, #legend i, #legend script').count()).toBe(0);
  await expect(page.locator('#legend .name').first()).toContainText('<i>italic</i>');
  // A lane name on the timeline is the same project name, and is text there too.
  await page.keyboard.press('2');
  await expect(page.locator('#marks button.mark-name').first()).toContainText('<i>italic</i>');
  expect(await page.locator('#marks i, #marks script, #marks img, #marks b').count()).toBe(0);
  await page.keyboard.press('1');
  await page.locator('#q').fill('satellite orbit');
  await page.locator('#q').press('Enter');
  await expect(page.locator('#results-list li')).toHaveCount(12);
  await expect(page.locator('#results-list .hit-text').first()).toContainText('<img src=x');
  expect(await page.locator('#results-list img, #results-list script, #results-list b').count()).toBe(0);
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
});

test('the server refuses foreign hosts, foreign origins, writes and path escapes', async ({ request }) => {
  expect((await request.get('/api/health')).status()).toBe(200);
  expect((await request.get('/api/health', { headers: { host: 'evil.example' } })).status()).toBe(403);
  expect((await request.get('/api/health', { headers: { origin: 'https://evil.example' } })).status()).toBe(403);
  expect((await request.post('/api/search?q=x')).status()).toBe(405);
  expect((await request.get('/api/search')).status()).toBe(400);
  expect((await request.get(`/api/search?q=${'a'.repeat(600)}`)).status()).toBe(400);
  expect((await request.get('/api/search?q=x&k=9999')).status()).toBe(400);
  expect((await request.get('/api/chunk?particle=-1')).status()).toBe(400);
  expect((await request.get('/api/buffers/secrets')).status()).toBe(404);
  expect((await request.get('/..%2f..%2fpackage.json')).status()).not.toBe(200);
  expect((await request.get('/%2e%2e/%2e%2e/src/cli.ts')).status()).not.toBe(200);
  const res = await request.get('/');
  expect(res.headers()['content-security-policy']).toContain("default-src 'self'");
  expect(res.headers()['x-content-type-options']).toBe('nosniff');
});
