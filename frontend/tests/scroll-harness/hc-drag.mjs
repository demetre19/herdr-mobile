// HcView hold-and-drag E2E on a touch phone: reorder pinned cards, workspaces
// and sessions, keep the order across a reload, and open the hold menu.
//   bun run vite --port 5199 --strictPort --host 127.0.0.1 &
//   bun tests/scroll-harness/hc-drag.mjs
import { chromium, devices } from 'playwright';

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const browser = await chromium.launch();
const context = await browser.newContext({ ...devices['Pixel 7'] });
const page = await context.newPage();
page.on('pageerror', (error) => check('no page error', false, error.message));
await page.goto('http://127.0.0.1:5199/tests/scroll-harness/hc.html?many');
await page.waitForSelector('.workspace-card summary');
const cdp = await context.newCDPSession(page);

const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', {
  type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }],
});
async function hold(from, to, { wait = 520 } = {}) {
  await from.scrollIntoViewIfNeeded();
  const a = await from.boundingBox();
  const x = a.x + a.width * 0.4;
  const y = a.y + a.height / 2;
  await touch('touchStart', x, y);
  await page.waitForTimeout(wait);
  if (to) {
    const b = await to.boundingBox();
    const target = b.y + (b.y < a.y ? 6 : b.height - 6);
    for (let step = 1; step <= 12; step += 1) {
      await touch('touchMove', x, y + ((target - y) * step) / 12);
      await page.waitForTimeout(16);
    }
  }
  await touch('touchEnd');
  await page.waitForTimeout(120);
}
const keys = (list) => page.locator(`[data-drag-list="${list}"]`).evaluateAll((els) => els.map((el) => el.dataset.dragKey));
const card = (list, index) => page.locator(`[data-drag-list="${list}"]`).nth(index);
const spaces = 'spaces:laptop:';

// Expanded workspaces are taller than the screen: the target is reached by
// resting the finger at the top edge.
let before = await keys(spaces);
{
  const from = card(spaces, 2).locator('summary');
  await from.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 500));
  const box = await from.boundingBox();
  await touch('touchStart', box.x + 100, box.y + 20);
  await page.waitForTimeout(520);
  for (let y = box.y + 20; y > 60; y -= 30) await touch('touchMove', box.x + 100, y);
  await page.waitForTimeout(1500);
  if (process.env.PROOF) await page.screenshot({ path: `${process.env.PROOF}/dragging.png` });
  await touch('touchEnd');
  await page.waitForTimeout(150);
  check('tall workspace dragged to the top by edge scrolling', (await keys(spaces))[0] === before[2], (await keys(spaces)).join());
}
const inside = `in:${before[2]}`;
await page.evaluate(() => { for (const el of document.querySelectorAll('details')) el.open = false; });
await page.waitForTimeout(100);
before = await keys(spaces);
await hold(card(spaces, 2).locator('summary'), card(spaces, 0).locator('summary'));
check('workspace dragged to the top', (await keys(spaces))[0] === before[2], (await keys(spaces)).join());
check('drag does not open the menu', await page.locator('#hc-view-menu').count() === 0);
check('drag does not toggle the workspace', await card(spaces, 0).evaluate((el) => !el.open));
await page.evaluate(() => { for (const el of document.querySelectorAll('details')) el.open = true; });
await page.waitForTimeout(100);

before = await keys(inside);
await hold(card(inside, 0).locator('.agent-open'), card(inside, 2).locator('.agent-open'));
check('session dragged down inside its workspace', (await keys(inside)).join() === [before[1], before[2], before[0]].join(), (await keys(inside)).join());

for (const index of [0, 0, 0]) await page.locator(`section:not([aria-label="Pinned"]) .agent-pin`).nth(index).click();
before = await keys('pinned-agents');
await hold(card('pinned-agents', 2).locator('.agent-open'), card('pinned-agents', 0).locator('.agent-open'));
const pinned = await keys('pinned-agents');
check('pinned session dragged to the top', pinned.join() === [before[2], before[0], before[1]].join(), pinned.join());

const order = await keys(spaces);
await page.reload();
await page.waitForSelector('.workspace-card summary');
check('order survives a reload', (await keys('pinned-agents')).join() === pinned.join() && (await keys(spaces)).join() === order.join());

const scrollBefore = await page.evaluate(() => scrollY);
await hold(card('pinned-agents', 0).locator('.agent-open'), card('pinned-agents', 2).locator('.agent-open'), { wait: 40 });
check('a quick swipe scrolls instead of dragging', (await keys('pinned-agents')).join() === pinned.join(), `scrolled ${await page.evaluate(() => scrollY) - scrollBefore}`);

await page.evaluate(() => scrollTo(0, 0));
await hold(card('pinned-agents', 0).locator('.agent-open'));
check('hold and release opens the menu', await page.locator('#hc-view-menu').isVisible());
check('hold does not open the session', await page.evaluate(() => window.__opened || 0) === 0);
await page.screenshot({ path: process.env.PROOF ? `${process.env.PROOF}/menu.png` : 'tests/scroll-harness/hc-menu.png' });
await page.locator('#hc-view-menu').getByRole('button', { name: 'Cancel' }).click();
await card('pinned-agents', 0).locator('.agent-open').tap();
check('a tap still opens the session', await page.evaluate(() => window.__opened) === 1);

const tones = await page.locator('.section-heading .machine-tag').evaluateAll((els) => els.map((el) => getComputedStyle(el).color));
check('each computer has its own colour', new Set(tones).size === 2, tones.join(' '));
if (process.env.PROOF) await page.screenshot({ path: `${process.env.PROOF}/list.png` });

// A list longer than the screen: holding a card at the edge scrolls it along.
const first = card('pinned-agents', 0).locator('.agent-open');
const box = await first.boundingBox();
await touch('touchStart', box.x + 100, box.y + 20);
await page.waitForTimeout(520);
const height = page.viewportSize().height;
for (let y = box.y + 20; y < height - 20; y += 40) await touch('touchMove', box.x + 100, y);
await touch('touchMove', box.x + 100, height - 20);
await page.waitForTimeout(500);
check('dragging to the edge scrolls', await page.evaluate(() => scrollY) > 50, `scrollY=${await page.evaluate(() => scrollY)}`);
await touch('touchEnd');

await browser.close();
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
