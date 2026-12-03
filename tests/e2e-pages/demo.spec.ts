import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

/**
 * The public demo: a static build with no server behind it. These tests check that the whole
 * thing really does run in the page: no API calls, no requests to anywhere else, and the same
 * search, detail and repeats behaviour as the local viewer.
 */

const stage = '#stage';
const ORIGIN = 'http://127.0.0.1:4331';

interface Watch {
  errors: string[];
  requests: string[];
}

function watch(page: Page): Watch {
  const w: Watch = { errors: [], requests: [] };
  page.on('console', (m) => m.type() === 'error' && w.errors.push(m.text()));
  page.on('pageerror', (e) => w.errors.push(e.message));
  page.on('request', (r) => w.requests.push(r.url()));
  return w;
}

async function ready(page: Page): Promise<void> {
  await page.goto('./');
  await expect(page.locator(stage)).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
}

/** Opens the demo with the welcome panel already dismissed. */
async function readyPastIntro(page: Page): Promise<void> {
  await page.addInitScript(() => localStorage.setItem('loci.intro.seen', '1'));
  await ready(page);
  await expect(page.locator('#intro')).toBeHidden();
}

test('loads from static files only and introduces itself', async ({ page }) => {
  const w = watch(page);
  // Count any attempt to compile WebAssembly: the public demo is meant to ship none.
  await page.addInitScript(() => {
    const seen = { n: 0 };
    (window as unknown as { __wasm: { n: number } }).__wasm = seen;
    const W = WebAssembly as unknown as Record<string, unknown>;
    for (const name of ['instantiate', 'instantiateStreaming', 'compile', 'compileStreaming', 'validate']) {
      const original = W[name] as (...args: unknown[]) => unknown;
      W[name] = (...args: unknown[]) => {
        seen.n++;
        return original.apply(WebAssembly, args);
      };
    }
    const Module = WebAssembly.Module;
    (WebAssembly as unknown as { Module: unknown }).Module = function (this: unknown, ...args: [BufferSource]) {
      seen.n++;
      return new Module(...args);
    };
  });
  await ready(page);
  await expect(page.locator(stage)).toHaveAttribute('data-particles', '6000');
  await expect(page.locator('#fatal')).toBeHidden();
  await expect(page.locator('#demo-badge')).toBeVisible();
  // The demo has no transcripts, so it was never sorted: colouring by how sure each project is is not offered.
  await expect(page.locator('#color-modes button[data-color="certainty"]')).toBeHidden();
  await expect(page.locator('#color-modes button:visible')).toHaveCount(3);

  // First visit: the welcome panel says what this is and that the data is invented.
  await expect(page.locator('#intro')).toBeVisible();
  await expect(page.locator('#intro-title')).toHaveText('A map of how you work with AI');
  await expect(page.locator('#intro')).toContainText('made-up conversations');
  const link = page.locator('#intro a');
  await expect(link).toHaveAttribute('href', 'https://github.com/ethan-goldstein/loci');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');

  // The public build has no camera feature and carries a content security policy in the page.
  await expect(page.locator('#gesture')).toBeHidden();
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("object-src 'none'");
  expect(csp).not.toContain('unsafe-eval');

  // Dismissing is remembered; "about" brings it back.
  await page.locator('#intro-close').click();
  await expect(page.locator('#intro')).toBeHidden();
  await page.reload();
  await expect(page.locator(stage)).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(page.locator('#intro')).toBeHidden();
  await page.locator('#about-open').click();
  await expect(page.locator('#intro')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#intro')).toBeHidden();

  // Nothing was fetched from anywhere but this site, and there is no API to call.
  expect(w.requests.length).toBeGreaterThan(5);
  expect(w.requests.filter((u) => !u.startsWith(`${ORIGIN}/loci/`) && !u.startsWith('data:') && !u.startsWith('blob:'))).toEqual([]);
  expect(w.requests.filter((u) => u.includes('/api/'))).toEqual([]);
  // A search has not run yet in this test, so run one, then check no WebAssembly was ever compiled.
  await page.locator('#q').fill('satellite orbit');
  await page.locator('#q').press('Enter');
  await expect(page.locator('#results-list li')).toHaveCount(12);
  expect(await page.evaluate(() => (window as unknown as { __wasm: { n: number } }).__wasm.n)).toBe(0);
  expect(w.errors).toEqual([]);
});

test('the welcome panel can start a search, which runs in the page', async ({ page }) => {
  const w = watch(page);
  await ready(page);
  await page.locator('#intro button[data-try="search"]').click();
  await expect(page.locator('#intro')).toBeHidden();
  await expect(page.locator('#q')).toHaveValue('sourdough starter hydration');
  await expect(page.locator('#results')).toBeVisible();
  await expect(page.locator('#results-list li')).toHaveCount(12);
  await expect(page.locator('#results-stats')).toContainText('graph search visited');
  const metas = await page.locator('#results-list .hit-meta').allTextContents();
  expect(metas.filter((m) => m.includes('kitchen')).length).toBeGreaterThanOrEqual(11);
  await expect(page.locator(stage)).toHaveAttribute('data-hits', '12');
  expect(Number(await page.locator(stage).getAttribute('data-trace-steps'))).toBeGreaterThan(10);

  // Near-copies are folded: the list is not one reply repeated, and the line above it says so.
  await expect(page.locator('#results-stats')).toContainText('folded');
  const openings = (await page.locator('#results-list .hit-text').allTextContents()).map((t) => t.trim().slice(0, 48));
  expect(new Set(openings).size).toBeGreaterThanOrEqual(7);

  // Every ranking mode works without a server.
  for (const mode of ['dense', 'bm25', 'recent', 'hybrid']) {
    await page.locator(`#search-modes button[data-mode="${mode}"]`).click();
    await expect(page.locator(`#search-modes button[data-mode="${mode}"]`)).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('#results-list li')).toHaveCount(12);
  }

  // Opening a result shows readable text and its neighbours in the index.
  await page.locator('#results-list li button').first().click();
  await expect(page.locator('#detail')).toBeVisible();
  await expect(page.locator('#detail-meta')).toContainText('kitchen');
  expect(((await page.locator('#detail-text').textContent()) ?? '').length).toBeGreaterThan(40);
  await expect(page.locator('#detail-neighbours li')).not.toHaveCount(0);

  expect(w.requests.filter((u) => u.includes('/api/'))).toEqual([]);
  expect(w.errors).toEqual([]);
});

test('what keeps getting repeated: planted habits lead, of more than one kind', async ({ page }) => {
  const w = watch(page);
  await readyPastIntro(page);
  await page.locator('#open-repeats').click();
  await expect(page.locator('#repeats')).toBeVisible();
  const texts = await page.locator('#repeats-list .hit-text').allTextContents();
  expect(texts.length).toBeGreaterThanOrEqual(8);
  expect(texts.slice(0, 3).every((t) => /unit tests before you commit|answer short|push to the remote/.test(t))).toBe(true);
  expect(texts.some((t) => t.includes('metric units'))).toBe(true);
  const kinds = new Set(await page.locator('#repeats-list .kind').allTextContents());
  expect(kinds.has('instruction') && kinds.has('question') && kinds.has('task')).toBe(true);

  await page.locator('#repeats-list li button').first().click();
  expect(Number(await page.locator(stage).getAttribute('data-repeat'))).toBeGreaterThanOrEqual(3);
  await page.locator('#repeats-close').click();
  await expect(page.locator(stage)).toHaveAttribute('data-repeat', '0');
  expect(w.errors).toEqual([]);
});

test('where the time goes: the profile panel works without a server', async ({ page }) => {
  const w = watch(page);
  await readyPastIntro(page);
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
  expect(w.requests.filter((u) => u.includes('/api/'))).toEqual([]);
  expect(w.errors).toEqual([]);
});

test('project filter and timeline work without a server', async ({ page }) => {
  await readyPastIntro(page);
  // Isolate one project, then search inside it: every hit must belong to it.
  const first = page.locator('#legend button').first();
  const name = ((await first.locator('.name').textContent()) ?? '').trim();
  expect(name.length).toBeGreaterThan(2);
  await first.click();
  await page.locator('#q').fill('add a test for the case');
  await page.locator('#q').press('Enter');
  await expect(page.locator('#results-list li')).toHaveCount(12);
  const metas = await page.locator('#results-list .hit-meta').allTextContents();
  expect(metas.every((m) => m.includes(name))).toBe(true);

  // A result's whole conversation can be drawn as a path, from the static session file.
  await page.locator('#results-list li button').first().click();
  await expect(page.locator('#detail-thread')).toHaveText(/^show this conversation · \d+ chunks$/);
  await page.locator('#detail-thread').click();
  await expect(page.locator(stage)).not.toHaveAttribute('data-thread', '0');
  await expect(page.locator('#detail-thread')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#detail-close').click();
  await expect(page.locator(stage)).toHaveAttribute('data-thread', '0');

  // Scrubbing back in time hides the newer points.
  await page.locator('#scrub').fill('250');
  await expect.poll(async () => Number(await page.locator(stage).getAttribute('data-reveal'))).toBeLessThan(0.3);
});

test('arrange by: every arrangement is laid out in the page, with no server', async ({ page }) => {
  test.slow(); // a glide there and back on a software renderer
  const w = watch(page);
  await readyPastIntro(page);
  const canvas = page.locator(stage);
  await expect(canvas).toHaveAttribute('data-arrange', 'map');
  await page.locator('#arrange-modes button[data-arrange="timeline"]').click();
  await expect(canvas).toHaveAttribute('data-arrange', 'timeline');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  await expect(page.locator('#arrange-note')).toContainText('each bar is a week');
  await expect(page.locator('#marks button.mark-name')).toHaveCount(6);
  // The page reports a few live positions: in the timeline every one of them is flat.
  await expect
    .poll(async () => ((await canvas.getAttribute('data-sample')) ?? '').split(',').map(Number).filter((_, i) => i % 4 === 2).every((z) => Math.abs(z) < 1e-3), { timeout: 30_000 })
    .toBe(true);
  // One island per project, each named with its count.
  await page.keyboard.press('3');
  await expect(canvas).toHaveAttribute('data-arrange', 'projects');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  await expect(page.locator('#arrange-note')).toContainText('island');
  await expect(page.locator('#marks button.mark-name')).toHaveCount(6);
  await expect(page.locator('#marks .mark-note').first()).toHaveText(/^[\d,]+$/);
  // One disc per conversation, from the static session file, in dated rows.
  await page.keyboard.press('4');
  await expect(canvas).toHaveAttribute('data-arrange', 'sessions');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  await expect(page.locator('#arrange-note')).toContainText('conversations');
  await expect(page.locator('#marks .mark-tick').first()).toHaveText(/^Jan \d+, 2026$/);
  // Around a chosen point: likeness is worked out in the page, from the vectors it already has.
  await page.locator('#q').fill('satellite orbit');
  await page.locator('#q').press('Enter');
  await expect(page.locator('#results-list li')).toHaveCount(12);
  await page.locator('#results-list li button').first().click();
  await expect(page.locator('#detail')).toBeVisible();
  await page.locator('#arrange-modes button[data-arrange="around"]').click();
  await expect(canvas).toHaveAttribute('data-arrange', 'around');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  await expect(page.locator('#marks .mark-tick').last()).toHaveText(/or less$/);
  await page.keyboard.press('Escape');
  // A 24-hour dial, read by Greenwich's clock so every visitor sees the same one.
  await page.keyboard.press('6');
  await expect(canvas).toHaveAttribute('data-arrange', 'clock');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  await expect(page.locator('#arrange-note')).toContainText('in UTC');
  await expect(page.locator('#marks .mark-tick').filter({ hasText: /^12h$/ })).toHaveCount(1);
  // The map laid flat with the date rising through it: the one view here with depth.
  await page.keyboard.press('7');
  await expect(canvas).toHaveAttribute('data-arrange', 'strata');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  await expect(page.locator('#arrange-note')).toContainText('laid flat');
  expect((await canvas.getAttribute('data-extent'))!.split(',')).toHaveLength(3);
  await expect
    .poll(async () => ((await canvas.getAttribute('data-sample')) ?? '').split(',').map(Number).filter((_, i) => i % 4 === 2).some((z) => Math.abs(z) > 0.05), { timeout: 30_000 })
    .toBe(true);
  // Projects round a ring, with the links between them counted from the index the page already has.
  await page.keyboard.press('8');
  await expect(canvas).toHaveAttribute('data-arrange', 'ties');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  await expect(page.locator('#arrange-note')).toContainText(/[\d,]+ of 24,000/);
  await expect(page.locator('#marks button.mark-name')).toHaveCount(6);
  await expect(page.locator('#marks .mark-note').first()).toHaveText(/^\d+% out$/);
  // A row for each thing that keeps being said, from the list that came with the page. A row's
  // number opens that list on its thing.
  await expect(page.locator('#arrange-modes button[data-arrange="echoes"]')).toHaveAttribute('aria-disabled', 'false');
  await page.keyboard.press('9');
  await expect(canvas).toHaveAttribute('data-arrange', 'echoes');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  await expect(page.locator('#arrange-note')).toContainText(/each of the \d+ things you repeat most/);
  const rows = page.locator('#marks button.mark-row');
  expect(await rows.count()).toBeGreaterThanOrEqual(3);
  await expect(rows.first()).toHaveText(/^#1[\d,]+$/);
  await rows.nth(1).click();
  await expect(page.locator('#repeats')).toBeVisible();
  await expect(page.locator('#repeats-list li button').nth(1)).toHaveAttribute('aria-current', 'true');
  await expect(rows.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(canvas).toHaveAttribute('data-arrange', 'echoes');
  await page.keyboard.press('Escape');
  await expect(page.locator('#repeats')).toBeHidden();
  await page.keyboard.press('1');
  await expect(canvas).toHaveAttribute('data-arrange', 'map');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  expect(w.requests.filter((u) => u.includes('/api/'))).toEqual([]);
  expect(w.requests.filter((u) => !u.startsWith(ORIGIN) && !u.startsWith('data:') && !u.startsWith('blob:'))).toEqual([]);
  expect(w.errors).toEqual([]);
});

test('a link opens the view it was copied from, past the welcome, with no server', async ({ page }) => {
  const w = watch(page);
  // A visitor who has never been here follows a link: they get the view, not the welcome panel.
  await page.goto('./#view=clock&color=time&project=1&t=500&n=6000');
  const canvas = page.locator(stage);
  await expect(canvas).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(page.locator('#intro')).toBeHidden();
  await expect(canvas).toHaveAttribute('data-arrange', 'clock');
  await expect(canvas).toHaveAttribute('data-color', 'time');
  await expect(canvas).toHaveAttribute('data-reveal', '0.500');
  await expect(page.locator('#legend button').nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#legend button[aria-pressed="true"]')).toHaveCount(1);

  // The address follows the next change, and the button gives the same link.
  await page.keyboard.press('7');
  await expect(canvas).toHaveAttribute('data-arrange', 'strata');
  await expect.poll(() => page.evaluate(() => location.hash), { timeout: 20_000 }).toBe('#view=strata&color=time&project=1&t=500&n=6000');
  await page.locator('#copy-link').click();
  await expect(page.locator('#notice')).toBeVisible();
  await expect(canvas).toHaveAttribute('data-link', `${ORIGIN}/loci/#view=strata&color=time&project=1&t=500&n=6000`);
  expect(w.requests.filter((u) => u.includes('/api/'))).toEqual([]);
  expect(w.requests.filter((u) => !u.startsWith(ORIGIN))).toEqual([]);
  expect(w.errors).toEqual([]);
});

/** A saved picture: the name the page gave it, whether it is a PNG, and the size its header gives. */
async function saved(download: import('@playwright/test').Download): Promise<{ name: string; png: boolean; size: string; bytes: number }> {
  const stream = await download.createReadStream();
  const parts: Buffer[] = [];
  for await (const part of stream) parts.push(part as Buffer);
  const file = Buffer.concat(parts);
  return { name: download.suggestedFilename(), png: file.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', size: `${file.readUInt32BE(16)}x${file.readUInt32BE(20)}`, bytes: file.length };
}

test('a picture of the view is made in the page and sent nowhere', async ({ page }) => {
  test.slow(); // a glide on a software renderer
  const w = watch(page);
  await readyPastIntro(page);
  const canvas = page.locator(stage);
  const button = page.locator('#save-picture');
  const menu = page.locator('#picture-menu');
  await expect(page.locator('#legend .name')).toHaveCount(6);

  // Ties: the projects round a ring, each with its name.
  await page.keyboard.press('8');
  await expect(canvas).toHaveAttribute('data-arrange', 'ties');
  await expect(canvas).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  await expect(page.locator('.mark-name:visible')).toHaveCount(6);
  const asked = w.requests.length;
  const save = async (names: boolean) => {
    await button.click();
    await expect(menu).toBeVisible();
    const [download] = await Promise.all([page.waitForEvent('download'), menu.locator(`button[data-names="${names ? 1 : 0}"]`).click()]);
    const file = await saved(download);
    expect(file.png).toBe(true);
    expect(file.size).toBe(await canvas.getAttribute('data-picture'));
    expect(file.bytes).toBeGreaterThan(20_000);
    expect(Number(await canvas.getAttribute('data-picture-lit'))).toBeGreaterThan(0.02);
    // The page counts what it wrote on the picture: every piece of text, and how many of them are names.
    return { file, written: Number(await canvas.getAttribute('data-picture-marks')), names: Number(await canvas.getAttribute('data-picture-names')) };
  };
  const withNames = await save(true);
  expect(withNames.file.name).toMatch(/^loci-ties-\d{4}-\d{2}-\d{2}\.png$/);
  expect(withNames.written).toBe(6);
  expect(withNames.names).toBe(6);
  // Without names, each name's share of links stays where the name stood, and no name is left.
  const without = await save(false);
  expect(without.written).toBe(6);
  expect(without.names).toBe(0);
  expect(without.file.size).toBe(withNames.file.size);
  await expect(page.locator('#notice')).toContainText('without project names');

  // Nothing was asked of any server to make either picture: the file is handed over inside the page.
  expect(w.requests.slice(asked).filter((u) => !u.startsWith('blob:'))).toEqual([]);
  expect(w.requests.filter((u) => u.includes('/api/'))).toEqual([]);
  expect(w.requests.filter((u) => !u.startsWith(ORIGIN) && !u.startsWith('blob:') && !u.startsWith('data:'))).toEqual([]);
  expect(w.errors).toEqual([]);
});

test('saving a picture on a phone: the two answers fit the screen', async ({ page }) => {
  const w = watch(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await readyPastIntro(page);
  const canvas = page.locator(stage);
  const button = page.locator('#save-picture');
  const menu = page.locator('#picture-menu');
  await expect(button).toBeVisible();
  await button.click();
  await expect(menu).toBeVisible();
  const box = (await menu.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(844);
  // It opens above its button, so neither answer is under the finger that opened it.
  expect(box.y + box.height).toBeLessThanOrEqual((await button.boundingBox())!.y);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  for (const choice of await menu.locator('button').all()) expect((await choice.boundingBox())!.height).toBeGreaterThanOrEqual(24);

  const [download] = await Promise.all([page.waitForEvent('download'), menu.locator('button[data-names="0"]').click()]);
  const file = await saved(download);
  expect(file.png).toBe(true);
  expect(file.size).toBe(await canvas.getAttribute('data-picture'));
  // The picture is no wider than the screen it was taken from.
  const ratio = await canvas.evaluate((c) => (c as HTMLCanvasElement).width / c.clientWidth);
  expect(Number(file.size.split('x')[0])).toBeLessThanOrEqual(Math.round(390 * ratio));
  expect(Number(file.size.split('x')[0])).toBeGreaterThan(300 * ratio);
  expect(Number(await canvas.getAttribute('data-picture-lit'))).toBeGreaterThan(0.02);
  await expect(menu).toBeHidden();
  expect(w.requests.filter((u) => u.includes('/api/'))).toEqual([]);
  expect(w.errors).toEqual([]);
});

test('fits a phone screen', async ({ page }) => {
  const w = watch(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page);
  // The welcome panel fits and can be dismissed.
  await expect(page.locator('#intro')).toBeVisible();
  const card = await page.locator('.intro-card').boundingBox();
  expect(card).not.toBeNull();
  expect(card!.x).toBeGreaterThanOrEqual(0);
  expect(card!.x + card!.width).toBeLessThanOrEqual(390);
  expect(card!.y + card!.height).toBeLessThanOrEqual(844);
  await page.locator('#intro-close').click();

  // Nothing makes the page wider than the screen.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  // The wordmark, the badge and the buttons beside it fit on one line, so nothing below is pushed down.
  const row = await page.locator('.brand-row > :visible').evaluateAll((els) => els.map((e) => ({ top: Math.round(e.getBoundingClientRect().top + e.getBoundingClientRect().height / 2), right: e.getBoundingClientRect().right })));
  expect(row).toHaveLength(4);
  for (const item of row) {
    expect(Math.abs(item.top - row[0]!.top)).toBeLessThanOrEqual(2);
    expect(item.right).toBeLessThanOrEqual(390);
  }
  await expect(page.locator('#tour-open')).toHaveText('tour', { useInnerText: true });
  await expect(page.locator('#story-open')).toHaveText('story');

  // The ways to arrange the points stay in reach, in one row above the search box.
  const tabs = await page.locator('#arrange-modes').boundingBox();
  const box = await page.locator('#q').boundingBox();
  expect(tabs!.x).toBeGreaterThanOrEqual(0);
  expect(tabs!.x + tabs!.width).toBeLessThanOrEqual(390);
  expect(tabs!.y + tabs!.height).toBeLessThanOrEqual(box!.y);
  await page.locator('#arrange-modes button[data-arrange="timeline"]').click();
  await expect(page.locator(stage)).toHaveAttribute('data-arrange', 'timeline');
  await expect(page.locator(stage)).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  // On a tall screen the shape is taller than it is wide.
  const [halfW, halfH] = (await page.locator(stage).getAttribute('data-extent'))!.split(',').map(Number) as [number, number];
  expect(halfH).toBeGreaterThan(halfW);
  // Lane names are the way to pick a project on a phone, where the legend is hidden: all six are on screen.
  await expect.poll(async () => page.locator('#marks button.mark-name').evaluateAll((els) => els.filter((e) => Number(getComputedStyle(e).opacity) > 0.5 && e.getBoundingClientRect().left >= 0 && e.getBoundingClientRect().right <= 390).length), { timeout: 20_000 }).toBe(6);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // The islands fit too, every name on screen.
  await page.locator('#arrange-modes button[data-arrange="projects"]').click();
  await expect(page.locator(stage)).toHaveAttribute('data-arrange', 'projects');
  await expect(page.locator(stage)).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  await expect.poll(async () => page.locator('#marks button.mark-name').evaluateAll((els) => els.filter((e) => Number(getComputedStyle(e).opacity) > 0.5 && e.getBoundingClientRect().left >= 0 && e.getBoundingClientRect().right <= 390).length), { timeout: 20_000 }).toBe(6);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // So do the conversations, with their dates readable at the left edge.
  await page.locator('#arrange-modes button[data-arrange="sessions"]').click();
  await expect(page.locator(stage)).toHaveAttribute('data-arrange', 'sessions');
  await expect(page.locator(stage)).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  await expect.poll(async () => page.locator('#marks .mark-tick').evaluateAll((els) => els.filter((e) => Number(getComputedStyle(e).opacity) > 0.5 && e.getBoundingClientRect().left >= 0 && e.getBoundingClientRect().right <= 390).length), { timeout: 20_000 }).toBeGreaterThan(5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // The dial is past the edge of the row of views: its tile scrolls into reach, and all four
  // quarters of the day are on screen round it.
  await page.locator('#arrange-modes button[data-arrange="clock"]').click();
  await expect(page.locator(stage)).toHaveAttribute('data-arrange', 'clock');
  await expect(page.locator(stage)).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  const tile = await page.locator('#arrange-modes button[data-arrange="clock"]').boundingBox();
  expect(tile!.x).toBeGreaterThanOrEqual(0);
  expect(tile!.x + tile!.width).toBeLessThanOrEqual(390);
  await expect.poll(async () => page.locator('#marks .mark-tick').evaluateAll((els) => els.filter((e) => /^\d+h$/.test(e.textContent ?? '') && Number(getComputedStyle(e).opacity) > 0.5 && e.getBoundingClientRect().left >= 0 && e.getBoundingClientRect().right <= 390).length), { timeout: 20_000 }).toBe(4);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // The strata stand tall on a phone, with their months on screen beside them. How tall depends on
  // the room the page's own rows leave, and those rows are a little taller or shorter with each
  // machine's fonts: the stack measured 1.28 times its width on the CI machine. So the test asks
  // for clearly taller than wide, not for one machine's number.
  await page.locator('#arrange-modes button[data-arrange="strata"]').click();
  await expect(page.locator(stage)).toHaveAttribute('data-arrange', 'strata');
  await expect(page.locator(stage)).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  const [floorW, stackH] = (await page.locator(stage).getAttribute('data-extent'))!.split(',').map(Number) as [number, number];
  expect(stackH).toBeGreaterThan(floorW * 1.15);
  await expect.poll(async () => page.locator('#marks .mark-tick').evaluateAll((els) => els.filter((e) => Number(getComputedStyle(e).opacity) > 0.5 && e.getBoundingClientRect().left >= 0 && e.getBoundingClientRect().right <= 390).length), { timeout: 20_000 }).toBeGreaterThan(4);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // The ring takes the width of a phone, so its names are written inside it: all six, on screen.
  await page.locator('#arrange-modes button[data-arrange="ties"]').click();
  await expect(page.locator(stage)).toHaveAttribute('data-arrange', 'ties');
  await expect(page.locator(stage)).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  await expect.poll(async () => page.locator('#marks button.mark-name').evaluateAll((els) => els.filter((e) => Number(getComputedStyle(e).opacity) > 0.5 && e.getBoundingClientRect().left >= 0 && e.getBoundingClientRect().right <= 390).length), { timeout: 20_000 }).toBe(6);
  await expect(page.locator('#marks .mark-note')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // The rows keep their numbers on a phone and give up their counts to make room: every number is on screen.
  await page.locator('#arrange-modes button[data-arrange="echoes"]').click();
  await expect(page.locator(stage)).toHaveAttribute('data-arrange', 'echoes');
  await expect(page.locator(stage)).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  const rowCount = await page.locator('#marks button.mark-row').count();
  expect(rowCount).toBeGreaterThanOrEqual(3);
  await expect.poll(async () => page.locator('#marks button.mark-row').evaluateAll((els) => els.filter((e) => Number(getComputedStyle(e).opacity) > 0.5 && e.getBoundingClientRect().left >= 0 && e.getBoundingClientRect().right <= 390).length), { timeout: 20_000 }).toBe(rowCount);
  await expect(page.locator('#marks button.mark-row .mark-note')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // A row's number opens the list under the picture, which is laid out again in the room above it.
  await page.locator('#marks button.mark-row').first().click();
  await expect(page.locator('#repeats')).toBeVisible();
  await expect(page.locator(stage)).toHaveAttribute('data-settled', '1', { timeout: 60_000 });
  const list = await page.locator('#repeats').boundingBox();
  await expect.poll(async () => page.locator('#marks button.mark-row[aria-pressed="true"]').evaluate((e) => e.getBoundingClientRect().bottom), { timeout: 20_000 }).toBeLessThan(list!.y);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.locator('#repeats-close').click();

  await page.locator('#q').fill('satellite orbit');
  await page.locator('#q').press('Enter');
  await expect(page.locator('#results')).toBeVisible();
  await expect(page.locator('#results-list li')).toHaveCount(12);
  const results = await page.locator('#results').boundingBox();
  expect(results!.x).toBeGreaterThanOrEqual(0);
  expect(results!.x + results!.width).toBeLessThanOrEqual(390);
  // What can be taken away from the view has a row of its own under the slider, on screen, and
  // the sheet of results stops above it.
  const foot = await page.locator('.timeline').boundingBox();
  const copy = await page.locator('#copy-link').boundingBox();
  expect(copy!.x).toBeGreaterThanOrEqual(foot!.x);
  expect(copy!.x + copy!.width).toBeLessThanOrEqual(foot!.x + foot!.width);
  expect(copy!.y + copy!.height).toBeLessThanOrEqual(foot!.y + foot!.height);
  expect(foot!.y + foot!.height).toBeLessThanOrEqual(844);
  expect(results!.y + results!.height).toBeLessThanOrEqual(foot!.y);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(w.errors).toEqual([]);
});

/** Waits until the tour has finished the work of step `i`. */
async function tourAt(page: Page, i: number): Promise<void> {
  await expect(page.locator(stage)).toHaveAttribute('data-tour-step', String(i));
  await expect(page.locator(stage)).toHaveAttribute('data-tour-done', String(i), { timeout: 15_000 });
}

test('the guided tour walks the real index, by keyboard and by scrolling', async ({ page }) => {
  test.slow(); // several page loads or steps, each waiting on a software renderer
  const w = watch(page);
  await readyPastIntro(page);
  await page.locator('#tour-open').click();
  await expect(page.locator('#tour')).toBeVisible();
  await expect(page.locator(stage)).toHaveAttribute('data-tour', '1');
  // During the tour the search bar and the panels step aside.
  await expect(page.locator('#search-form')).toBeHidden();
  const card = (i: number) => page.locator(`#tour .tour-step[data-step="${i}"] .tour-card`);

  await tourAt(page, 0);
  await expect(card(0)).toContainText('6,000 messages from an invented history');

  // A point and its neighbours in the index.
  await page.keyboard.press('ArrowDown');
  await tourAt(page, 1);
  expect(Number(await page.locator(stage).getAttribute('data-tour-glow'))).toBeGreaterThanOrEqual(3);

  // The upper layers: a few hundred of the 6,000 points.
  await page.keyboard.press('ArrowDown');
  await tourAt(page, 2);
  const upper = Number(await page.locator(stage).getAttribute('data-tour-glow'));
  expect(upper).toBeGreaterThan(250);
  expect(upper).toBeLessThan(500);
  await expect(card(2)).toContainText(`${upper} of the 6,000`);

  // A real search, replayed in two parts.
  await page.keyboard.press('ArrowDown');
  await tourAt(page, 3);
  await expect(card(3)).toContainText('"sourdough starter hydration"');
  await expect(card(3)).toContainText(/takes \d+ long hops?/);
  await page.keyboard.press('ArrowDown');
  await tourAt(page, 4);
  await expect(page.locator(stage)).toHaveAttribute('data-hits', '12');
  await expect(card(4)).toContainText(/compared \d{2,} messages/);

  // Meaning against keywords.
  await page.locator(`#tour .tour-step[data-step="4"] .tour-nav button`).last().click();
  await tourAt(page, 5);
  await expect(card(5)).toContainText(/\d+ (was|were) found by both, \d+ by meaning only and \d+ by keywords only/);

  // The most repeated instruction, lit wherever it was said.
  await page.keyboard.press('ArrowRight');
  await tourAt(page, 6);
  await expect(card(6)).toContainText('separate sessions');
  expect(Number(await page.locator(stage).getAttribute('data-repeat'))).toBeGreaterThanOrEqual(3);

  // The measured results, with a link to the file they come from.
  await page.keyboard.press('PageDown');
  await tourAt(page, 7);
  const link = page.locator('#tour .tour-link a');
  await expect(link).toHaveAttribute('href', 'https://github.com/ethan-goldstein/loci/blob/main/RESULTS.md');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');

  // Back with the keyboard, and to any step with a dot.
  await page.keyboard.press('ArrowUp');
  await tourAt(page, 6);
  await page.locator('#tour .tour-dot').nth(0).click();
  await tourAt(page, 0);

  // A real scroll moves through the cards too. Let the move back to the first card come to rest first.
  const scrollTop = () => page.evaluate(() => document.getElementById('tour-scroll')!.scrollTop);
  await expect.poll(scrollTop, { timeout: 10_000 }).toBe(0);
  await page.mouse.move(400, 450);
  await page.mouse.wheel(0, 900);
  await expect.poll(scrollTop, { timeout: 10_000 }).toBeGreaterThan(600);
  await tourAt(page, 1);

  // Esc leaves, clears what the tour lit, and gives the page back.
  await page.keyboard.press('Escape');
  await expect(page.locator('#tour')).toBeHidden();
  await expect(page.locator(stage)).toHaveAttribute('data-tour', '0');
  await expect(page.locator(stage)).toHaveAttribute('data-hits', '0');
  await expect(page.locator('#search-form')).toBeVisible();
  // Nothing of the tour is left covering the map.
  expect(await page.evaluate(() => document.elementFromPoint(720, 450)?.closest('#tour') === null)).toBe(true);

  expect(w.requests.filter((u) => u.includes('/api/'))).toEqual([]);
  expect(w.errors).toEqual([]);
});

test('the address can open the tour at a step or run a search, and the welcome panel can start the tour', async ({ page }) => {
  test.slow(); // several page loads or steps, each waiting on a software renderer
  await page.goto('./#tour=2');
  await expect(page.locator(stage)).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  // Asked for by address, so the first-visit welcome does not cover it.
  await expect(page.locator('#intro')).toBeHidden();
  await expect(page.locator('#tour')).toBeVisible();
  await tourAt(page, 2);
  await page.locator('#tour-exit').click();
  await expect(page.locator('#tour')).toBeHidden();

  // The story is asked for the same way, and is not covered by the welcome either.
  await page.goto('./#story=2');
  await page.reload();
  await expect(page.locator(stage)).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(page.locator('#intro')).toBeHidden();
  await expect(page.locator('#story')).toBeVisible();
  await expect(page.locator('#tour')).toBeHidden();
  await expect(page.locator(stage)).toHaveAttribute('data-story-done', '2', { timeout: 15_000 });
  await expect(page.locator(stage)).toHaveAttribute('data-arrange', 'projects');
  await page.locator('#story-exit').click();
  await expect(page.locator('#story')).toBeHidden();

  await page.goto('./#q=satellite%20orbit');
  await page.reload();
  await expect(page.locator(stage)).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(page.locator('#q')).toHaveValue('satellite orbit');
  await expect(page.locator('#results-list li')).toHaveCount(12);

  await page.goto('./');
  await page.reload();
  await expect(page.locator(stage)).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(page.locator('#intro')).toBeVisible();
  await page.locator('#intro button[data-try="tour"]').click();
  await expect(page.locator('#intro')).toBeHidden();
  await expect(page.locator('#tour')).toBeVisible();
  await tourAt(page, 0);
});

test('the tour fits a phone and works with reduced motion', async ({ page }) => {
  test.slow(); // several page loads or steps, each waiting on a software renderer
  const w = watch(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  await readyPastIntro(page);
  await page.locator('#tour-open').click();
  for (let i = 0; i < 8; i++) {
    await tourAt(page, i);
    const box = await page.locator(`#tour .tour-step[data-step="${i}"] .tour-card`).boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(844);
    if (i < 7) await page.locator(`#tour .tour-step[data-step="${i}"] .tour-nav button`).last().click();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // The last card's button ends the tour.
  await page.locator('#tour .tour-step[data-step="7"] .tour-nav button').last().click();
  await expect(page.locator('#tour')).toBeHidden();
  expect(w.errors).toEqual([]);
});

/** Waits until the story has finished the work of step `i`. */
async function storyAt(page: Page, i: number): Promise<void> {
  await expect(page.locator(stage)).toHaveAttribute('data-story-step', String(i));
  await expect(page.locator(stage)).toHaveAttribute('data-story-done', String(i), { timeout: 15_000 });
}

test('the story of this history: a view for each card, and every number counted in the page', async ({ page }) => {
  test.slow(); // eight views, each laid out on a software renderer, and a reload
  const w = watch(page);
  await readyPastIntro(page);
  const canvas = page.locator(stage);
  // Something for the story to give back: another view, other colours and one project shown alone.
  await page.keyboard.press('2');
  await expect(canvas).toHaveAttribute('data-arrange', 'timeline');
  await page.locator('#color-modes button[data-color="time"]').click();
  await page.locator('#legend button').nth(1).click();
  await expect(page.locator('#legend button[aria-pressed="true"]')).toHaveCount(1);
  const address = () => page.evaluate(() => location.hash);
  await expect.poll(address).toBe('#view=timeline&color=time&project=1&n=6000');

  await page.locator('#story-open').click();
  await expect(page.locator('#story')).toBeVisible();
  await expect(canvas).toHaveAttribute('data-story', '1');
  // The story has the page to itself: the search bar and the panels step aside, and the tour stays shut.
  await expect(page.locator('#search-form')).toBeHidden();
  await expect(page.locator('#tour')).toBeHidden();
  await expect(canvas).toHaveAttribute('data-tour', '0');
  // This history was never sorted, so there is no card about how sure the sorting is.
  await expect(page.locator('#story .tour-step')).toHaveCount(8);
  const card = (i: number) => page.locator(`#story .tour-step[data-step="${i}"] .tour-card`);
  /** The whole number a card says where `pattern` has its group, without the thousands commas. */
  const number = async (i: number, pattern: RegExp) => Number(((await card(i).textContent())?.match(pattern)?.[1] ?? 'none').replace(/,/g, ''));
  const lit = async () => Number(await canvas.getAttribute('data-story-glow'));

  // Everything, on the map: every project is back, each in its own colour, and nothing is lit.
  await storyAt(page, 0);
  await expect(canvas).toHaveAttribute('data-arrange', 'map');
  await expect(canvas).toHaveAttribute('data-color', 'project');
  await expect(page.locator('#legend button[aria-pressed="true"]')).toHaveCount(0);
  await expect(card(0)).toContainText('6,000 chunks from 378 conversations in 6 projects, over 264 days: 2026-01-05 to 2026-09-25.');
  await expect(card(0)).toContainText('invented for the demo');
  expect(await lit()).toBe(0);

  // The busiest week, on the timeline. As many points are lit as the card counts.
  await page.keyboard.press('ArrowDown');
  await storyAt(page, 1);
  await expect(canvas).toHaveAttribute('data-arrange', 'timeline');
  const week = await number(1, /were the busiest: ([\d,]+) chunks/);
  expect(week).toBeGreaterThan(0);
  expect(await lit()).toBe(week);
  expect(await number(1, /A typical week had ([\d,]+)\./)).toBeLessThan(week);

  // The largest project, among the islands. Its island carries the same count under its name.
  await page.keyboard.press('ArrowDown');
  await storyAt(page, 2);
  await expect(canvas).toHaveAttribute('data-arrange', 'projects');
  await expect(card(2)).toContainText('garden is the largest project: 1,065 chunks, 18% of everything. The three largest hold 52% between them.');
  await expect(page.locator('#marks .mark-name').filter({ hasText: 'garden' })).toContainText('1,065');
  expect(await lit()).toBe(0);

  // The longest conversation, among the discs: its chunks are the ones lit.
  await page.keyboard.press('ArrowDown');
  await storyAt(page, 3);
  await expect(canvas).toHaveAttribute('data-arrange', 'sessions');
  const longest = await number(3, /The longest conversation has ([\d,]+) chunks/);
  expect(longest).toBeGreaterThan(1);
  expect(await lit()).toBe(longest);

  // The busiest hour, on the dial: the share the card gives is the share of the points lit.
  await page.keyboard.press('ArrowDown');
  await storyAt(page, 4);
  await expect(canvas).toHaveAttribute('data-arrange', 'clock');
  await expect(card(4)).toContainText(/starts at \d\d:00 \(UTC\)/);
  expect(Math.round((100 * (await lit())) / 6000)).toBe(await number(4, /\): (\d+)% of all chunks/));

  // The two projects with the most between them, on the ring.
  await page.keyboard.press('ArrowDown');
  await storyAt(page, 5);
  await expect(canvas).toHaveAttribute('data-arrange', 'ties');
  await expect(card(5)).toContainText(/\w+ and \w+ are the closest pair: [\d,]+ links/);
  const pair = await number(5, /closest pair: ([\d,]+) links/);
  const cross = await number(5, /In all, ([\d,]+) of/);
  const links = await number(5, /of ([\d,]+) links join/);
  expect(pair).toBeGreaterThan(0);
  expect(pair).toBeLessThan(cross);
  expect(cross).toBeLessThan(links);
  // Two of six projects are lit: more than one of them, fewer than all.
  expect(await lit()).toBeGreaterThan(1065);
  expect(await lit()).toBeLessThan(6000);

  // What keeps coming back, in rows: the top row is lit and marked.
  await page.keyboard.press('ArrowDown');
  await storyAt(page, 6);
  await expect(canvas).toHaveAttribute('data-arrange', 'echoes');
  await expect(card(6)).toContainText(/\d+ things have been said again and again in separate conversations/);
  expect(await number(6, /came up in ([\d,]+) conversations/)).toBeGreaterThanOrEqual(3);
  expect(await lit()).toBeGreaterThanOrEqual(3);
  const top = page.locator('#marks .mark-row[aria-pressed="true"]');
  await expect(top).toHaveCount(1);
  await expect(top).toContainText('#1');
  const told = (await page.locator('#story .tour-card').allTextContents()).join(' ');

  // The last card is back on the map with nothing lit.
  await page.keyboard.press('ArrowDown');
  await storyAt(page, 7);
  await expect(canvas).toHaveAttribute('data-arrange', 'map');
  expect(await lit()).toBe(0);
  await expect(page.locator('#marks .mark-row[aria-pressed="true"]')).toHaveCount(0);
  // Number keys choose a view when the page is the visitor's own. Here the cards choose.
  await page.keyboard.press('3');
  await expect(canvas).toHaveAttribute('data-arrange', 'map');
  // The address goes on saying what the page showed before the story borrowed it.
  expect(await address()).toBe('#view=timeline&color=time&project=1&n=6000');

  // A dot goes to any card.
  await page.locator('#story .tour-dot').nth(1).click();
  await storyAt(page, 1);
  await expect(canvas).toHaveAttribute('data-arrange', 'timeline');
  expect(await lit()).toBe(week);

  // Esc gives back the view, the colours and the project the story was opened over.
  await page.keyboard.press('Escape');
  await expect(page.locator('#story')).toBeHidden();
  await expect(canvas).toHaveAttribute('data-story', '0');
  await expect(canvas).toHaveAttribute('data-story-glow', '0');
  await expect(canvas).toHaveAttribute('data-arrange', 'timeline');
  await expect(canvas).toHaveAttribute('data-color', 'time');
  await expect(page.locator('#legend button').nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#legend button[aria-pressed="true"]')).toHaveCount(1);
  await expect(page.locator('#search-form')).toBeVisible();
  expect(await page.evaluate(() => document.elementFromPoint(720, 450)?.closest('#story') === null)).toBe(true);
  // What the page remembers is the visitor's choice, not a view the story passed through.
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('loci.view') ?? '{}'))).toMatchObject({ arrange: 'timeline', color: 'time' });
  await expect.poll(address).toBe('#view=timeline&color=time&project=1&n=6000');

  // The cards count what was said and never quote it: none of the repeated things is on any card.
  await page.locator('#open-repeats').click();
  await expect(page.locator('#repeats')).toBeVisible();
  await expect(page.locator('#repeats-list .hit-text').first()).toBeVisible();
  const repeated = await page.locator('#repeats-list .hit-text').allTextContents();
  expect(repeated.length).toBeGreaterThanOrEqual(8);
  for (const text of repeated) expect(told).not.toContain(text.trim().slice(0, 24));
  await page.keyboard.press('Escape');

  // The address can ask for the story at a card: under an open page, and on one just loading.
  await page.evaluate(() => {
    location.hash = '#story=4';
  });
  await expect(page.locator('#story')).toBeVisible();
  await storyAt(page, 4);
  await expect(canvas).toHaveAttribute('data-arrange', 'clock');
  await page.reload();
  await expect(canvas).toHaveAttribute('data-ready', '1', { timeout: 30_000 });
  await expect(page.locator('#story')).toBeVisible();
  await storyAt(page, 4);
  await expect(canvas).toHaveAttribute('data-arrange', 'clock');
  await page.locator('#story-exit').click();
  await expect(page.locator('#story')).toBeHidden();
  await expect(canvas).toHaveAttribute('data-arrange', 'timeline');

  expect(w.requests.filter((u) => u.includes('/api/'))).toEqual([]);
  expect(w.errors).toEqual([]);
});

test('the story fits a phone and works with reduced motion, with each view above its card', async ({ page }) => {
  test.slow(); // eight views, each laid out on a software renderer
  const w = watch(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  await readyPastIntro(page);
  const canvas = page.locator(stage);
  await page.locator('#story-open').click();
  const views = ['map', 'timeline', 'projects', 'sessions', 'clock', 'ties', 'echoes', 'map'];
  for (let i = 0; i < views.length; i++) {
    await storyAt(page, i);
    await expect(canvas).toHaveAttribute('data-arrange', views[i]!);
    const box = await page.locator(`#story .tour-step[data-step="${i}"] .tour-card`).boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(844);
    // The card is a sheet along the bottom. The names and dates of its view are written in the
    // room above it, inside the screen: none is under the card or off an edge.
    const shown = () =>
      page.locator('#marks .mark').evaluateAll((els) =>
        els
          .filter((e) => getComputedStyle(e).display !== 'none' && Number(getComputedStyle(e).opacity) > 0.5)
          .map((e) => e.getBoundingClientRect())
          .map((r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom })),
      );
    if (views[i] !== 'map') await expect.poll(async () => (await shown()).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(6);
    for (const mark of await shown()) {
      expect(mark.bottom).toBeLessThanOrEqual(box!.y);
      expect(mark.top).toBeGreaterThanOrEqual(56);
      expect(mark.left).toBeGreaterThanOrEqual(0);
      expect(mark.right).toBeLessThanOrEqual(390);
    }
    if (i < views.length - 1) await page.locator(`#story .tour-step[data-step="${i}"] .tour-nav button`).last().click();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // The last card's button ends the story and gives the map back.
  await page.locator(`#story .tour-step[data-step="${views.length - 1}"] .tour-nav button`).last().click();
  await expect(page.locator('#story')).toBeHidden();
  await expect(canvas).toHaveAttribute('data-arrange', 'map');
  await expect(page.locator('#search-form')).toBeVisible();
  expect(w.errors).toEqual([]);
});
