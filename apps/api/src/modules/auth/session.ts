// Hand-rolled DB-backed session helpers (foundation §6.1). Token: 32 random bytes, base64url
// in the cookie; only sha256(token) is stored server-side (DB leak != session theft).
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyReply } from 'fastify';

export const SESSION_COOKIE = 'sid';
export const CSRF_COOKIE = 'csrf';

export function generateSessionToken(): { token: string; id: string } {
  const token = randomBytes(32).toString('base64url');
  const id = createHash('sha256').update(token).digest('hex');
  return { token, id };
}

export function generateCsrfToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function computeExpiresAt(ttlDays: number, from: Date = new Date()): Date {
  return new Date(from.getTime() + ttlDays * 24 * 60 * 60 * 1000);
}

/** Timing-safe comparison for the CSRF double-submit check (§6.3). */
export function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export interface CookieOptions {
  isProd: boolean;
  ttlDays: number;
}

export function setSessionCookies(
  reply: FastifyReply,
  token: string,
  csrfToken: string,
  opts: CookieOptions,
): void {
  const maxAge = opts.ttlDays * 24 * 60 * 60;
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: opts.isProd,
    sameSite: 'lax',
    path: '/',
    maxAge,
  });
  reply.setCookie(CSRF_COOKIE, csrfToken, {
    httpOnly: false,
    secure: opts.isProd,
    sameSite: 'lax',
    path: '/',
    maxAge,
  });
}

export function clearSessionCookies(reply: FastifyReply, isProd: boolean): void {
  reply.clearCookie(SESSION_COOKIE, { path: '/', secure: isProd, sameSite: 'lax' });
  reply.clearCookie(CSRF_COOKIE, { path: '/', secure: isProd, sameSite: 'lax' });
}
