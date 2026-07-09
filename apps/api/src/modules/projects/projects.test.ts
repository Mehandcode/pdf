import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PLAN_LIMITS } from '@pdfsuite/shared';
import type { ProjectPayload } from '@pdfsuite/shared';
import { billingAccounts, projectAssets } from '../../db/schema';
import {
  authedRequest,
  buildMultipart,
  closeTestApp,
  makeTestApp,
  registerTestUser,
  type TestApp,
} from '../../test/helpers';
import { corruptPdfBytes, loadEncryptedPdfFixture, makeOversizedPdf, makePdf } from '../../test/fixtures/pdf';

function payloadForPages(pageCount: number, placeholderDocId = randomUUID()): ProjectPayload {
  return {
    name: 'My Project',
    pages: Array.from({ length: pageCount }, (_, i) => ({
      id: randomUUID(),
      documentId: placeholderDocId,
      sourcePageIndex: i,
      rotation: 0 as const,
    })),
    annotations: [],
    objects: [],
    settings: {},
    docMetadata: {},
    schemaVersion: 1 as const,
  };
}

async function createProjectWithPages(t: TestApp, session: { sid: string; csrf: string }, pageCount: number) {
  const bytes = await makePdf(pageCount);
  const { body, contentType } = buildMultipart(
    [{ name: 'payload', value: JSON.stringify(payloadForPages(pageCount)) }],
    { name: 'document', filename: 'test.pdf', contentType: 'application/pdf', content: bytes },
  );
  return t.app.inject(
    authedRequest(session, {
      method: 'POST',
      url: '/api/projects',
      payload: body,
      headers: { 'content-type': contentType },
    }),
  );
}

/** Directly flips a test user's billing row to an active premium plan (no Stripe round-trip needed). */
async function promoteToPremium(t: TestApp, userId: string): Promise<void> {
  await t.dbHandle.db
    .update(billingAccounts)
    .set({ plan: 'premium', status: 'active', currentPeriodEnd: null })
    .where(eq(billingAccounts.userId, userId));
}

const PNG_1x1_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
function pngBytes(): Buffer {
  return Buffer.from(PNG_1x1_B64, 'base64');
}

async function uploadAsset(
  t: TestApp,
  session: { sid: string; csrf: string },
  projectId: string,
  content: Buffer = pngBytes(),
  contentTypeHeader = 'image/png',
) {
  const { body, contentType } = buildMultipart([], {
    name: 'asset',
    filename: 'i.png',
    contentType: contentTypeHeader,
    content,
  });
  return t.app.inject(
    authedRequest(session, {
      method: 'POST',
      url: `/api/projects/${projectId}/assets`,
      payload: body,
      headers: { 'content-type': contentType },
    }),
  );
}

describe('projects', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await makeTestApp();
  });

  afterEach(async () => {
    await closeTestApp(t);
  });

  it('creates a project from a valid PDF upload and lists it', async () => {
    const { session } = await registerTestUser(t.app);
    const res = await createProjectWithPages(t, session, 3);
    expect(res.statusCode).toBe(201);
    const dto = res.json();
    expect(dto.pages).toHaveLength(3);
    expect(dto.documents).toHaveLength(1);
    expect(dto.documents[0].role).toBe('primary');
    // The client's placeholder documentId must be remapped to the real, server-assigned id.
    expect(dto.pages[0].documentId).toBe(dto.documents[0].id);

    const list = await t.app.inject({
      method: 'GET',
      url: '/api/projects',
      cookies: { sid: session.sid },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().total).toBe(1);
  });

  it('rejects a corrupt (unparseable) PDF with 400 INVALID_PDF', async () => {
    const { session } = await registerTestUser(t.app);
    const { body, contentType } = buildMultipart(
      [{ name: 'payload', value: JSON.stringify(payloadForPages(1)) }],
      { name: 'document', filename: 'bad.pdf', contentType: 'application/pdf', content: corruptPdfBytes() },
    );
    const res = await t.app.inject(
      authedRequest(session, {
        method: 'POST',
        url: '/api/projects',
        payload: body,
        headers: { 'content-type': contentType },
      }),
    );
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('INVALID_PDF');
  });

  it('rejects an encrypted PDF with 400 INVALID_PDF', async () => {
    const { session } = await registerTestUser(t.app);
    const { body, contentType } = buildMultipart(
      [{ name: 'payload', value: JSON.stringify(payloadForPages(1)) }],
      {
        name: 'document',
        filename: 'encrypted.pdf',
        contentType: 'application/pdf',
        content: loadEncryptedPdfFixture(),
      },
    );
    const res = await t.app.inject(
      authedRequest(session, {
        method: 'POST',
        url: '/api/projects',
        payload: body,
        headers: { 'content-type': contentType },
      }),
    );
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('INVALID_PDF');
  });

  it('rejects a PDF over the free-plan size limit with 403 LIMIT_EXCEEDED', async () => {
    const { session } = await registerTestUser(t.app);
    const bytes = await makeOversizedPdf(PLAN_LIMITS.free.maxPdfBytes + 1024);
    const { body, contentType } = buildMultipart(
      [{ name: 'payload', value: JSON.stringify(payloadForPages(1)) }],
      { name: 'document', filename: 'big.pdf', contentType: 'application/pdf', content: bytes },
    );
    const res = await t.app.inject(
      authedRequest(session, {
        method: 'POST',
        url: '/api/projects',
        payload: body,
        headers: { 'content-type': contentType },
      }),
    );
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('LIMIT_EXCEEDED');
  }, 30_000);

  it('rejects a project exceeding the free-plan page limit with 403 LIMIT_EXCEEDED', async () => {
    const { session } = await registerTestUser(t.app);
    const res = await createProjectWithPages(t, session, PLAN_LIMITS.free.maxPages + 1);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('LIMIT_EXCEEDED');
  }, 30_000);

  it('enforces the free-plan saved-project count limit', async () => {
    const { session } = await registerTestUser(t.app);
    for (let i = 0; i < PLAN_LIMITS.free.maxProjects; i += 1) {
      const res = await createProjectWithPages(t, session, 1);
      expect(res.statusCode).toBe(201);
    }
    const res = await createProjectWithPages(t, session, 1);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('LIMIT_EXCEEDED');
  });

  it('rejects a premium-only tool annotation on the free plan with 403 FORBIDDEN', async () => {
    const { session } = await registerTestUser(t.app);
    const created = await createProjectWithPages(t, session, 1);
    const dto = created.json();

    const res = await t.app.inject(
      authedRequest(session, {
        method: 'PUT',
        url: `/api/projects/${dto.id}`,
        payload: {
          ...dto,
          annotations: [
            {
              id: randomUUID(),
              page: 0,
              author: 'Test User',
              timestamp: new Date().toISOString(),
              tool: 'signature',
              pointsOrBounds: { type: 'bounds', x: 0, y: 0, width: 10, height: 10 },
              color: '#ff0000',
              thickness: 0,
              opacity: 1,
              content: null,
            },
          ],
          baseUpdatedAt: dto.updatedAt,
        },
      }),
    );
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('FORBIDDEN');
  });

  it('saves a project (Save), bumping updatedAt, and 409s on a stale baseUpdatedAt', async () => {
    const { session } = await registerTestUser(t.app);
    const created = await createProjectWithPages(t, session, 2);
    const dto = created.json();

    const firstSave = await t.app.inject(
      authedRequest(session, {
        method: 'PUT',
        url: `/api/projects/${dto.id}`,
        payload: { ...dto, name: 'Renamed', baseUpdatedAt: dto.updatedAt },
      }),
    );
    expect(firstSave.statusCode).toBe(200);
    const saved = firstSave.json();
    expect(saved.name).toBe('Renamed');
    expect(saved.updatedAt).not.toBe(dto.updatedAt);

    // Re-using the now-stale original updatedAt must conflict.
    const staleSave = await t.app.inject(
      authedRequest(session, {
        method: 'PUT',
        url: `/api/projects/${dto.id}`,
        payload: { ...dto, name: 'Should Not Apply', baseUpdatedAt: dto.updatedAt },
      }),
    );
    expect(staleSave.statusCode).toBe(409);
    expect(staleSave.json().error.code).toBe('CONFLICT');
  });

  it('Save As copies the project, leaving the original untouched', async () => {
    const { session } = await registerTestUser(t.app);
    const created = await createProjectWithPages(t, session, 2);
    const dto = created.json();

    const copyRes = await t.app.inject(
      authedRequest(session, {
        method: 'POST',
        url: `/api/projects/${dto.id}/copy`,
        payload: { name: 'Copy of Project' },
      }),
    );
    expect(copyRes.statusCode).toBe(201);
    const copy = copyRes.json();
    expect(copy.id).not.toBe(dto.id);
    expect(copy.name).toBe('Copy of Project');
    expect(copy.pages).toHaveLength(2);

    const original = await t.app.inject({
      method: 'GET',
      url: `/api/projects/${dto.id}`,
      cookies: { sid: session.sid },
    });
    expect(original.json().name).toBe('My Project');
  });

  it('Save As duplicates project_assets and remaps image object asset ids so the copy is servable and re-savable', async () => {
    const { session } = await registerTestUser(t.app);
    const created = await createProjectWithPages(t, session, 1);
    const dto = created.json();
    const asset = (await uploadAsset(t, session, dto.id)).json().asset;

    const obj = {
      id: randomUUID(),
      type: 'image',
      page: 0,
      bounds: { x: 10, y: 10, width: 50, height: 40 },
      rotation: 0,
      opacity: 1,
      asset: { assetId: asset.id, sha256: asset.sha256, mime: 'image/png', naturalWidth: 1, naturalHeight: 1 },
    };
    const save = await t.app.inject(
      authedRequest(session, {
        method: 'PUT',
        url: `/api/projects/${dto.id}`,
        payload: { ...dto, objects: [obj], baseUpdatedAt: dto.updatedAt },
      }),
    );
    expect(save.statusCode).toBe(200);

    const copyRes = await t.app.inject(
      authedRequest(session, {
        method: 'POST',
        url: `/api/projects/${dto.id}/copy`,
        payload: { name: 'Copy with image' },
      }),
    );
    expect(copyRes.statusCode).toBe(201);
    const copy = copyRes.json();
    expect(copy.objects).toHaveLength(1);
    const copiedAssetId = copy.objects[0].asset.assetId;
    // Asset must be duplicated under a NEW id, scoped to the copy — not the original's row.
    expect(copiedAssetId).not.toBe(asset.id);

    const content = await t.app.inject({
      method: 'GET',
      url: `/api/projects/${copy.id}/assets/${copiedAssetId}/content`,
      cookies: { sid: session.sid },
    });
    expect(content.statusCode).toBe(200);
    expect(content.headers['content-type']).toContain('image/png');

    // A subsequent save of the copy must validate against the copy's own (now non-empty)
    // asset id set, not 400 VALIDATION against an empty one.
    const resave = await t.app.inject(
      authedRequest(session, {
        method: 'PUT',
        url: `/api/projects/${copy.id}`,
        payload: { ...copy, baseUpdatedAt: copy.updatedAt },
      }),
    );
    expect(resave.statusCode).toBe(200);

    // The original project's own asset/object must be untouched.
    const originalGet = await t.app.inject({
      method: 'GET',
      url: `/api/projects/${dto.id}`,
      cookies: { sid: session.sid },
    });
    expect(originalGet.json().objects[0].asset.assetId).toBe(asset.id);
  });

  it('autosave requires premium (402 PLAN_REQUIRED on free plan)', async () => {
    const { session } = await registerTestUser(t.app);
    const created = await createProjectWithPages(t, session, 1);
    const dto = created.json();

    const res = await t.app.inject(
      authedRequest(session, {
        method: 'POST',
        url: `/api/projects/${dto.id}/autosave`,
        payload: {
          name: dto.name,
          pages: dto.pages,
          annotations: dto.annotations,
          settings: dto.settings,
          docMetadata: dto.docMetadata,
          schemaVersion: 1,
        },
      }),
    );
    expect(res.statusCode).toBe(402);
    expect(res.json().error.code).toBe('PLAN_REQUIRED');
  });

  it('deletes a project (owner) and 404s on subsequent get', async () => {
    const { session } = await registerTestUser(t.app);
    const created = await createProjectWithPages(t, session, 1);
    const dto = created.json();

    const del = await t.app.inject(
      authedRequest(session, { method: 'DELETE', url: `/api/projects/${dto.id}` }),
    );
    expect(del.statusCode).toBe(204);

    const get = await t.app.inject({
      method: 'GET',
      url: `/api/projects/${dto.id}`,
      cookies: { sid: session.sid },
    });
    expect(get.statusCode).toBe(404);
  });

  it('returns 404 (not 403) for another user’s project', async () => {
    const { session: ownerSession } = await registerTestUser(t.app, { email: 'owner@example.com' });
    const created = await createProjectWithPages(t, ownerSession, 1);
    const dto = created.json();

    const { session: otherSession } = await registerTestUser(t.app, { email: 'other@example.com' });
    const res = await t.app.inject({
      method: 'GET',
      url: `/api/projects/${dto.id}`,
      cookies: { sid: otherSession.sid },
    });
    expect(res.statusCode).toBe(404);
  });

  it('records last_opened_at on open and surfaces it in the summary (null until opened)', async () => {
    const { session } = await registerTestUser(t.app);
    const created = await createProjectWithPages(t, session, 1);
    const dto = created.json();

    const listBefore = await t.app.inject({ method: 'GET', url: '/api/projects', cookies: { sid: session.sid } });
    expect(listBefore.json().projects[0].lastOpenedAt).toBeNull();

    const open = await t.app.inject({ method: 'GET', url: `/api/projects/${dto.id}`, cookies: { sid: session.sid } });
    expect(open.statusCode).toBe(200);

    const listAfter = await t.app.inject({ method: 'GET', url: '/api/projects', cookies: { sid: session.sid } });
    const summary = listAfter.json().projects[0];
    expect(typeof summary.lastOpenedAt).toBe('string');
    expect(Number.isNaN(Date.parse(summary.lastOpenedAt))).toBe(false);
  });

  it('open-touch records recency without bumping updatedAt (no phantom save conflict)', async () => {
    const { session } = await registerTestUser(t.app);
    const created = await createProjectWithPages(t, session, 1);
    const dto = created.json();

    const open = await t.app.inject({ method: 'GET', url: `/api/projects/${dto.id}`, cookies: { sid: session.sid } });
    // A GET must never move the optimistic-concurrency token.
    expect(open.json().updatedAt).toBe(dto.updatedAt);

    // Saving with the pre-open baseUpdatedAt still succeeds (would 409 if the open bumped updatedAt).
    const save = await t.app.inject(
      authedRequest(session, {
        method: 'PUT',
        url: `/api/projects/${dto.id}`,
        payload: { ...dto, name: 'Renamed', baseUpdatedAt: dto.updatedAt },
      }),
    );
    expect(save.statusCode).toBe(200);
  });

  it('does not record last_opened_at when a non-owner is refused', async () => {
    const { session: owner } = await registerTestUser(t.app, { email: 'recency-owner@example.com' });
    const created = await createProjectWithPages(t, owner, 1);
    const dto = created.json();
    const { session: other } = await registerTestUser(t.app, { email: 'recency-other@example.com' });

    const refused = await t.app.inject({ method: 'GET', url: `/api/projects/${dto.id}`, cookies: { sid: other.sid } });
    expect(refused.statusCode).toBe(404);

    const list = await t.app.inject({ method: 'GET', url: '/api/projects', cookies: { sid: owner.sid } });
    expect(list.json().projects[0].lastOpenedAt).toBeNull();
  });

  it('uploads an image asset and serves its bytes with the right content-type + ETag', async () => {
    const { session } = await registerTestUser(t.app);
    const created = await createProjectWithPages(t, session, 1);
    const dto = created.json();

    const up = await uploadAsset(t, session, dto.id);
    expect(up.statusCode).toBe(201);
    const asset = up.json().asset;
    expect(asset.mime).toBe('image/png');
    expect(asset.width).toBe(1);
    expect(asset.height).toBe(1);

    const content = await t.app.inject({
      method: 'GET',
      url: `/api/projects/${dto.id}/assets/${asset.id}/content`,
      cookies: { sid: session.sid },
    });
    expect(content.statusCode).toBe(200);
    expect(content.headers['content-type']).toContain('image/png');
    expect(content.headers.etag).toBe(asset.sha256);
  });

  it('rejects a non-image asset upload with 400 VALIDATION', async () => {
    const { session } = await registerTestUser(t.app);
    const created = await createProjectWithPages(t, session, 1);
    const res = await uploadAsset(t, session, created.json().id, Buffer.from('%PDF-1.7 not an image'), 'image/png');
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION');
  });

  it('rejects an asset upload whose file part uses the wrong field name with 400 VALIDATION', async () => {
    const { session } = await registerTestUser(t.app);
    const created = await createProjectWithPages(t, session, 1);
    const { body, contentType } = buildMultipart([], {
      name: 'file', // not "asset"
      filename: 'i.png',
      contentType: 'image/png',
      content: pngBytes(),
    });
    const res = await t.app.inject(
      authedRequest(session, {
        method: 'POST',
        url: `/api/projects/${created.json().id}/assets`,
        payload: body,
        headers: { 'content-type': contentType },
      }),
    );
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION');
  });

  it('persists an image object referencing an uploaded asset across save and reload', async () => {
    const { session } = await registerTestUser(t.app);
    const created = await createProjectWithPages(t, session, 1);
    const dto = created.json();
    const asset = (await uploadAsset(t, session, dto.id)).json().asset;

    const obj = {
      id: randomUUID(),
      type: 'image',
      page: 0,
      bounds: { x: 10, y: 10, width: 50, height: 40 },
      rotation: 0,
      opacity: 1,
      asset: { assetId: asset.id, sha256: asset.sha256, mime: 'image/png', naturalWidth: 1, naturalHeight: 1 },
    };

    const save = await t.app.inject(
      authedRequest(session, {
        method: 'PUT',
        url: `/api/projects/${dto.id}`,
        payload: { ...dto, objects: [obj], baseUpdatedAt: dto.updatedAt },
      }),
    );
    expect(save.statusCode).toBe(200);
    expect(save.json().objects).toHaveLength(1);

    const get = await t.app.inject({ method: 'GET', url: `/api/projects/${dto.id}`, cookies: { sid: session.sid } });
    expect(get.json().objects[0].id).toBe(obj.id);
  });

  it('rejects saving an image object that references an unknown asset (400 VALIDATION)', async () => {
    const { session } = await registerTestUser(t.app);
    const created = await createProjectWithPages(t, session, 1);
    const dto = created.json();
    const obj = {
      id: randomUUID(),
      type: 'image',
      page: 0,
      bounds: { x: 10, y: 10, width: 50, height: 40 },
      rotation: 0,
      opacity: 1,
      asset: { assetId: randomUUID(), sha256: 'x', mime: 'image/png', naturalWidth: 1, naturalHeight: 1 },
    };
    const save = await t.app.inject(
      authedRequest(session, {
        method: 'PUT',
        url: `/api/projects/${dto.id}`,
        payload: { ...dto, objects: [obj], baseUpdatedAt: dto.updatedAt },
      }),
    );
    expect(save.statusCode).toBe(400);
    expect(save.json().error.code).toBe('VALIDATION');
  });

  it('a fresh project reports an empty objects array', async () => {
    const { session } = await registerTestUser(t.app);
    const created = await createProjectWithPages(t, session, 1);
    expect(created.json().objects).toEqual([]);
  });

  it('rejects saving a redaction object on the free plan with 402 PLAN_REQUIRED', async () => {
    const { session } = await registerTestUser(t.app);
    const created = await createProjectWithPages(t, session, 1);
    const dto = created.json();

    const redaction = {
      id: randomUUID(),
      type: 'redaction',
      page: 0,
      bounds: { x: 10, y: 10, width: 50, height: 40 },
      fill: '#000000',
    };

    const save = await t.app.inject(
      authedRequest(session, {
        method: 'PUT',
        url: `/api/projects/${dto.id}`,
        payload: { ...dto, objects: [redaction], baseUpdatedAt: dto.updatedAt },
      }),
    );
    expect(save.statusCode).toBe(402);
    expect(save.json().error.code).toBe('PLAN_REQUIRED');
  });

  it('rejects saving a blur object on the free plan with 402 PLAN_REQUIRED', async () => {
    const { session } = await registerTestUser(t.app);
    const created = await createProjectWithPages(t, session, 1);
    const dto = created.json();

    const blur = {
      id: randomUUID(),
      type: 'blur',
      page: 0,
      bounds: { x: 10, y: 10, width: 50, height: 40 },
      radiusPt: 8,
    };

    const save = await t.app.inject(
      authedRequest(session, {
        method: 'PUT',
        url: `/api/projects/${dto.id}`,
        payload: { ...dto, objects: [blur], baseUpdatedAt: dto.updatedAt },
      }),
    );
    expect(save.statusCode).toBe(402);
    expect(save.json().error.code).toBe('PLAN_REQUIRED');
  });

  it('allows saving a redaction object on the premium plan', async () => {
    const { session, userId } = await registerTestUser(t.app);
    const created = await createProjectWithPages(t, session, 1);
    const dto = created.json();
    await promoteToPremium(t, userId);

    const redaction = {
      id: randomUUID(),
      type: 'redaction',
      page: 0,
      bounds: { x: 10, y: 10, width: 50, height: 40 },
      fill: '#000000',
    };

    const save = await t.app.inject(
      authedRequest(session, {
        method: 'PUT',
        url: `/api/projects/${dto.id}`,
        payload: { ...dto, objects: [redaction], baseUpdatedAt: dto.updatedAt },
      }),
    );
    expect(save.statusCode).toBe(200);
    expect(save.json().objects).toHaveLength(1);
  });

  it('creates a project from an uploaded image (1-page image document, served as image/png)', async () => {
    const { session } = await registerTestUser(t.app);
    const { body, contentType } = buildMultipart(
      [{ name: 'payload', value: JSON.stringify(payloadForPages(1)) }],
      { name: 'document', filename: 'photo.png', contentType: 'image/png', content: pngBytes() },
    );
    const res = await t.app.inject(
      authedRequest(session, { method: 'POST', url: '/api/projects', payload: body, headers: { 'content-type': contentType } }),
    );
    expect(res.statusCode).toBe(201);
    const dto = res.json();
    expect(dto.documents[0].sourceType).toBe('image');
    expect(dto.documents[0].pageCount).toBe(1);
    expect(dto.pages).toHaveLength(1);

    const content = await t.app.inject({
      method: 'GET',
      url: `/api/projects/${dto.id}/documents/${dto.documents[0].id}/content`,
      cookies: { sid: session.sid },
    });
    expect(content.headers['content-type']).toContain('image/png');
  });

  it('restoring a revision re-validates premium features (402 PLAN_REQUIRED if the plan no longer allows it)', async () => {
    const { session, userId } = await registerTestUser(t.app);
    const created = await createProjectWithPages(t, session, 1);
    const dto = created.json();
    await promoteToPremium(t, userId);

    const redaction = {
      id: randomUUID(),
      type: 'redaction',
      page: 0,
      bounds: { x: 10, y: 10, width: 50, height: 40 },
      fill: '#000000',
    };
    const save = await t.app.inject(
      authedRequest(session, {
        method: 'PUT',
        url: `/api/projects/${dto.id}`,
        payload: { ...dto, objects: [redaction], baseUpdatedAt: dto.updatedAt },
      }),
    );
    expect(save.statusCode).toBe(200);

    const revisions = await t.app.inject({
      method: 'GET',
      url: `/api/projects/${dto.id}/revisions`,
      cookies: { sid: session.sid },
    });
    const revId = revisions.json().revisions[0].id;

    // Downgrade back to free — the revision being restored still contains a premium-only object.
    await t.dbHandle.db
      .update(billingAccounts)
      .set({ plan: 'free', status: 'none', currentPeriodEnd: null })
      .where(eq(billingAccounts.userId, userId));

    const restore = await t.app.inject(
      authedRequest(session, {
        method: 'POST',
        url: `/api/projects/${dto.id}/revisions/${revId}/restore`,
      }),
    );
    expect(restore.statusCode).toBe(402);
    expect(restore.json().error.code).toBe('PLAN_REQUIRED');
  });

  it('restoring a revision that references a since-deleted asset is rejected with 400 VALIDATION', async () => {
    const { session } = await registerTestUser(t.app);
    const created = await createProjectWithPages(t, session, 1);
    const dto = created.json();
    const asset = (await uploadAsset(t, session, dto.id)).json().asset;

    const obj = {
      id: randomUUID(),
      type: 'image',
      page: 0,
      bounds: { x: 10, y: 10, width: 50, height: 40 },
      rotation: 0,
      opacity: 1,
      asset: { assetId: asset.id, sha256: asset.sha256, mime: 'image/png', naturalWidth: 1, naturalHeight: 1 },
    };
    const save = await t.app.inject(
      authedRequest(session, {
        method: 'PUT',
        url: `/api/projects/${dto.id}`,
        payload: { ...dto, objects: [obj], baseUpdatedAt: dto.updatedAt },
      }),
    );
    expect(save.statusCode).toBe(200);

    const revisions = await t.app.inject({
      method: 'GET',
      url: `/api/projects/${dto.id}/revisions`,
      cookies: { sid: session.sid },
    });
    const revId = revisions.json().revisions[0].id;

    // Revert the project to have no objects (and no assets referencing this image) so the asset
    // becomes orphaned from the current payload's perspective, then delete the asset row directly
    // to simulate it being since removed.
    const clear = await t.app.inject(
      authedRequest(session, {
        method: 'PUT',
        url: `/api/projects/${dto.id}`,
        payload: { ...dto, objects: [], baseUpdatedAt: save.json().updatedAt },
      }),
    );
    expect(clear.statusCode).toBe(200);
    await t.dbHandle.db.delete(projectAssets).where(eq(projectAssets.id, asset.id));

    const restore = await t.app.inject(
      authedRequest(session, {
        method: 'POST',
        url: `/api/projects/${dto.id}/revisions/${revId}/restore`,
      }),
    );
    expect(restore.statusCode).toBe(400);
    expect(restore.json().error.code).toBe('VALIDATION');
  });

  it('fetches document content by id with the right content-type', async () => {
    const { session } = await registerTestUser(t.app);
    const created = await createProjectWithPages(t, session, 1);
    const dto = created.json();

    const res = await t.app.inject({
      method: 'GET',
      url: `/api/projects/${dto.id}/documents/${dto.documents[0].id}/content`,
      cookies: { sid: session.sid },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
  });
});
