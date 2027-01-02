import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import websocket from '@fastify/websocket';
import {
  type AuthSettings,
  type Ok,
  type ParsedQuery,
  type TileSource,
  type UserName,
  API_PREFIX,
  MAX_FRAME,
  queries,
  routes,
} from '@military/api';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  type Actor,
  type Db,
  type Live,
  ApiError,
  admin,
  requireDefinedTerms,
  artifacts,
  audit,
  auditLog,
  comments,
  createLive,
  exportArtifact,
  listAudit,
  objects,
  plans,
  processes,
  relationships,
  itemRole,
  requireItemRole,
  requireRole,
  sharing,
  requireSystemAdmin,
  reviews,
  touchSession,
  verifyAudit,
  workspaces,
} from '@military/core';
import { type AuthConfig, type Authenticated, createAuthenticator } from './auth.ts';
import { handle } from './routes.ts';
import { discover, registerSignIn } from './signin.ts';

export interface MilitaryApiOptions {
  /** Its vocabulary, given to `connect`, sets the terms the API uses. */
  db: Db;
  auth: AuthConfig;
  /**
   * The live editing rooms. Give one to share it with your own code, and close it yourself after the server;
   * otherwise the plugin makes one and closes it when the server closes.
   */
  live?: Live | undefined;
  /** A map tile server for the browser to use. Without one, maps show a bundled world outline. */
  tiles?: TileSource | undefined;
  /** Requests each client may make in a minute, or false to leave rate limiting to you. Default 600. */
  rateLimit?: { max: number } | false | undefined;
  /**
   * Refuse to start if the database holds a level, workspace kind or relationship kind that the vocabulary lacks.
   * Default true; see `undefinedTerms` in @military/core. Run migrations first.
   */
  checkTerms?: boolean | undefined;
}

/**
 * The military.core API as a Fastify plugin: `app.register(militaryApi, { db, auth })`.
 *
 * It adds the REST API under /api/v1, the live editing socket, /openapi.json, /auth/config, and with single
 * sign-on the /auth routes. Its validation, error handling and rate limit apply only to its own routes. Register it
 * without a prefix: the web app and the sign-in callback expect these paths.
 *
 * Left to the host: security headers (see the server app for a strict content security policy), serving the web
 * app, health checks and logging.
 */
export const militaryApi: FastifyPluginAsync<MilitaryApiOptions> = async (app, options) => {
  if (app.prefix) throw new Error(`Register militaryApi without a prefix (it was given ${app.prefix})`);
  const { db } = options;
  if (options.checkTerms !== false) await requireDefinedTerms(db);
  const live = options.live ?? createLive(db, app.log);
  // Rooms are saved before connections are cut.
  if (!options.live) app.addHook('preClose', () => live.close());
  const oidc = options.auth.mode === 'oidc' ? await discover(options.auth) : undefined;
  const authenticate = createAuthenticator(db, options.auth, oidc?.serverMetadata().jwks_uri);
  const actors = new WeakMap<FastifyRequest, Authenticated>();
  const actorOf = (request: FastifyRequest): Actor => {
    const actor = actors.get(request)?.actor;
    if (!actor) throw new ApiError(401, 'Sign-in required');
    return actor;
  };
  const sessionOf = (request: FastifyRequest) => actors.get(request)?.session;

  // Zod schemas both validate requests and generate the OpenAPI document.
  app.setValidatorCompiler<z.ZodType>(({ schema }) => (value) => {
    const result = schema.safeParse(value);
    if (result.success) return { value: result.data };
    const detail = result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
    return { error: new ApiError(400, 'The request is not valid', detail) };
  });
  await app.register(swagger, {
    openapi: { openapi: '3.1.0', info: { title: 'military.core API', version: '1' } },
    transform: ({ schema, url }) => ({
      url,
      schema: Object.fromEntries(
        Object.entries(schema ?? {}).map(([part, value]) => {
          if (!(value instanceof z.ZodType)) return [part, value];
          const { $schema: _, ...json } = z.toJSONSchema(value, { io: 'input' });
          return [part, json];
        }),
      ),
    }),
  });

  app.setErrorHandler(async (error, request, reply) => {
    if (error instanceof ApiError) {
      const actor = actors.get(request)?.actor;
      if (error.status === 403 && actor) {
        await db.tx((tx) =>
          audit(tx, {
            actorId: actor.id,
            action: 'access.denied',
            resourceType: 'route',
            resourceId: `${request.method} ${request.url.split('?')[0]}`,
          }),
        );
      }
      return reply.status(error.status).send({ error: error.message, detail: error.detail });
    }
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status < 500) return reply.status(status).send({ error: (error as Error).message });
    request.log.error(error);
    return reply.status(500).send({ error: 'Something went wrong on the server' });
  });

  if (options.rateLimit !== false) await app.register(rateLimit, { max: options.rateLimit?.max ?? 600, timeWindow: '1 minute' });

  // A host that already uses @fastify/websocket keeps its own settings; frames over MAX_FRAME are refused anyway.
  if (!app.hasDecorator('websocketServer')) await app.register(websocket, { options: { maxPayload: MAX_FRAME } });
  app.get<{ Querystring: ParsedQuery<'ticket'> }>(
    `${API_PREFIX}/live`,
    {
      websocket: true,
      // Keeps the ticket out of request logs. It is single-use and short-lived in any case.
      logLevel: 'warn',
      schema: { querystring: queries.ticket, description: 'WebSocket for live editing. Get a ticket from POST /live/ticket.' },
    },
    (socket, request) => {
      // Browsers always say which page opened a connection; one from another site is refused.
      const origin = request.headers.origin;
      if (options.auth.mode === 'oidc' && origin && origin !== new URL(options.auth.publicUrl).origin) return socket.close(4403, 'Wrong origin');
      void live.connect(socket, request.query.ticket).catch((error: unknown) => {
        request.log.error(error);
        socket.close(1011);
      });
    },
  );

  app.get('/openapi.json', { schema: { hide: true } }, async () => app.swagger());

  // Public: the page needs to know how to sign in before anyone has.
  const signIn: AuthSettings = { mode: options.auth.mode, notice: options.auth.mode === 'oidc' ? (options.auth.signInNotice ?? null) : null };
  handle(app, routes.authConfig, async () => signIn);
  if (options.auth.mode === 'oidc') registerSignIn(app, db, live, options.auth, oidc!);

  if (options.auth.mode === 'dev') {
    handle(app, routes.devUsers, async () => {
      const { rows } = await db.query<UserName>('select subject, display_name as "displayName" from users order by display_name');
      return rows;
    });
  }

  await app.register(
    async (api) => {
      api.setNotFoundHandler((_request, reply) => reply.status(404).send({ error: 'Not found' }));
      api.addHook('onRequest', async (request) => {
        actors.set(request, await authenticate(request));
        // Changes count as activity; reading does not, so pages that refresh themselves do not keep a session open.
        const session = sessionOf(request);
        if (session && options.auth.mode === 'oidc' && !['GET', 'HEAD'].includes(request.method)) {
          await touchSession(db, session.hash, options.auth.session);
        }
      });

      const announce = (request: FastifyRequest, object: objects.PlanObject) => {
        live.changed([object.id], actorOf(request).id);
        return object;
      };
      const ok: Ok = { ok: true };

      handle(api, routes.me, async (request) => actorOf(request));
      const sessionTimes = options.auth.mode === 'oidc' ? options.auth.session : undefined;
      const sessionInfo = async (request: FastifyRequest, limits?: { idleExpiresAt: Date; expiresAt: Date }) => {
        const session = sessionOf(request);
        const { rows } = await db.query<{ previous: Date | null }>('select previous_sign_in_at as previous from users where id = $1', [actorOf(request).id]);
        return {
          idleExpiresAt: limits?.idleExpiresAt ?? session?.idleExpiresAt ?? null,
          expiresAt: limits?.expiresAt ?? session?.expiresAt ?? null,
          idleMinutes: sessionTimes?.idleMinutes ?? null,
          previousSignInAt: rows[0]?.previous ?? null,
        };
      };
      handle(api, routes.session, (request) => sessionInfo(request));
      handle(api, routes.sessionActivity, async (request) => {
        const session = sessionOf(request);
        return sessionInfo(request, session && sessionTimes ? await touchSession(db, session.hash, sessionTimes) : undefined);
      });

      handle(api, routes.users, (request) => workspaces.listUsers(db, actorOf(request)));
      handle(api, routes.people, (request) => admin.listPeople(db, actorOf(request), request.query));
      handle(api, routes.directory, (request) => admin.directory(db, actorOf(request), request.query.q, request.query.includeDisabled === 'true'));
      handle(api, routes.setClearance, async (request) => {
        await admin.setClearance(db, actorOf(request), request.params.id, request.body);
        await live.recheck();
        return ok;
      });
      handle(api, routes.setRoles, async (request) => {
        await admin.setRoles(db, actorOf(request), request.params.id, request.body);
        return ok;
      });
      handle(api, routes.endSessions, async (request) => {
        const ended = await admin.endSessions(db, actorOf(request), request.params.id, request.body);
        await live.recheck();
        return { ended };
      });
      handle(api, routes.caveats, () => admin.listCaveats(db));
      handle(api, routes.addCaveat, (request) => admin.addCaveat(db, actorOf(request), request.body));
      handle(api, routes.removeCaveat, async (request) => {
        await admin.removeCaveat(db, actorOf(request), request.params.name);
        return ok;
      });
      handle(api, routes.adminWorkspaces, (request) => workspaces.adminWorkspaces(db, actorOf(request)));
      handle(api, routes.setDisabled, async (request) => {
        await admin.setUserDisabled(db, actorOf(request), request.params.id, request.body);
        await live.recheck();
        return ok;
      });

      handle(api, routes.workspaces, (request) => workspaces.listWorkspaces(db, actorOf(request)));
      handle(api, routes.createWorkspace, (request) => workspaces.createWorkspace(db, actorOf(request), request.body));
      handle(api, routes.members, (request) => workspaces.listMembers(db, actorOf(request), request.params.id));
      handle(api, routes.setMember, async (request) => {
        await workspaces.setMember(db, actorOf(request), request.params.id, request.body.subject, request.body.role);
        await live.recheck();
        return ok;
      });
      handle(api, routes.setWorkspaceSettings, async (request) => {
        await workspaces.setWorkspaceSettings(db, actorOf(request), request.params.id, request.body);
        return ok;
      });
      handle(api, routes.types, (request) => workspaces.listTypes(db, actorOf(request), request.params.id));
      handle(api, routes.saveType, (request) => workspaces.saveType(db, actorOf(request), request.params.id, request.params.key, request.body));
      handle(api, routes.processes, (request) => processes.listProcesses(db, actorOf(request), request.params.id));
      handle(api, routes.saveProcess, (request) => processes.saveProcess(db, actorOf(request), request.params.id, request.params.key, request.body));

      handle(api, routes.workspaceAudit, async (request) => {
        await requireRole(db, actorOf(request), request.params.id, 'admin');
        return listAudit(db, request.params.id, request.query.before, request.query.limit);
      });
      handle(api, routes.audit, (request) => auditLog.readAudit(db, actorOf(request), request.query));
      handle(api, routes.auditActions, (request) => auditLog.auditActions(db, actorOf(request)));
      handle(api, routes.verifyAudit, async (request) => {
        requireSystemAdmin(actorOf(request));
        return verifyAudit(db);
      });

      handle(api, routes.objects, (request) => objects.listObjects(db, actorOf(request), request.query));
      handle(api, routes.createObject, async (request) => announce(request, await objects.createObject(db, actorOf(request), request.body)));
      handle(api, routes.object, (request) => objects.getObject(db, actorOf(request), request.params.id));
      handle(api, routes.updateObject, async (request) => announce(request, await objects.updateObject(db, actorOf(request), request.params.id, request.body)));
      handle(api, routes.deleteObject, async (request) => {
        await objects.deleteObject(db, actorOf(request), request.params.id, request.query.expectedRevision);
        live.changed([request.params.id], actorOf(request).id);
        return ok;
      });
      handle(api, routes.revisions, (request) => objects.listRevisions(db, actorOf(request), request.params.id));
      handle(api, routes.restoreRevision, async (request) =>
        announce(request, await objects.restoreRevision(db, actorOf(request), request.params.id, request.body)),
      );

      handle(api, routes.plans, (request) => plans.listPlans(db, actorOf(request), request.query.workspaceId));
      handle(api, routes.plan, (request) => plans.getPlan(db, actorOf(request), live, request.params.id));
      handle(api, routes.addToPlan, async (request) => {
        const added = await plans.addToPlan(db, actorOf(request), request.params.id, request.body);
        live.changed([request.params.id, added.object.id], actorOf(request).id);
        return added;
      });
      handle(api, routes.createInPlan, async (request) => {
        const added = await plans.createInPlan(db, actorOf(request), live, request.params.id, request.body);
        live.changed([request.params.id, added.object.id], actorOf(request).id);
        return added;
      });
      handle(api, routes.removeFromSlot, async (request) => {
        live.changed(await plans.removeFromSlot(db, actorOf(request), request.params.id, request.params.relationshipId), actorOf(request).id);
        return ok;
      });
      handle(api, routes.removeFromPlan, async (request) => {
        live.changed(await plans.removeFromPlan(db, actorOf(request), request.params.id, request.params.objectId), actorOf(request).id);
        return ok;
      });
      handle(api, routes.runAction, async (request) => {
        const result = await plans.runAction(db, actorOf(request), live, request.params.id, request.params.step, request.params.action);
        live.changed([request.params.id, result.matrix], actorOf(request).id);
        return result;
      });
      handle(api, routes.setStepStatus, async (request) => {
        await plans.setStepStatus(db, actorOf(request), request.params.id, request.params.step, request.body.status);
        live.changed([request.params.id], actorOf(request).id);
        return ok;
      });

      handle(api, routes.planPeople, (request) => reviews.listPeople(db, actorOf(request), request.params.id));
      handle(api, routes.setPlanPerson, async (request) => {
        await reviews.setPerson(db, actorOf(request), request.params.id, request.body);
        live.changed([request.params.id], actorOf(request).id);
        return ok;
      });
      handle(api, routes.reviews, (request) => reviews.listReviews(db, actorOf(request), live, request.params.id, request.query.objectId));
      handle(api, routes.submit, async (request) => {
        const review = await reviews.submit(db, actorOf(request), live, request.params.id, request.body);
        live.changed([request.params.id, review.objectId], actorOf(request).id);
        return review;
      });
      const reviewed = (request: FastifyRequest, review: reviews.Review) => {
        live.changed([review.planId, review.objectId], actorOf(request).id);
        return review;
      };
      handle(api, routes.setOpinion, async (request) => reviewed(request, await reviews.setOpinion(db, actorOf(request), live, request.params.id, request.body)));
      handle(api, routes.decide, async (request) => reviewed(request, await reviews.decide(db, actorOf(request), live, request.params.id, request.body)));
      handle(api, routes.withdraw, async (request) => reviewed(request, await reviews.withdraw(db, actorOf(request), live, request.params.id, request.body)));
      handle(api, routes.reviewChanges, (request) => reviews.reviewChanges(db, actorOf(request), live, request.params.id));
      handle(api, routes.waiting, (request) => reviews.waiting(db, actorOf(request)));

      handle(api, routes.relationships, (request) => relationships.listRelationships(db, actorOf(request), request.params.id));
      handle(api, routes.impact, (request) => relationships.analyzeImpact(db, actorOf(request), request.params.id));
      handle(api, routes.createRelationship, async (request) => {
        const created = await relationships.createRelationship(db, actorOf(request), request.body);
        live.changed([created.from, created.to], actorOf(request).id);
        return created;
      });
      handle(api, routes.removeRelationship, async (request) => {
        live.changed(await relationships.removeRelationship(db, actorOf(request), request.params.id), actorOf(request).id);
        return ok;
      });

      handle(api, routes.liveTicket, async (request) => ({ ticket: live.issueTicket(actorOf(request), sessionOf(request)?.hash) }));
      handle(api, routes.mapSettings, async () => ({ tiles: options.tiles ?? null }));
      handle(api, routes.vocabulary, async (request) => {
        actorOf(request);
        return db.vocabulary.toJSON();
      });
      handle(api, routes.createArtifact, async (request) => announce(request, await artifacts.createArtifact(db, actorOf(request), live, request.body)));
      handle(api, routes.exportArtifact, async (request, reply) => {
        const file = await exportArtifact(db, actorOf(request), live, request.params.id, request.query.format);
        return reply
          .type(file.mediaType)
          .header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`)
          .header('cache-control', 'no-store')
          .send(file.data);
      });
      handle(api, routes.versions, (request) => artifacts.listVersions(db, actorOf(request), request.params.id));
      handle(api, routes.saveVersion, async (request) => {
        const actor = actorOf(request);
        const artifact = await artifacts.getArtifact(db, actor, request.params.id);
        await requireItemRole(db, actor, artifact, 'editor');
        await live.saveVersion(actor, artifact.id, artifact.type, request.body.note);
        return ok;
      });
      handle(api, routes.versionText, (request) => artifacts.versionText(db, actorOf(request), request.params.id, request.params.version));
      handle(api, routes.restoreVersion, async (request) => {
        await artifacts.restoreVersion(db, actorOf(request), live, request.params.id, request.params.version);
        live.changed([request.params.id], actorOf(request).id);
        return ok;
      });

      handle(api, routes.comments, (request) => comments.listComments(db, actorOf(request), request.params.id));
      handle(api, routes.addComment, async (request) => {
        const { id: commentId, notified } = await comments.addComment(db, actorOf(request), request.params.id, request.body);
        live.changed([request.params.id], actorOf(request).id);
        live.notify(notified, request.params.id);
        return { id: commentId };
      });
      handle(api, routes.setResolved, async (request) => {
        live.changed([await comments.setResolved(db, actorOf(request), request.params.id, request.body.resolved)], actorOf(request).id);
        return ok;
      });
      handle(api, routes.sharing, (request) => sharing.getSharing(db, actorOf(request), request.params.id));
      handle(api, routes.share, async (request) => {
        await sharing.setGrant(db, actorOf(request), request.params.id, request.body);
        // Open editors close for anyone who lost access; pages showing the plan reload.
        await live.recheck();
        live.changed([request.params.id], actorOf(request).id);
        return ok;
      });
      handle(api, routes.shareCandidates, (request) => sharing.shareCandidates(db, actorOf(request), request.params.id, request.query.q));
      handle(api, routes.groups, (request) => sharing.listGroups(db, actorOf(request), request.query.orgId));
      handle(api, routes.createGroup, (request) => sharing.createGroup(db, actorOf(request), request.body));
      handle(api, routes.setGroupMember, async (request) => {
        await sharing.setGroupMember(db, actorOf(request), request.params.id, request.body);
        await live.recheck();
        return ok;
      });
      handle(api, routes.deleteGroup, async (request) => {
        await sharing.deleteGroup(db, actorOf(request), request.params.id);
        await live.recheck();
        return ok;
      });
      handle(api, routes.itemRole, async (request) => {
        const actor = actorOf(request);
        const role = await itemRole(db, actor, await objects.getObject(db, actor, request.params.id));
        if (!role) throw new ApiError(404, 'Object not found');
        return { role };
      });
      handle(api, routes.inbox, (request) => comments.listInbox(db, actorOf(request)));
      handle(api, routes.markRead, async (request) => {
        await comments.markRead(db, actorOf(request), request.body.ids);
        return ok;
      });
    },
    { prefix: API_PREFIX },
  );
};
