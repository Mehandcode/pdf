// Auth business logic: register/login/logout/session lookup (foundation §5.3 auth, §6.1, §6.2).
import { eq, sql } from 'drizzle-orm';
import type { UserDTO } from '@pdfsuite/shared';
import type { Db } from '../../db/client';
import { billingAccounts, sessions, users } from '../../db/schema';
import { ApiError } from '../../plugins/errors';
import { hashPassword, verifyDummyPassword, verifyPassword } from './password';
import {
  computeExpiresAt,
  generateCsrfToken,
  generateSessionToken,
  hashSessionToken,
} from './session';

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  createdAt: Date;
}

export interface NewSession {
  token: string;
  csrfToken: string;
  expiresAt: Date;
}

export interface RegisterInput {
  email: string;
  password: string;
  displayName: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

function rowToAuthUser(row: { id: string; email: string; displayName: string; createdAt: Date }): AuthUser {
  return { id: row.id, email: row.email, displayName: row.displayName, createdAt: row.createdAt };
}

export function toUserDTO(user: AuthUser): UserDTO {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    createdAt: user.createdAt.toISOString(),
  };
}

export async function registerUser(
  db: Db,
  input: RegisterInput,
  ttlDays: number,
): Promise<{ user: AuthUser; session: NewSession }> {
  const passwordHash = await hashPassword(input.password);

  return db.transaction(async (tx) => {
    const existing = await tx
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.email}) = lower(${input.email})`)
      .limit(1);
    if (existing.length > 0) {
      throw new ApiError('CONFLICT', 'An account with that email already exists.');
    }

    const [user] = await tx
      .insert(users)
      .values({ email: input.email, passwordHash, displayName: input.displayName })
      .returning();

    await tx.insert(billingAccounts).values({ userId: user.id, plan: 'free', status: 'none' });

    const session = await createSessionRow(tx, user.id, ttlDays);

    return { user: rowToAuthUser(user), session };
  });
}

export async function loginUser(
  db: Db,
  input: LoginInput,
  ttlDays: number,
): Promise<{ user: AuthUser; session: NewSession }> {
  const rows = await db
    .select()
    .from(users)
    .where(sql`lower(${users.email}) = lower(${input.email})`)
    .limit(1);

  if (rows.length === 0) {
    // Blunt user-enumeration via timing: still run a real argon2 verify.
    await verifyDummyPassword(input.password);
    throw new ApiError('AUTH_REQUIRED', 'Invalid email or password.');
  }

  const user = rows[0];
  const ok = await verifyPassword(user.passwordHash, input.password);
  if (!ok) {
    throw new ApiError('AUTH_REQUIRED', 'Invalid email or password.');
  }

  const session = await createSessionRow(db, user.id, ttlDays);
  return { user: rowToAuthUser(user), session };
}

async function createSessionRow(
  db: Db,
  userId: string,
  ttlDays: number,
  meta?: { ip?: string; userAgent?: string },
): Promise<NewSession> {
  const { token, id } = generateSessionToken();
  const csrfToken = generateCsrfToken();
  const expiresAt = computeExpiresAt(ttlDays);

  await db.insert(sessions).values({
    id,
    userId,
    csrfToken,
    expiresAt,
    ip: meta?.ip,
    userAgent: meta?.userAgent,
  });

  return { token, csrfToken, expiresAt };
}

export async function deleteSession(db: Db, sessionId: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, sessionId));
}

export interface LoadedSession {
  user: AuthUser;
  session: { id: string; csrfToken: string; expiresAt: Date };
}

/**
 * Looks up a session by its raw cookie token. Returns null if absent/expired/unknown.
 * Applies rolling expiry (§6.1): extends `expiresAt` when the session is > 24h old on use.
 */
export async function loadSessionByToken(
  db: Db,
  rawToken: string,
  ttlDays: number,
): Promise<LoadedSession | null> {
  const id = hashSessionToken(rawToken);
  const now = new Date();

  const rows = await db
    .select({
      sessionId: sessions.id,
      csrfToken: sessions.csrfToken,
      expiresAt: sessions.expiresAt,
      lastUsedAt: sessions.lastUsedAt,
      userId: users.id,
      email: users.email,
      displayName: users.displayName,
      createdAt: users.createdAt,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(eq(sessions.id, id))
    .limit(1);

  if (rows.length === 0) return null;
  const row = rows[0];
  if (row.expiresAt.getTime() <= now.getTime()) return null;

  // Rolling extension: bump expiry once the session is more than 24h past its last use.
  const twentyFourHoursMs = 24 * 60 * 60 * 1000;
  if (now.getTime() - row.lastUsedAt.getTime() > twentyFourHoursMs) {
    const newExpiresAt = computeExpiresAt(ttlDays, now);
    await db
      .update(sessions)
      .set({ lastUsedAt: now, expiresAt: newExpiresAt })
      .where(eq(sessions.id, id));
    row.expiresAt = newExpiresAt;
  }

  return {
    user: {
      id: row.userId,
      email: row.email,
      displayName: row.displayName,
      createdAt: row.createdAt,
    },
    session: { id: row.sessionId, csrfToken: row.csrfToken, expiresAt: row.expiresAt },
  };
}
