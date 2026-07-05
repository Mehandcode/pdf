// e2e helpers: fixture PDF generation (pdf-lib, vector-only so pdf.js needs no font assets) and
// API bootstrap (register a user + create a project through the same proxy origin the app uses).
import type { APIRequestContext, BrowserContext, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { PDFDocument, rgb } from 'pdf-lib';

export const ORIGIN = 'http://localhost:5173';

/** A deterministic 5-page, 400x500pt PDF drawn with vector ops only (no fonts). */
export async function makeFixturePdf(pageCount = 5): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([400, 500]);
    // Distinct rectangle per page so rendered pages differ visually.
    page.drawRectangle({
      x: 40 + i * 20,
      y: 380 - i * 40,
      width: 120,
      height: 60,
      borderWidth: 3,
      borderColor: rgb(0.2, 0.35, 0.9),
    });
    page.drawLine({
      start: { x: 30, y: 40 },
      end: { x: 370, y: 40 + i * 15 },
      thickness: 2,
    });
  }
  return Buffer.from(await doc.save());
}

async function csrfToken(context: BrowserContext): Promise<string> {
  const cookies = await context.cookies(ORIGIN);
  const csrf = cookies.find((c) => c.name === 'csrf');
  if (!csrf) throw new Error('csrf cookie not set — register/login first');
  return decodeURIComponent(csrf.value);
}

export async function registerUser(
  request: APIRequestContext,
  email: string,
  password = 'correct-horse-battery',
  displayName = 'E2E Tester',
): Promise<void> {
  const res = await request.post('/api/auth/register', {
    headers: { Origin: ORIGIN },
    data: { email, password, displayName },
  });
  expect(res.ok(), `register failed: ${res.status()} ${await res.text()}`).toBe(true);
}

export async function createProject(
  page: Page,
  name: string,
  pdfBytes: Buffer,
  pageCount: number,
): Promise<string> {
  const token = await csrfToken(page.context());
  const placeholderDocId = '99999999-9999-4999-8999-999999999999';
  const payload = {
    name,
    pages: Array.from({ length: pageCount }, (_, sourcePageIndex) => ({
      id: crypto.randomUUID(),
      documentId: placeholderDocId,
      sourcePageIndex,
      rotation: 0,
    })),
    annotations: [],
    settings: {},
    docMetadata: {},
    schemaVersion: 1,
  };
  const res = await page.request.post('/api/projects', {
    headers: { Origin: ORIGIN, 'X-CSRF-Token': token },
    multipart: {
      payload: JSON.stringify(payload),
      document: { name: 'fixture.pdf', mimeType: 'application/pdf', buffer: pdfBytes },
    },
  });
  expect(res.ok(), `create project failed: ${res.status()} ${await res.text()}`).toBe(true);
  const dto = (await res.json()) as { id: string };
  return dto.id;
}

export interface StoredAnnotation {
  id: string;
  page: number;
  tool: string;
  pointsOrBounds:
    | { type: 'points'; points: { x: number; y: number }[] }
    | { type: 'bounds'; x: number; y: number; width: number; height: number }
    | { type: 'quads'; rects: unknown[] };
}

export function readAnnotations(page: Page): Promise<StoredAnnotation[]> {
  return page.evaluate(() => (window.__pdfsuite ? (window.__pdfsuite.annotations() as never[]) : []));
}

export async function waitForEditorLoaded(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => Boolean(window.__pdfsuite?.loaded())), { timeout: 30_000 })
    .toBe(true);
  // First page raster must be painted (canvas backing store allocated).
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const canvas = document.querySelector<HTMLCanvasElement>('[data-page-index="0"] canvas.pdf-canvas');
          return canvas ? canvas.width : 0;
        }),
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
}
