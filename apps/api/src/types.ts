// Fastify instance/request decorations shared across plugins and modules.
import 'fastify';
import type { Db } from './db/client';
import type { Env } from './env';
import type { StripeClient } from './modules/billing/stripeClient';
import type { AuthUser } from './modules/auth/service';

declare module 'fastify' {
  interface FastifyInstance {
    db: Db;
    stripe: StripeClient;
    env: Env;
  }

  interface FastifyRequest {
    user: AuthUser | null;
    session: { id: string; csrfToken: string; expiresAt: Date } | null;
  }

  interface FastifyContextConfig {
    csrfExempt?: boolean;
  }
}
