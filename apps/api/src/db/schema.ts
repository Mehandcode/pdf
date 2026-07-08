// Drizzle table definitions — mirrors foundation §4.2 DDL EXACTLY. The SQL in the foundation
// doc is normative; this file (and the generated migrations/) must match it.
import { sql } from 'drizzle-orm';
import type { Annotation, DocObject, PageRef, ProjectPayload } from '@pdfsuite/shared';
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

// bytea — pdf content, represented as a Node Buffer.
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea';
  },
});

// ============ users ============
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    displayName: text('display_name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('users_email_lower_uq').on(sql`lower(${t.email})`)],
);

// ============ sessions ============
export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(), // sha256 hex of the 32-byte random token
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    csrfToken: text('csrf_token').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull().defaultNow(),
    ip: text('ip'),
    userAgent: text('user_agent'),
  },
  (t) => [
    index('sessions_user_id_idx').on(t.userId),
    index('sessions_expires_at_idx').on(t.expiresAt),
  ],
);

// ============ billing_accounts ============ (1:1 with users)
export const billingAccounts = pgTable(
  'billing_accounts',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    stripeCustomerId: text('stripe_customer_id').unique(),
    stripeSubscriptionId: text('stripe_subscription_id').unique(),
    plan: text('plan').notNull().default('free'),
    status: text('status').notNull().default('none'),
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
    cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
    lastStripeEventAt: timestamp('last_stripe_event_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('billing_accounts_customer_idx').on(t.stripeCustomerId),
    check('billing_accounts_plan_check', sql`${t.plan} IN ('free','premium')`),
    check(
      'billing_accounts_status_check',
      sql`${t.status} IN ('none','active','trialing','past_due','canceled','incomplete','unpaid')`,
    ),
  ],
);

// ============ documents ============ (immutable uploaded PDF bytes)
export const documents = pgTable(
  'documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    filename: text('filename').notNull(),
    content: bytea('content').notNull(),
    sha256: text('sha256').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    pageCount: integer('page_count').notNull(),
    // WS2 — 'image' documents store the original PNG/JPEG bytes; the client wraps them to a
    // synthetic 1-page PDF on load so the viewer/export pipeline stays PDF-uniform.
    sourceType: text('source_type').notNull().default('pdf'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('documents_owner_idx').on(t.ownerId),
    uniqueIndex('documents_owner_sha256_uq').on(t.ownerId, t.sha256),
    check('documents_size_bytes_check', sql`${t.sizeBytes} > 0`),
    check('documents_page_count_check', sql`${t.pageCount} > 0`),
    check('documents_source_type_check', sql`${t.sourceType} IN ('pdf','image')`),
  ],
);

// ============ projects ============ (current saved state; client-authoritative payload)
export const projects = pgTable(
  'projects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    pages: jsonb('pages').notNull().default([]).$type<PageRef[]>(),
    annotations: jsonb('annotations').notNull().default([]).$type<Annotation[]>(),
    // WS2 — non-annotation page objects (inserted images; WS3/WS4 add blur/redaction/text).
    objects: jsonb('objects').notNull().default([]).$type<DocObject[]>(),
    settings: jsonb('settings').notNull().default({}).$type<Record<string, unknown>>(),
    docMetadata: jsonb('doc_metadata').notNull().default({}).$type<ProjectPayload['docMetadata']>(),
    schemaVersion: integer('schema_version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    // WS1 §4.1 — recency metadata; set only by the open-touch (GET /projects/:id),
    // NEVER by Save (updated_at stays the optimistic-concurrency token). NULL = never opened.
    lastOpenedAt: timestamp('last_opened_at', { withTimezone: true }),
  },
  (t) => [
    index('projects_owner_updated_idx').on(t.ownerId, t.updatedAt),
    check('projects_name_check', sql`char_length(${t.name}) BETWEEN 1 AND 200`),
  ],
);

// ============ project_documents ============
export const projectDocuments = pgTable(
  'project_documents',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'restrict' }),
    role: text('role').notNull(),
    addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.documentId] }),
    index('project_documents_doc_idx').on(t.documentId),
    uniqueIndex('project_documents_one_primary_uq')
      .on(t.projectId)
      .where(sql`${t.role} = 'primary'`),
    check('project_documents_role_check', sql`${t.role} IN ('primary','merged')`),
  ],
);

// ============ project_assets ============ (WS2 — inserted-image bytes, referenced by image objects)
export const projectAssets = pgTable(
  'project_assets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    mime: text('mime').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    content: bytea('content').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('project_assets_project_idx').on(t.projectId),
    uniqueIndex('project_assets_project_sha256_uq').on(t.projectId, t.sha256),
    check('project_assets_mime_check', sql`${t.mime} IN ('image/png','image/jpeg')`),
    check('project_assets_size_bytes_check', sql`${t.sizeBytes} > 0`),
    check('project_assets_dims_check', sql`${t.width} > 0 AND ${t.height} > 0`),
  ],
);

// ============ project_revisions ============ (Save history + autosave/recovery)
export const projectRevisions = pgTable(
  'project_revisions',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    payload: jsonb('payload').notNull().$type<ProjectPayload>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('project_revisions_lookup_idx').on(t.projectId, t.kind, t.createdAt),
    check('project_revisions_kind_check', sql`${t.kind} IN ('manual','autosave')`),
  ],
);

// ============ stripe_webhook_events ============ (idempotency ledger)
export const stripeWebhookEvents = pgTable(
  'stripe_webhook_events',
  {
    id: text('id').primaryKey(), // Stripe event id ("evt_…")
    type: text('type').notNull(),
    payload: jsonb('payload').notNull(),
    status: text('status').notNull().default('received'),
    error: text('error'),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
  },
  (t) => [
    index('stripe_webhook_events_type_idx').on(t.type, t.receivedAt),
    check(
      'stripe_webhook_events_status_check',
      sql`${t.status} IN ('received','processed','skipped','failed')`,
    ),
  ],
);

// ============ usage_counters ============ (metered free-plan actions; monthly windows, UTC)
export const usageCounters = pgTable(
  'usage_counters',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    metric: text('metric').notNull(),
    periodStart: date('period_start', { mode: 'string' }).notNull(), // first day of UTC month
    count: integer('count').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.metric, t.periodStart] }),
    check('usage_counters_metric_check', sql`${t.metric} IN ('export','comparison','compress','ocr')`),
    check('usage_counters_count_check', sql`${t.count} >= 0`),
  ],
);
