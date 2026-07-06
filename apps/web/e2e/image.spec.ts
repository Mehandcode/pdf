// WS2 e2e: insert an image into a PDF — upload asset, place, move, save, reload persists.
import zlib from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import { createProject, makeFixturePdf, registerUser, waitForEditorLoaded } from './helpers';

// Minimal valid solid-gray RGB PNG of a given size (real footprint for drag hit-testing).
function crc32(buf: Buffer): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([len, typeBuf, data, crc]);
}
function makePng(w: number, h: number): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 0x80)]);
  const idat = zlib.deflateSync(Buffer.concat(Array.from({ length: h }, () => row)));
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

interface StoredObject {
  id: string;
  type: string;
  page: number;
  bounds: { x: number; y: number; width: number; height: number };
}

function readObjects(page: Page): Promise<StoredObject[]> {
  return page.evaluate(() => (window as unknown as { __pdfsuite: { objects(): StoredObject[] } }).__pdfsuite.objects());
}

test.describe('WS2 image insertion', () => {
  test('upload → place → move → save → reload persists', async ({ page }) => {
    await page.goto('/login');
    await registerUser(page.request, `e2e-img-${Date.now()}@example.com`);
    const pdf = await makeFixturePdf(1);
    const projectId = await createProject(page, 'Image project', pdf, 1);
    await page.goto(`/project/${projectId}`);
    await waitForEditorLoaded(page);

    // Enter Image mode.
    await page.getByTestId('tool-image').click();
    await expect(page.getByTestId('tool-image')).toHaveAttribute('aria-pressed', 'true');

    // Upload a PNG asset (set files on the hidden toolbar input directly).
    await page
      .locator('.annotate-toolbar input[type=file]')
      .setInputFiles({ name: 'box.png', mimeType: 'image/png', buffer: makePng(120, 80) });
    await expect(page.getByText('Click the page to place it.')).toBeVisible();

    // Place it at the page center.
    const shell = page.locator('[data-page-index="0"]');
    await expect(shell).toBeVisible();
    const box = (await shell.boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await page.mouse.click(cx, cy);

    // One object created + one <img> rendered in the object layer.
    await expect.poll(async () => (await readObjects(page)).length).toBe(1);
    await expect(page.locator('[data-testid="object-layer-0"] img')).toHaveCount(1);
    const before = (await readObjects(page))[0];
    expect(before.type).toBe('image');
    expect(before.page).toBe(0);

    await page.screenshot({ path: '/tmp/claude-1000/-home-dominic-projects-pdf/3c230977-cb61-421b-b896-e6d5652085ad/scratchpad/e2e-image-placed.png' });

    // Drag it (down on the image, move, up) → bounds change.
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 45, cy + 30, { steps: 6 });
    await page.mouse.up();
    const moved = (await readObjects(page))[0];
    expect(moved.bounds.x).not.toBeCloseTo(before.bounds.x, 1);

    // Save + reload → the object (and its <img>) persist.
    await page.getByTestId('save').click();
    await expect(page.getByTestId('save')).toHaveText('Save');
    await page.reload();
    await waitForEditorLoaded(page);
    await expect.poll(async () => (await readObjects(page)).length).toBe(1);
    await expect(page.locator('[data-testid="object-layer-0"] img')).toHaveCount(1);
  });

  test('opens an image FILE as a 1-page document and renders it', async ({ page }) => {
    await page.goto('/login');
    await registerUser(page.request, `e2e-imgdoc-${Date.now()}@example.com`);
    await page.goto('/');

    // Create a project from an image via the real create form (exercises useCreateProject's image
    // branch on the client and wrapImageAsPdf on load).
    await page
      .locator('.create-project input[type=file]')
      .setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: makePng(200, 150) });
    await page.locator('.create-project input[type=text]').fill('Photo project');
    await page.getByRole('button', { name: 'Create project' }).click();

    // It navigates into the editor and loads (proves the wrapped image parsed as a valid PDF).
    await waitForEditorLoaded(page);
    await expect(page.getByTestId('page-total')).toHaveText('/ 1');
    await expect(page.locator('[data-page-index="0"]')).toBeVisible();
    await page.screenshot({ path: '/tmp/claude-1000/-home-dominic-projects-pdf/3c230977-cb61-421b-b896-e6d5652085ad/scratchpad/e2e-image-doc.png' });
  });
});
