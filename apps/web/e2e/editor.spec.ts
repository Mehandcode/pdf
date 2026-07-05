// Core editor e2e (Stage 2/3 acceptance): open a project, scroll/jump, back/forward, draw a pen
// stroke + a rect, Save, reload — annotations reappear with identical PDF-point coordinates.
import { expect, test } from '@playwright/test';
import {
  createProject,
  makeFixturePdf,
  readAnnotations,
  registerUser,
  waitForEditorLoaded,
  type StoredAnnotation,
} from './helpers';

const PAGE_COUNT = 5;

test.describe('editor core flow', () => {
  test('open → navigate (jump/back/forward) → draw pen + rect → save → reload → same coordinates', async ({
    page,
  }) => {
    // ---- bootstrap: register + create a project via the API (same origin/cookies as the app) ----
    await page.goto('/login');
    await registerUser(page.request, `e2e-${Date.now()}@example.com`);
    const pdf = await makeFixturePdf(PAGE_COUNT);
    const projectId = await createProject(page, 'E2E project', pdf, PAGE_COUNT);

    // ---- open the editor ----
    await page.goto(`/project/${projectId}`);
    await waitForEditorLoaded(page);
    await expect(page.getByTestId('page-total')).toHaveText(`/ ${PAGE_COUNT}`);
    await expect(page.getByTestId('nav-back')).toBeDisabled();

    // ---- scroll: wheel down moves the current page indicator forward ----
    const scroller = page.getByTestId('viewer-scroll');
    await scroller.hover();
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 600);
    await expect
      .poll(() => page.evaluate(() => window.__pdfsuite!.currentPage()))
      .toBeGreaterThan(0);

    // ---- jump to page 4 via the jump input (history-pushing navigation) ----
    await page.getByTestId('page-jump-input').fill('4');
    await page.getByTestId('page-jump-input').press('Enter');
    await expect.poll(() => page.evaluate(() => window.__pdfsuite!.currentPage())).toBe(3);
    await expect(page).toHaveURL(/#page=4$/);

    // ---- back / forward document navigation ----
    await expect(page.getByTestId('nav-back')).toBeEnabled();
    await page.getByTestId('nav-back').click();
    await expect.poll(() => page.evaluate(() => window.__pdfsuite!.currentPage())).not.toBe(3);
    await expect(page.getByTestId('nav-forward')).toBeEnabled();
    await page.getByTestId('nav-forward').click();
    await expect.poll(() => page.evaluate(() => window.__pdfsuite!.currentPage())).toBe(3);

    // ---- keyboard nav + browser-history mirror (§4.5) ----
    await scroller.click({ position: { x: 5, y: 5 } }); // focus the viewer surface
    await page.keyboard.press('End'); // jump to last page (history-pushing)
    await expect.poll(() => page.evaluate(() => window.__pdfsuite!.currentPage())).toBe(PAGE_COUNT - 1);
    await expect(page).toHaveURL(new RegExp(`#page=${PAGE_COUNT}$`));
    await page.goBack(); // browser back mirrors the jump entry
    await expect.poll(() => page.evaluate(() => window.__pdfsuite!.currentPage())).toBe(3);

    // ---- return to page 1 and draw ----
    await page.getByTestId('page-jump-input').fill('1');
    await page.getByTestId('page-jump-input').press('Enter');
    await expect.poll(() => page.evaluate(() => window.__pdfsuite!.currentPage())).toBe(0);

    const shell = page.locator('[data-page-index="0"]');
    await expect(shell).toBeVisible();
    const box = (await shell.boundingBox())!;

    // Pen stroke (free plan tool).
    await page.getByTestId('tool-pen').click();
    await page.mouse.move(box.x + 60, box.y + 80);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) {
      await page.mouse.move(box.x + 60 + i * 14, box.y + 80 + Math.sin(i) * 18, { steps: 2 });
    }
    await page.mouse.up();
    await expect.poll(async () => (await readAnnotations(page)).length).toBe(1);

    // Rectangle.
    await page.getByTestId('tool-rect').click();
    await page.mouse.move(box.x + 90, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x + 220, box.y + 290, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => (await readAnnotations(page)).length).toBe(2);

    // Per-page undo/redo round-trip (toolbar buttons).
    await page.getByTestId('undo').click();
    await expect.poll(async () => (await readAnnotations(page)).length).toBe(1);
    await page.getByTestId('redo').click();
    await expect.poll(async () => (await readAnnotations(page)).length).toBe(2);

    const before = await readAnnotations(page);
    const pen = before.find((a) => a.tool === 'pen')!;
    const rect = before.find((a) => a.tool === 'rect')!;
    expect(pen.page).toBe(0);
    expect(rect.page).toBe(0);
    expect(pen.pointsOrBounds.type).toBe('points');
    expect(rect.pointsOrBounds.type).toBe('bounds');
    // Coordinates are PDF points inside the 400x500 fixture page.
    if (rect.pointsOrBounds.type === 'bounds') {
      expect(rect.pointsOrBounds.x).toBeGreaterThan(0);
      expect(rect.pointsOrBounds.x + rect.pointsOrBounds.width).toBeLessThan(400);
      expect(rect.pointsOrBounds.y).toBeGreaterThan(0);
      expect(rect.pointsOrBounds.y + rect.pointsOrBounds.height).toBeLessThan(500);
    }

    // Sidebar lists both annotations.
    await page.getByTestId('toggle-sidebar').click();
    await expect(page.getByTestId('annotation-row')).toHaveCount(2);

    // ---- save ----
    await expect(page.getByTestId('save')).toHaveText('Save*'); // dirty marker
    await page.getByTestId('save').click();
    await expect(page.getByTestId('save')).toHaveText('Save');

    // ---- reload: annotations reappear at identical PDF coordinates ----
    await page.reload();
    await waitForEditorLoaded(page);
    await expect.poll(async () => (await readAnnotations(page)).length).toBe(2);
    const after = await readAnnotations(page);

    const normalize = (list: StoredAnnotation[]): StoredAnnotation[] =>
      [...list].sort((a, b) => (a.id < b.id ? -1 : 1));
    const beforeSorted = normalize(before).map((a) => ({ id: a.id, tool: a.tool, page: a.page, geo: a.pointsOrBounds }));
    const afterSorted = normalize(after).map((a) => ({ id: a.id, tool: a.tool, page: a.page, geo: a.pointsOrBounds }));
    expect(afterSorted).toEqual(beforeSorted);

    // And they render: the annotation canvas on page 1 has painted pixels.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const canvas = document.querySelector<HTMLCanvasElement>(
            '[data-page-index="0"] canvas.annotation-canvas',
          );
          if (!canvas || canvas.width === 0) return false;
          const ctx = canvas.getContext('2d');
          if (!ctx) return false;
          const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          for (let i = 3; i < data.length; i += 4) {
            if (data[i] !== 0) return true;
          }
          return false;
        }),
      )
      .toBe(true);
  });

  test('free plan gates premium tools with an upsell', async ({ page }) => {
    await page.goto('/login');
    await registerUser(page.request, `e2e-gate-${Date.now()}@example.com`);
    const pdf = await makeFixturePdf(1);
    const projectId = await createProject(page, 'Gate project', pdf, 1);
    await page.goto(`/project/${projectId}`);
    await waitForEditorLoaded(page);

    // Premium-only tool shows the upsell dialog instead of activating (free plan).
    await page.getByTestId('tool-link').click();
    await expect(page.getByRole('dialog', { name: 'Premium tool' })).toBeVisible();
    await page.getByRole('button', { name: 'Not now' }).click();

    // Free tool still activates.
    await page.getByTestId('tool-pen').click();
    await expect(page.getByTestId('tool-pen')).toHaveAttribute('aria-pressed', 'true');
  });
});
