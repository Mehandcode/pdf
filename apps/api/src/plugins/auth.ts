// Session lookup decorator (foundation §3, §6.1): populates request.user / request.session
// from the `sid` cookie on every request. Does NOT enforce auth — see middleware/requireAuth.ts
// for the preHandler that rejects unauthenticated requests.
import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import { loadSessionByToken } from '../modules/auth/service';
import { SESSION_COOKIE } from '../modules/auth/session';

export const authPlugin = fp(async function authPlugin(app: FastifyInstance) {
  app.decorateRequest('user', null);
  app.decorateRequest('session', null);

  app.addHook('onRequest', async (request) => {
    const token = request.cookies[SESSION_COOKIE];
    if (!token) return;

    const loaded = await loadSessionByToken(app.db, token, app.env.SESSION_TTL_DAYS);
    if (!loaded) return;

    request.user = loaded.user;
    request.session = loaded.session;
  });
});
