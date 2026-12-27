// A program that clears its terminal (an agent compacting) must not take the
// conversation off the phone, move a reader, or leave the view on blank rows.
//   bun run vite --port 5199 --strictPort --host 127.0.0.1 &
//   bun tests/scroll-harness/compaction.mjs
import { chromium, devices } from 'playwright';

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const browser = await chromium.launch();
const history = Array.from({ length: 400 }, (_, i) => `conversation row ${i} says something`);
const compacted = ['\u2500'.repeat(30), ' Server compacted 202K to 76K', '', 'prompt box'];

for (const reading of [false, true]) {
  const page = await (await browser.newContext({ ...devices['Pixel 7'] })).newPage();
  await page.goto('http://127.0.0.1:5199/tests/scroll-harness/');
  await page.waitForFunction(() => !!window.__setFrame && !!document.querySelector('.term-content'));
  const frame = async (lines) => {
    await page.evaluate((text) => window.__setFrame(text, 'plain'), lines.join('\n'));
    await page.waitForTimeout(150);
  };
  const state = () => page.evaluate(() => {
    const el = document.querySelector('.term-content');
    const top = el.getBoundingClientRect().top;
    const visible = [...document.querySelectorAll('.ansi-line')].filter((row) => {
      const box = row.getBoundingClientRect();
      return box.bottom > top && box.top < top + el.clientHeight;
    });
    return {
      rows: Number(document.querySelector('.term-screen').dataset.terminalRowCount),
      gap: el.scrollHeight - el.scrollTop - el.clientHeight,
      visible: visible.map((row) => row.textContent),
    };
  });
  await frame(history);
  if (reading) {
    await page.evaluate(() => {
      const el = document.querySelector('.term-content');
      for (const top of [el.scrollTop - 900, el.scrollTop - 1800]) {
        el.scrollTop = top;
        el.dispatchEvent(new Event('scroll'));
      }
    });
    await page.waitForTimeout(200);
  }
  const before = await state();
  await frame(compacted);
  const after = await state();
  const mode = reading ? 'reading back' : 'at the bottom';
  check(`${mode}: history kept`, after.rows > 400, `rows ${before.rows} -> ${after.rows}`);
  if (reading) check(`${mode}: view did not move`, after.visible[3] === before.visible[3], after.visible[3]);
  else {
    check(`${mode}: still at the bottom`, after.gap < 2, `gap ${after.gap}`);
    check(`${mode}: screen is full of text, not blank`, after.visible.filter((row) => row.trim()).length > 20 && after.visible.some((row) => row.includes('compacted')));
    if (process.env.PROOF) await page.screenshot({ path: `${process.env.PROOF}/compaction.png` });
  }
  for (let turn = 1; turn <= 30; turn += 1) await frame([...compacted.slice(0, 3), ...Array.from({ length: turn }, (_, i) => `new reply ${i}`), 'prompt box']);
  const later = await state();
  check(`${mode}: new output continues below`, later.rows === after.rows + 30, `rows ${later.rows}`);
}
await browser.close();
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
