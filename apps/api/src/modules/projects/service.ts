// Project CRUD, Save/Save-As/autosave/revisions business logic (foundation §5.3 projects,
// §4.5/§4.6 referential rules, §7.2 enforcement). Ownership is enforced on every query
// (`owner_id = ownerId`); missing-or-not-owned always resolves to NOT_FOUND (§5.4).
import { createHash, randomUUID } from 'node:crypto';
import { and, count, desc, eq, notInArray } from 'drizzle-orm';
import type {
  Annotation,
  AssetRefDTO,
  DocObject,
  DocumentRefDTO,
  PageRef,
  PlanLimits,
  ProjectDTO,
  ProjectPayload,
  ProjectSummaryDTO,
  RevisionSummaryDTO,
} from '@pdfsuite/shared';
import { REVISION_RETENTION } from '@pdfsuite/shared';
import type { Db } from '../../db/client';
import { documents, projectAssets, projectDocuments, projectRevisions, projects } from '../../db/schema';
import { ApiError } from '../../plugins/errors';
import {
  checkAllowedTools,
  checkAnnotationCount,
  checkAnnotationPageBinding,
  checkAssetByteSize,
  checkAssetCount,
  checkObjectsValid,
  checkPageRefsValid,
  checkPdfByteSize,
  checkPremiumFeatures,
  checkProjectCount,
  checkSavePayloadBytes,
  checkTotalPages,
  loadImageMeta,
  loadPdfMeta,
  sniffSourceType,
} from './limits';

export function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

type ProjectRow = typeof projects.$inferSelect;
type DocumentRow = typeof documents.$inferSelect;

function toDocumentRefDTO(doc: DocumentRow, role: 'primary' | 'merged'): DocumentRefDTO {
  return {
    id: doc.id,
    role,
    filename: doc.filename,
    sizeBytes: doc.sizeBytes,
    pageCount: doc.pageCount,
    sha256: doc.sha256,
    sourceType: (doc.sourceType as 'pdf' | 'image') ?? 'pdf',
  };
}

function toProjectDTO(row: ProjectRow, docs: DocumentRefDTO[]): ProjectDTO {
  return {
    id: row.id,
    name: row.name,
    pages: row.pages,
    annotations: row.annotations,
    objects: row.objects,
    settings: row.settings,
    docMetadata: row.docMetadata,
    schemaVersion: 1,
    documents: docs,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toProjectSummaryDTO(row: {
  id: string;
  name: string;
  pages: PageRef[];
  annotations: Annotation[];
  updatedAt: Date;
  createdAt: Date;
  lastOpenedAt: Date | null;
}): ProjectSummaryDTO {
  return {
    id: row.id,
    name: row.name,
    pageCount: row.pages.length,
    annotationCount: row.annotations.length,
    updatedAt: row.updatedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    lastOpenedAt: row.lastOpenedAt ? row.lastOpenedAt.toISOString() : null,
  };
}

async function fetchProjectDocuments(
  db: Db,
  projectId: string,
): Promise<{ dtos: DocumentRefDTO[]; pageCounts: Map<string, number> }> {
  const rows = await db
    .select({ role: projectDocuments.role, doc: documents })
    .from(projectDocuments)
    .innerJoin(documents, eq(projectDocuments.documentId, documents.id))
    .where(eq(projectDocuments.projectId, projectId));

  const dtos = rows.map((r) => toDocumentRefDTO(r.doc, r.role as 'primary' | 'merged'));
  const pageCounts = new Map(rows.map((r) => [r.doc.id, r.doc.pageCount]));
  return { dtos, pageCounts };
}

async function requireOwnedProject(db: Db, ownerId: string, projectId: string): Promise<ProjectRow> {
  const rows = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)))
    .limit(1);
  if (rows.length === 0) {
    throw new ApiError('NOT_FOUND', 'Project not found.');
  }
  return rows[0];
}

async function pruneRevisions(db: Db, projectId: string, kind: 'manual' | 'autosave', keep: number): Promise<void> {
  const keepRows = await db
    .select({ id: projectRevisions.id })
    .from(projectRevisions)
    .where(and(eq(projectRevisions.projectId, projectId), eq(projectRevisions.kind, kind)))
    .orderBy(desc(projectRevisions.createdAt))
    .limit(keep);

  const keepIds = keepRows.map((r) => r.id);
  if (keepIds.length === 0) return;

  await db
    .delete(projectRevisions)
    .where(
      and(
        eq(projectRevisions.projectId, projectId),
        eq(projectRevisions.kind, kind),
        notInArray(projectRevisions.id, keepIds),
      ),
    );
}

function validatePayloadAgainstLimits(
  payload: ProjectPayload,
  limits: PlanLimits,
  documentPageCounts: Map<string, number>,
  assetIds: Set<string> = new Set(),
): void {
  checkTotalPages(payload.pages.length, limits);
  checkAnnotationCount(payload.annotations, limits);
  checkAllowedTools(payload.annotations, limits);
  checkSavePayloadBytes(payload, limits);
  checkAnnotationPageBinding(payload.annotations, payload.pages.length);
  checkPageRefsValid(payload.pages, documentPageCounts);
  checkObjectsValid(payload.objects, payload.pages.length, assetIds);
  checkPremiumFeatures(payload.objects, limits);
}

function toAssetRefDTO(row: typeof projectAssets.$inferSelect): AssetRefDTO {
  return {
    id: row.id,
    mime: row.mime as 'image/png' | 'image/jpeg',
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    width: row.width,
    height: row.height,
  };
}

async function projectAssetIds(db: Db, projectId: string): Promise<Set<string>> {
  const rows = await db.select({ id: projectAssets.id }).from(projectAssets).where(eq(projectAssets.projectId, projectId));
  return new Set(rows.map((r) => r.id));
}

// ---- list ----

export async function listProjects(
  db: Db,
  ownerId: string,
  opts: { limit: number; offset: number },
): Promise<{ projects: ProjectSummaryDTO[]; total: number }> {
  const [{ value: total }] = await db
    .select({ value: count() })
    .from(projects)
    .where(eq(projects.ownerId, ownerId));

  const rows = await db
    .select()
    .from(projects)
    .where(eq(projects.ownerId, ownerId))
    .orderBy(desc(projects.updatedAt))
    .limit(opts.limit)
    .offset(opts.offset);

  return { projects: rows.map(toProjectSummaryDTO), total };
}

// ---- create ----

export interface CreateProjectInput {
  filename: string;
  bytes: Buffer;
  payload: ProjectPayload;
}

export async function createProject(
  db: Db,
  ownerId: string,
  input: CreateProjectInput,
  limits: PlanLimits,
): Promise<ProjectDTO> {
  checkPdfByteSize(input.bytes.length, limits);
  // WS2 — an uploaded image becomes a 1-page 'image' document; PDFs keep the existing path.
  const sourceType = sniffSourceType(input.bytes);
  let pageCount: number;
  if (sourceType === 'image') {
    loadImageMeta(input.bytes); // validate PNG/JPEG (throws VALIDATION on anything else)
    pageCount = 1;
  } else {
    pageCount = (await loadPdfMeta(input.bytes)).pageCount;
  }

  return db.transaction(async (tx) => {
    const [{ value: projectCount }] = await tx
      .select({ value: count() })
      .from(projects)
      .where(eq(projects.ownerId, ownerId));
    checkProjectCount(projectCount, limits);

    const sha256 = sha256Hex(input.bytes);
    const existing = await tx
      .select()
      .from(documents)
      .where(and(eq(documents.ownerId, ownerId), eq(documents.sha256, sha256)))
      .limit(1);

    const doc =
      existing[0] ??
      (
        await tx
          .insert(documents)
          .values({
            ownerId,
            filename: input.filename,
            content: input.bytes,
            sha256,
            sizeBytes: input.bytes.length,
            pageCount,
            sourceType,
          })
          .returning()
      )[0];

    // A brand-new project has exactly one just-uploaded document: every PageRef the client
    // built during in-memory editing referenced a purely local/placeholder documentId (the
    // server document row didn't exist yet). Remap all pages to the real, now-known document
    // id — see the Phase 2A implementation note on this in the final report.
    const remappedPages: PageRef[] = input.payload.pages.map((p) => ({ ...p, documentId: doc.id }));
    const payload: ProjectPayload = { ...input.payload, pages: remappedPages };

    const documentPageCounts = new Map([[doc.id, doc.pageCount]]);
    validatePayloadAgainstLimits(payload, limits, documentPageCounts);

    const [projectRow] = await tx
      .insert(projects)
      .values({
        ownerId,
        name: payload.name,
        pages: payload.pages,
        annotations: payload.annotations,
        objects: payload.objects,
        settings: payload.settings,
        docMetadata: payload.docMetadata,
        schemaVersion: 1,
      })
      .returning();

    await tx.insert(projectDocuments).values({ projectId: projectRow.id, documentId: doc.id, role: 'primary' });

    return toProjectDTO(projectRow, [toDocumentRefDTO(doc, 'primary')]);
  });
}

// ---- get ----

export async function getProject(db: Db, ownerId: string, projectId: string): Promise<ProjectDTO> {
  const row = await requireOwnedProject(db, ownerId, projectId);
  const { dtos } = await fetchProjectDocuments(db, projectId);
  // WS1 §4.3 — open-touch: record recency. Sets ONLY last_opened_at (never updated_at, the
  // optimistic-concurrency token), so opening a project can never provoke a phantom save conflict.
  await db
    .update(projects)
    .set({ lastOpenedAt: new Date() })
    .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)));
  return toProjectDTO(row, dtos);
}

// ---- save (PUT) ----

export interface SaveProjectInput {
  payload: ProjectPayload;
  baseUpdatedAt: string;
}

export async function saveProject(
  db: Db,
  ownerId: string,
  projectId: string,
  input: SaveProjectInput,
  limits: PlanLimits,
): Promise<ProjectDTO> {
  return db.transaction(async (tx) => {
    const current = await requireOwnedProject(tx, ownerId, projectId);

    if (current.updatedAt.getTime() !== new Date(input.baseUpdatedAt).getTime()) {
      throw new ApiError('CONFLICT', 'This project was modified elsewhere. Reload and retry.', {
        currentUpdatedAt: current.updatedAt.toISOString(),
      });
    }

    const { dtos, pageCounts } = await fetchProjectDocuments(tx, projectId);
    const assetIds = await projectAssetIds(tx, projectId);
    validatePayloadAgainstLimits(input.payload, limits, pageCounts, assetIds);

    const now = new Date();
    const [updated] = await tx
      .update(projects)
      .set({
        name: input.payload.name,
        pages: input.payload.pages,
        annotations: input.payload.annotations,
        objects: input.payload.objects,
        settings: input.payload.settings,
        docMetadata: input.payload.docMetadata,
        updatedAt: now,
      })
      .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId), eq(projects.updatedAt, current.updatedAt)))
      .returning();

    if (!updated) {
      throw new ApiError('CONFLICT', 'This project was modified elsewhere. Reload and retry.');
    }

    await tx.insert(projectRevisions).values({ projectId, kind: 'manual', payload: input.payload });
    await pruneRevisions(tx, projectId, 'manual', REVISION_RETENTION.maxManual);

    return toProjectDTO(updated, dtos);
  });
}

// ---- copy (Save As) ----

export async function copyProject(
  db: Db,
  ownerId: string,
  projectId: string,
  name: string,
  limits: PlanLimits,
): Promise<ProjectDTO> {
  return db.transaction(async (tx) => {
    const [{ value: projectCount }] = await tx
      .select({ value: count() })
      .from(projects)
      .where(eq(projects.ownerId, ownerId));
    checkProjectCount(projectCount, limits);

    const source = await requireOwnedProject(tx, ownerId, projectId);
    const links = await tx
      .select()
      .from(projectDocuments)
      .where(eq(projectDocuments.projectId, projectId));
    const sourceAssets = await tx
      .select()
      .from(projectAssets)
      .where(eq(projectAssets.projectId, projectId));

    const [copyRow] = await tx
      .insert(projects)
      .values({
        ownerId,
        name,
        pages: source.pages,
        annotations: source.annotations,
        objects: source.objects,
        settings: source.settings,
        docMetadata: source.docMetadata,
        schemaVersion: 1,
      })
      .returning();

    if (links.length > 0) {
      await tx.insert(projectDocuments).values(
        links.map((l) => ({ projectId: copyRow.id, documentId: l.documentId, role: l.role })),
      );
    }

    // project_assets rows are project-scoped (§ ownership), so a copy must get its own rows —
    // otherwise asset content 404s under the new project id and every subsequent save 400s
    // (checkObjectsValid validates image-object asset refs against the copy's own asset id set,
    // which would otherwise be empty). Remap every image object's assetId/processedAssetId to
    // the newly-minted ids.
    let copiedObjects = source.objects;
    if (sourceAssets.length > 0) {
      const idMap = new Map<string, string>();
      const newAssetRows = sourceAssets.map((a) => {
        const newId = randomUUID();
        idMap.set(a.id, newId);
        return {
          id: newId,
          projectId: copyRow.id,
          mime: a.mime,
          sizeBytes: a.sizeBytes,
          sha256: a.sha256,
          width: a.width,
          height: a.height,
          content: a.content,
        };
      });
      await tx.insert(projectAssets).values(newAssetRows);

      copiedObjects = source.objects.map((o) => {
        if (o.type !== 'image') return o;
        const remapped: DocObject = {
          ...o,
          asset: { ...o.asset, assetId: idMap.get(o.asset.assetId) ?? o.asset.assetId },
        };
        if (o.processedAssetId) {
          remapped.processedAssetId = idMap.get(o.processedAssetId) ?? o.processedAssetId;
        }
        return remapped;
      });

      if (copiedObjects !== source.objects) {
        await tx.update(projects).set({ objects: copiedObjects }).where(eq(projects.id, copyRow.id));
      }
    }

    const { dtos } = await fetchProjectDocuments(tx, copyRow.id);
    return toProjectDTO({ ...copyRow, objects: copiedObjects }, dtos);
  });
}

// ---- add document (merge upload) ----

export async function addDocument(
  db: Db,
  ownerId: string,
  projectId: string,
  input: { filename: string; bytes: Buffer },
  limits: PlanLimits,
): Promise<DocumentRefDTO> {
  checkPdfByteSize(input.bytes.length, limits);
  const { pageCount } = await loadPdfMeta(input.bytes);

  return db.transaction(async (tx) => {
    const project = await requireOwnedProject(tx, ownerId, projectId);
    checkTotalPages(project.pages.length + pageCount, limits);

    const sha256 = sha256Hex(input.bytes);
    const existing = await tx
      .select()
      .from(documents)
      .where(and(eq(documents.ownerId, ownerId), eq(documents.sha256, sha256)))
      .limit(1);

    const doc =
      existing[0] ??
      (
        await tx
          .insert(documents)
          .values({
            ownerId,
            filename: input.filename,
            content: input.bytes,
            sha256,
            sizeBytes: input.bytes.length,
            pageCount,
          })
          .returning()
      )[0];

    const alreadyLinked = await tx
      .select()
      .from(projectDocuments)
      .where(and(eq(projectDocuments.projectId, projectId), eq(projectDocuments.documentId, doc.id)))
      .limit(1);

    if (alreadyLinked.length === 0) {
      await tx.insert(projectDocuments).values({ projectId, documentId: doc.id, role: 'merged' });
    }

    return toDocumentRefDTO(doc, 'merged');
  });
}

// ---- document content ----

export async function getDocumentContent(
  db: Db,
  ownerId: string,
  projectId: string,
  documentId: string,
): Promise<{ filename: string; sha256: string; content: Buffer; sourceType: 'pdf' | 'image' }> {
  await requireOwnedProject(db, ownerId, projectId);

  const rows = await db
    .select({ doc: documents })
    .from(projectDocuments)
    .innerJoin(documents, eq(projectDocuments.documentId, documents.id))
    .where(and(eq(projectDocuments.projectId, projectId), eq(projectDocuments.documentId, documentId)))
    .limit(1);

  if (rows.length === 0) {
    throw new ApiError('NOT_FOUND', 'Document not found in this project.');
  }

  const { doc } = rows[0];
  return {
    filename: doc.filename,
    sha256: doc.sha256,
    content: doc.content,
    sourceType: (doc.sourceType as 'pdf' | 'image') ?? 'pdf',
  };
}

// ---- assets (WS2 — inserted images) ----

export async function createAsset(
  db: Db,
  ownerId: string,
  projectId: string,
  input: { bytes: Buffer },
): Promise<AssetRefDTO> {
  checkAssetByteSize(input.bytes.length);
  const meta = loadImageMeta(input.bytes); // validates PNG/JPEG + reads dims (throws VALIDATION)

  return db.transaction(async (tx) => {
    await requireOwnedProject(tx, ownerId, projectId);

    const sha256 = sha256Hex(input.bytes);
    const existing = await tx
      .select()
      .from(projectAssets)
      .where(and(eq(projectAssets.projectId, projectId), eq(projectAssets.sha256, sha256)))
      .limit(1);
    if (existing[0]) return toAssetRefDTO(existing[0]); // dedupe identical uploads within a project

    const [{ value: assetCount }] = await tx
      .select({ value: count() })
      .from(projectAssets)
      .where(eq(projectAssets.projectId, projectId));
    checkAssetCount(assetCount);

    const [row] = await tx
      .insert(projectAssets)
      .values({
        projectId,
        mime: meta.mime,
        sizeBytes: input.bytes.length,
        sha256,
        width: meta.width,
        height: meta.height,
        content: input.bytes,
      })
      .returning();
    return toAssetRefDTO(row);
  });
}

export async function getAssetContent(
  db: Db,
  ownerId: string,
  projectId: string,
  assetId: string,
): Promise<{ mime: 'image/png' | 'image/jpeg'; sha256: string; content: Buffer }> {
  await requireOwnedProject(db, ownerId, projectId);
  const rows = await db
    .select()
    .from(projectAssets)
    .where(and(eq(projectAssets.id, assetId), eq(projectAssets.projectId, projectId)))
    .limit(1);
  if (rows.length === 0) throw new ApiError('NOT_FOUND', 'Asset not found in this project.');
  const a = rows[0];
  return { mime: a.mime as 'image/png' | 'image/jpeg', sha256: a.sha256, content: a.content };
}

// ---- autosave ----

export async function autosaveProject(
  db: Db,
  ownerId: string,
  projectId: string,
  payload: ProjectPayload,
  limits: PlanLimits,
): Promise<void> {
  return db.transaction(async (tx) => {
    await requireOwnedProject(tx, ownerId, projectId);
    const { pageCounts } = await fetchProjectDocuments(tx, projectId);
    const assetIds = await projectAssetIds(tx, projectId);
    validatePayloadAgainstLimits(payload, limits, pageCounts, assetIds);

    await tx.insert(projectRevisions).values({ projectId, kind: 'autosave', payload });
    await pruneRevisions(tx, projectId, 'autosave', REVISION_RETENTION.maxAutosave);
  });
}

// ---- revisions ----

export async function listRevisions(db: Db, ownerId: string, projectId: string): Promise<RevisionSummaryDTO[]> {
  await requireOwnedProject(db, ownerId, projectId);
  const rows = await db
    .select({ id: projectRevisions.id, kind: projectRevisions.kind, createdAt: projectRevisions.createdAt })
    .from(projectRevisions)
    .where(eq(projectRevisions.projectId, projectId))
    .orderBy(desc(projectRevisions.createdAt));

  return rows.map((r) => ({
    id: r.id,
    kind: r.kind as 'manual' | 'autosave',
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function getLatestAutosave(
  db: Db,
  ownerId: string,
  projectId: string,
): Promise<{ id: number; createdAt: string; payload: ProjectPayload } | null> {
  await requireOwnedProject(db, ownerId, projectId);
  const rows = await db
    .select()
    .from(projectRevisions)
    .where(and(eq(projectRevisions.projectId, projectId), eq(projectRevisions.kind, 'autosave')))
    .orderBy(desc(projectRevisions.createdAt))
    .limit(1);

  if (rows.length === 0) return null;
  const row = rows[0];
  return { id: row.id, createdAt: row.createdAt.toISOString(), payload: row.payload };
}

export async function restoreRevision(
  db: Db,
  ownerId: string,
  projectId: string,
  revisionId: number,
  limits: PlanLimits,
): Promise<ProjectDTO> {
  return db.transaction(async (tx) => {
    await requireOwnedProject(tx, ownerId, projectId);

    const rows = await tx
      .select()
      .from(projectRevisions)
      .where(and(eq(projectRevisions.id, revisionId), eq(projectRevisions.projectId, projectId)))
      .limit(1);
    if (rows.length === 0) {
      throw new ApiError('NOT_FOUND', 'Revision not found.');
    }
    const revision = rows[0];
    const payload = revision.payload;

    // Same-project restore, so this is structurally safe re: asset ownership (unlike copyProject,
    // no cross-project asset ids can leak in) — but a revision can still predate a plan downgrade
    // (premium features now forbidden) or reference an asset since deleted, so it needs the same
    // validation saveProject applies before writing it back as the live project state.
    const { pageCounts } = await fetchProjectDocuments(tx, projectId);
    const assetIds = await projectAssetIds(tx, projectId);
    validatePayloadAgainstLimits(payload, limits, pageCounts, assetIds);

    const [updated] = await tx
      .update(projects)
      .set({
        name: payload.name,
        pages: payload.pages,
        annotations: payload.annotations,
        objects: payload.objects,
        settings: payload.settings,
        docMetadata: payload.docMetadata,
        updatedAt: new Date(),
      })
      .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)))
      .returning();

    await tx.insert(projectRevisions).values({ projectId, kind: 'manual', payload });
    await pruneRevisions(tx, projectId, 'manual', REVISION_RETENTION.maxManual);

    const { dtos } = await fetchProjectDocuments(tx, projectId);
    return toProjectDTO(updated, dtos);
  });
}

// ---- delete ----

export async function deleteProject(db: Db, ownerId: string, projectId: string): Promise<void> {
  return db.transaction(async (tx) => {
    await requireOwnedProject(tx, ownerId, projectId);

    const links = await tx
      .select({ documentId: projectDocuments.documentId })
      .from(projectDocuments)
      .where(eq(projectDocuments.projectId, projectId));

    await tx.delete(projects).where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)));

    // GC documents left unreferenced by any project (§5.3 DELETE: "documents GC'd when unreferenced").
    for (const { documentId } of links) {
      const stillLinked = await tx
        .select({ projectId: projectDocuments.projectId })
        .from(projectDocuments)
        .where(eq(projectDocuments.documentId, documentId))
        .limit(1);
      if (stillLinked.length === 0) {
        await tx.delete(documents).where(and(eq(documents.id, documentId), eq(documents.ownerId, ownerId)));
      }
    }
  });
}
