// Project routes (foundation §5.3 projects). Upload routes are multipart/form-data and are
// validated manually (zod isn't wired to multipart bodies); JSON routes use the zod type
// provider.
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  CopyProjectRequestSchema,
  CreateDocumentResponseSchema,
  ProjectDTOSchema,
  ProjectListQuerySchema,
  ProjectListResponseSchema,
  ProjectPayloadSchema,
  RevisionListResponseSchema,
  SaveProjectRequestSchema,
} from '@pdfsuite/shared';
import { requireAuth } from '../../middleware/requireAuth';
import { requirePlan } from '../../middleware/requirePlan';
import { ApiError } from '../../plugins/errors';
import { RATE_LIMIT_POLICIES } from '../../plugins/rateLimit';
import { resolveEntitlements } from '../entitlements/service';
import {
  addDocument,
  autosaveProject,
  copyProject,
  createAsset,
  createProject,
  deleteProject,
  getAssetContent,
  getDocumentContent,
  getLatestAutosave,
  getProject,
  listProjects,
  listRevisions,
  restoreRevision,
  saveProject,
} from './service';

const ParamsWithId = z.object({ id: z.string().uuid() });
const RevisionParams = z.object({ id: z.string().uuid(), revId: z.coerce.number().int() });

// Multipart upload routes (`document` file field) expect the client to send the sibling
// `payload` form field *before* the file field, so its value is already populated on
// `file.fields` by the time the file part resolves (@fastify/multipart accumulates fields as
// it streams through parts).

export async function projectsRoutes(app: FastifyInstance): Promise<void> {
  const server = app.withTypeProvider<ZodTypeProvider>();

  server.get(
    '/api/projects',
    {
      schema: { querystring: ProjectListQuerySchema, response: { 200: ProjectListResponseSchema } },
      config: { rateLimit: RATE_LIMIT_POLICIES.general },
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const result = await listProjects(app.db, request.user!.id, request.query);
      reply.status(200).send(result);
    },
  );

  app.post(
    '/api/projects',
    { config: { rateLimit: RATE_LIMIT_POLICIES.upload }, preHandler: [requireAuth] },
    async (request, reply) => {
      const entitlements = await resolveEntitlements(app.db, request.user!.id);
      const filePart = await request.file();
      if (!filePart) {
        throw new ApiError('VALIDATION', 'A "document" file part is required.');
      }
      const payloadField = filePart.fields.payload;
      const payloadRaw =
        payloadField && !Array.isArray(payloadField) && payloadField.type === 'field'
          ? payloadField.value
          : undefined;
      if (typeof payloadRaw !== 'string') {
        throw new ApiError('VALIDATION', 'A "payload" form field (JSON) is required.');
      }
      const payload = ProjectPayloadSchema.parse(JSON.parse(payloadRaw));
      const bytes = await filePart.toBuffer();

      const dto = await createProject(
        app.db,
        request.user!.id,
        { filename: filePart.filename, bytes, payload },
        entitlements.limits,
      );
      reply.status(201).send(dto);
    },
  );

  server.get(
    '/api/projects/:id',
    {
      schema: { params: ParamsWithId, response: { 200: ProjectDTOSchema } },
      config: { rateLimit: RATE_LIMIT_POLICIES.general },
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const dto = await getProject(app.db, request.user!.id, request.params.id);
      reply.status(200).send(dto);
    },
  );

  server.put(
    '/api/projects/:id',
    {
      schema: {
        params: ParamsWithId,
        body: SaveProjectRequestSchema,
        response: { 200: ProjectDTOSchema },
      },
      config: { rateLimit: RATE_LIMIT_POLICIES.save },
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const entitlements = await resolveEntitlements(app.db, request.user!.id);
      const { baseUpdatedAt, ...payload } = request.body;
      const dto = await saveProject(
        app.db,
        request.user!.id,
        request.params.id,
        { payload, baseUpdatedAt },
        entitlements.limits,
      );
      reply.status(200).send(dto);
    },
  );

  server.post(
    '/api/projects/:id/copy',
    {
      schema: {
        params: ParamsWithId,
        body: CopyProjectRequestSchema,
        response: { 201: ProjectDTOSchema },
      },
      config: { rateLimit: RATE_LIMIT_POLICIES.general },
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const entitlements = await resolveEntitlements(app.db, request.user!.id);
      const dto = await copyProject(
        app.db,
        request.user!.id,
        request.params.id,
        request.body.name,
        entitlements.limits,
      );
      reply.status(201).send(dto);
    },
  );

  app.post(
    '/api/projects/:id/documents',
    {
      schema: { response: { 201: CreateDocumentResponseSchema } },
      config: { rateLimit: RATE_LIMIT_POLICIES.upload },
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const { id } = ParamsWithId.parse(request.params);
      const entitlements = await resolveEntitlements(app.db, request.user!.id);
      const filePart = await request.file();
      if (!filePart) {
        throw new ApiError('VALIDATION', 'A "document" file part is required.');
      }
      const bytes = await filePart.toBuffer();

      const document = await addDocument(
        app.db,
        request.user!.id,
        id,
        { filename: filePart.filename, bytes },
        entitlements.limits,
      );
      reply.status(201).send({ document });
    },
  );

  server.get(
    '/api/projects/:id/documents/:docId/content',
    {
      schema: { params: z.object({ id: z.string().uuid(), docId: z.string().uuid() }) },
      config: { rateLimit: RATE_LIMIT_POLICIES.download },
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const { filename, sha256, content, sourceType } = await getDocumentContent(
        app.db,
        request.user!.id,
        request.params.id,
        request.params.docId,
      );
      const contentType =
        sourceType === 'image' ? (content[0] === 0x89 ? 'image/png' : 'image/jpeg') : 'application/pdf';
      reply
        .header('Content-Type', contentType)
        .header('Cache-Control', 'private, max-age=3600')
        .header('ETag', sha256)
        .header('Content-Disposition', `inline; filename="${encodeURIComponent(filename)}"`)
        .status(200)
        .send(content);
    },
  );

  // WS2 — inserted-image asset upload (multipart `asset` field). Server-capped size/count/type.
  app.post(
    '/api/projects/:id/assets',
    { config: { rateLimit: RATE_LIMIT_POLICIES.upload }, preHandler: [requireAuth] },
    async (request, reply) => {
      const { id } = ParamsWithId.parse(request.params);
      const filePart = await request.file();
      if (!filePart) {
        throw new ApiError('VALIDATION', 'An "asset" file part is required.');
      }
      if (filePart.fieldname !== 'asset') {
        throw new ApiError('VALIDATION', 'The file part must use the "asset" field name.');
      }
      const bytes = await filePart.toBuffer();
      const asset = await createAsset(app.db, request.user!.id, id, { bytes });
      reply.status(201).send({ asset });
    },
  );

  server.get(
    '/api/projects/:id/assets/:assetId/content',
    {
      schema: { params: z.object({ id: z.string().uuid(), assetId: z.string().uuid() }) },
      config: { rateLimit: RATE_LIMIT_POLICIES.download },
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const { mime, sha256, content } = await getAssetContent(
        app.db,
        request.user!.id,
        request.params.id,
        request.params.assetId,
      );
      reply
        .header('Content-Type', mime)
        .header('Cache-Control', 'private, max-age=3600')
        .header('ETag', sha256)
        .status(200)
        .send(content);
    },
  );

  server.post(
    '/api/projects/:id/autosave',
    {
      schema: { params: ParamsWithId, body: ProjectPayloadSchema },
      config: { rateLimit: RATE_LIMIT_POLICIES.autosave },
      preHandler: [requireAuth, requirePlan('premium')],
    },
    async (request, reply) => {
      const entitlements = await resolveEntitlements(app.db, request.user!.id);
      await autosaveProject(app.db, request.user!.id, request.params.id, request.body, entitlements.limits);
      reply.status(204).send();
    },
  );

  server.get(
    '/api/projects/:id/revisions',
    {
      schema: { params: ParamsWithId, response: { 200: RevisionListResponseSchema } },
      config: { rateLimit: RATE_LIMIT_POLICIES.general },
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const revisions = await listRevisions(app.db, request.user!.id, request.params.id);
      reply.status(200).send({ revisions });
    },
  );

  server.get(
    '/api/projects/:id/revisions/latest-autosave',
    {
      // No `response` schema: this route legitimately returns either 200 (with a body) or a
      // bodyless 204, and fastify-type-provider-zod ties `reply.status(code).send(...)` typing
      // to the declared response-schema keys, which can't express that union cleanly.
      schema: { params: ParamsWithId },
      config: { rateLimit: RATE_LIMIT_POLICIES.general },
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const revision = await getLatestAutosave(app.db, request.user!.id, request.params.id);
      if (!revision) {
        reply.status(204).send();
        return;
      }
      reply.status(200).send({ revision });
    },
  );

  server.post(
    '/api/projects/:id/revisions/:revId/restore',
    {
      schema: { params: RevisionParams, response: { 200: ProjectDTOSchema } },
      config: { rateLimit: RATE_LIMIT_POLICIES.general },
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const entitlements = await resolveEntitlements(app.db, request.user!.id);
      const dto = await restoreRevision(
        app.db,
        request.user!.id,
        request.params.id,
        request.params.revId,
        entitlements.limits,
      );
      reply.status(200).send(dto);
    },
  );

  server.delete(
    '/api/projects/:id',
    {
      schema: { params: ParamsWithId },
      config: { rateLimit: RATE_LIMIT_POLICIES.general },
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      await deleteProject(app.db, request.user!.id, request.params.id);
      reply.status(204).send();
    },
  );
}
