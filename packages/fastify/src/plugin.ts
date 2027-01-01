import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import websocket from '@fastify/websocket';
import {
  type ParsedBody,
  type ParsedParams,
  type ParsedQuery,
  type AuthSettings,
  type LiveTicket,
  type MapSettings,
  type Ok,
  type SessionsEnded,
  type TileSource,
  type Vocabulary,
  API_PREFIX,
  MAX_FRAME,
  bodies,
  params,
  queries,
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
  requireRole,
  requireSystemAdmin,
  reviews,
  touchSession,
  verifyAudit,
  workspaces,
} from '@military/core';
import { type AuthConfig, type Authenticated, createAuthenticator } from './auth.ts';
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
  app.get('/auth/config', { schema: { hide: true } }, async () => signIn);
  if (options.auth.mode === 'oidc') registerSignIn(app, db, live, options.auth, oidc!);

  if (options.auth.mode === 'dev') {
    app.get('/dev/users', { schema: { hide: true } }, async () => {
      const { rows } = await db.query('select subject, display_name as "displayName" from users order by display_name');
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

      api.get('/me', async (request) => actorOf(request));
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
      api.get('/session', { schema: { description: 'When the session ends, and when the person last signed in before this time' } }, (request) =>
        sessionInfo(request),
      );
      api.post('/session/activity', { schema: { description: 'Keeps the session open while the person is using the app' } }, async (request) => {
        const session = sessionOf(request);
        return sessionInfo(request, session && sessionTimes ? await touchSession(db, session.hash, sessionTimes) : undefined);
      });

      api.get('/users', (request) => workspaces.listUsers(db, actorOf(request)));
      api.get<{ Querystring: ParsedQuery<'people'> }>(
        '/admin/people',
        { schema: { querystring: queries.people, description: 'Everyone, with their access, roles, workspaces and sessions. For system administrators and security officers.' } },
        (request) => admin.listPeople(db, actorOf(request), request.query),
      );
      api.get<{ Querystring: ParsedQuery<'directory'> }>(
        '/directory',
        { schema: { querystring: queries.directory, description: 'Finds people by name, ID or email, for administrators adding members. Names and IDs only.' } },
        (request) => admin.directory(db, actorOf(request), request.query.q, request.query.includeDisabled === 'true'),
      );
      api.put<{ Params: ParsedParams<'id'>; Body: ParsedBody<'clearance'> }>(
        '/users/:id/clearance',
        { schema: { params: params.id, body: bodies.clearance, description: "Sets someone's clearance and caveats. Security officers only, never above their own." } },
        async (request) => {
          await admin.setClearance(db, actorOf(request), request.params.id, request.body);
          await live.recheck();
          return { ok: true } satisfies Ok;
        },
      );
      api.put<{ Params: ParsedParams<'id'>; Body: ParsedBody<'roles'> }>(
        '/users/:id/roles',
        { schema: { params: params.id, body: bodies.roles, description: "Sets someone's system roles. System administrators only." } },
        async (request) => {
          await admin.setRoles(db, actorOf(request), request.params.id, request.body);
          return { ok: true } satisfies Ok;
        },
      );
      api.post<{ Params: ParsedParams<'id'>; Body: ParsedBody<'reasoned'> }>(
        '/users/:id/sessions/end',
        { schema: { params: params.id, body: bodies.reasoned, description: "Ends all of someone's sessions. They can sign in again." } },
        async (request) => {
          const ended = await admin.endSessions(db, actorOf(request), request.params.id, request.body);
          await live.recheck();
          return { ended } satisfies SessionsEnded;
        },
      );
      api.get('/caveats', { schema: { description: 'The caveats people can be granted' } }, () => admin.listCaveats(db));
      api.post<{ Body: ParsedBody<'caveat'> }>('/caveats', { schema: { body: bodies.caveat } }, async (request, reply) => {
        reply.status(201);
        return admin.addCaveat(db, actorOf(request), request.body);
      });
      api.delete<{ Params: ParsedParams<'caveat'> }>('/caveats/:name', { schema: { params: params.caveat } }, async (request) => {
        await admin.removeCaveat(db, actorOf(request), request.params.name);
        return { ok: true } satisfies Ok;
      });
      api.get('/admin/workspaces', { schema: { description: 'The workspaces you administer; every workspace for a system administrator' } }, (request) =>
        workspaces.adminWorkspaces(db, actorOf(request)),
      );

      api.put<{ Params: ParsedParams<'id'>; Body: ParsedBody<'disabled'> }>(
        '/users/:id/disabled',
        { schema: { params: params.id, body: bodies.disabled, description: 'Disables or enables a person. Disabling ends their sessions at once.' } },
        async (request) => {
          await admin.setUserDisabled(db, actorOf(request), request.params.id, request.body);
          await live.recheck();
          return { ok: true } satisfies Ok;
        },
      );

      api.get('/workspaces', (request) => workspaces.listWorkspaces(db, actorOf(request)));
      api.post<{ Body: ParsedBody<'workspace'> }>(
        '/workspaces',
        { schema: { body: bodies.workspace } },
        async (request, reply) => {
          reply.status(201);
          return workspaces.createWorkspace(db, actorOf(request), request.body);
        },
      );
      api.get<{ Params: ParsedParams<'id'> }>('/workspaces/:id/members', { schema: { params: params.id } }, (request) =>
        workspaces.listMembers(db, actorOf(request), request.params.id),
      );
      api.put<{ Params: ParsedParams<'id'>; Body: ParsedBody<'member'> }>(
        '/workspaces/:id/members',
        { schema: { params: params.id, body: bodies.member, description: 'Sets a role, or removes the member if role is null' } },
        async (request) => {
          await workspaces.setMember(db, actorOf(request), request.params.id, request.body.subject, request.body.role);
          await live.recheck();
          return { ok: true } satisfies Ok;
        },
      );

      api.put<{ Params: ParsedParams<'id'>; Body: ParsedBody<'settings'> }>(
        '/workspaces/:id/settings',
        { schema: { params: params.id, body: bodies.settings, description: 'allowSelfApproval lets the person who submitted an item approve it' } },
        async (request) => {
          await workspaces.setWorkspaceSettings(db, actorOf(request), request.params.id, request.body);
          return { ok: true } satisfies Ok;
        },
      );
      api.get<{ Params: ParsedParams<'id'> }>('/workspaces/:id/types', { schema: { params: params.id } }, (request) =>
        workspaces.listTypes(db, actorOf(request), request.params.id),
      );
      api.put<{ Params: ParsedParams<'keyed'>; Body: ParsedBody<'type'> }>(
        '/workspaces/:id/types/:key',
        { schema: { params: params.keyed, body: bodies.type, description: 'Creates a type when expectedVersion is 0' } },
        (request) =>
          workspaces.saveType(db, actorOf(request), request.params.id, request.params.key, request.body),
      );

      api.get<{ Params: ParsedParams<'id'> }>('/workspaces/:id/processes', { schema: { params: params.id } }, (request) =>
        processes.listProcesses(db, actorOf(request), request.params.id),
      );
      api.put<{ Params: ParsedParams<'keyed'>; Body: ParsedBody<'process'> }>(
        '/workspaces/:id/processes/:key',
        {
          schema: {
            params: params.keyed,
            body: bodies.process,
            description: 'Creates a planning process when expectedVersion is 0. Workspaces below this one can use it too.',
          },
        },
        (request) => processes.saveProcess(db, actorOf(request), request.params.id, request.params.key, request.body),
      );

      api.get<{ Params: ParsedParams<'id'>; Querystring: ParsedQuery<'workspaceAudit'> }>(
        '/workspaces/:id/audit',
        { schema: { params: params.id, querystring: queries.workspaceAudit } },
        async (request) => {
          await requireRole(db, actorOf(request), request.params.id, 'admin');
          return listAudit(db, request.params.id, request.query.before, request.query.limit);
        },
      );
      api.get<{ Querystring: ParsedQuery<'audit'> }>(
        '/admin/audit',
        {
          schema: {
            querystring: queries.audit,
            description: "Audit events, newest first. System administrators read all; workspace admins read their workspaces'. Titles only for items the reader can see.",
          },
        },
        (request) => auditLog.readAudit(db, actorOf(request), request.query),
      );
      api.get('/admin/audit/actions', { schema: { description: 'The actions in the audit events the reader may read' } }, (request) =>
        auditLog.auditActions(db, actorOf(request)),
      );
      api.get('/audit/verify', async (request) => {
        requireSystemAdmin(actorOf(request));
        return verifyAudit(db);
      });

      api.get<{ Querystring: ParsedQuery<'objects'> }>(
        '/objects',
        { schema: { querystring: queries.objects } },
        (request) => objects.listObjects(db, actorOf(request), request.query),
      );
      api.post<{ Body: ParsedBody<'createObject'> }>(
        '/objects',
        { schema: { body: bodies.createObject } },
        async (request, reply) => {
          reply.status(201);
          return announce(request, await objects.createObject(db, actorOf(request), request.body));
        },
      );
      api.get<{ Params: ParsedParams<'id'> }>('/objects/:id', { schema: { params: params.id } }, (request) =>
        objects.getObject(db, actorOf(request), request.params.id),
      );
      api.patch<{ Params: ParsedParams<'id'>; Body: ParsedBody<'updateObject'> }>(
        '/objects/:id',
        { schema: { params: params.id, body: bodies.updateObject, description: 'data, when given, replaces all field values' } },
        async (request) => announce(request, await objects.updateObject(db, actorOf(request), request.params.id, request.body)),
      );
      api.delete<{ Params: ParsedParams<'id'>; Querystring: ParsedQuery<'deleteObject'> }>(
        '/objects/:id',
        { schema: { params: params.id, querystring: queries.deleteObject } },
        async (request) => {
          await objects.deleteObject(db, actorOf(request), request.params.id, request.query.expectedRevision);
          live.changed([request.params.id], actorOf(request).id);
          return { ok: true } satisfies Ok;
        },
      );
      api.get<{ Params: ParsedParams<'id'> }>('/objects/:id/revisions', { schema: { params: params.id } }, (request) =>
        objects.listRevisions(db, actorOf(request), request.params.id),
      );
      api.post<{ Params: ParsedParams<'id'>; Body: ParsedBody<'restore'> }>(
        '/objects/:id/restore',
        { schema: { params: params.id, body: bodies.restore } },
        async (request) => announce(request, await objects.restoreRevision(db, actorOf(request), request.params.id, request.body)),
      );

      api.get<{ Querystring: ParsedQuery<'plans'> }>(
        '/plans',
        { schema: { querystring: queries.plans, description: "The workspace's plans, with each step's status" } },
        (request) => plans.listPlans(db, actorOf(request), request.query.workspaceId),
      );
      api.get<{ Params: ParsedParams<'id'> }>(
        '/plans/:id',
        { schema: { params: params.id, description: "A plan with its process, step status and the items you can see in its slots" } },
        (request) => plans.getPlan(db, actorOf(request), live, request.params.id),
      );
      api.post<{ Params: ParsedParams<'id'>; Body: ParsedBody<'slotItem'> }>(
        '/plans/:id/items',
        { schema: { params: params.id, body: bodies.slotItem, description: 'Puts an existing item into a slot' } },
        async (request, reply) => {
          const added = await plans.addToSlot(db, actorOf(request), request.params.id, request.body);
          live.changed([request.params.id, added.object.id], actorOf(request).id);
          reply.status(201);
          return added;
        },
      );
      api.post<{ Params: ParsedParams<'id'>; Body: ParsedBody<'slotNew'> }>(
        '/plans/:id/items/new',
        { schema: { params: params.id, body: bodies.slotNew, description: "Creates an item from the slot's template and puts it in the slot" } },
        async (request, reply) => {
          const added = await plans.createInSlot(db, actorOf(request), live, request.params.id, request.body);
          live.changed([request.params.id, added.object.id], actorOf(request).id);
          reply.status(201);
          return added;
        },
      );
      api.delete<{ Params: ParsedParams<'planItem'> }>(
        '/plans/:id/items/:relationshipId',
        { schema: { params: params.planItem, description: 'Takes an item out of a slot without deleting it' } },
        async (request) => {
          live.changed(await plans.removeFromSlot(db, actorOf(request), request.params.id, request.params.relationshipId), actorOf(request).id);
          return { ok: true } satisfies Ok;
        },
      );
      api.post<{ Params: ParsedParams<'action'> }>(
        '/plans/:id/steps/:step/actions/:action',
        { schema: { params: params.action, description: "Runs one of a step's actions, such as adding the plan's courses of action to its comparison" } },
        async (request) => {
          const result = await plans.runAction(db, actorOf(request), live, request.params.id, request.params.step, request.params.action);
          live.changed([request.params.id, result.matrix], actorOf(request).id);
          return result;
        },
      );
      api.put<{ Params: ParsedParams<'step'>; Body: ParsedBody<'stepStatus'> }>(
        '/plans/:id/steps/:step',
        { schema: { params: params.step, body: bodies.stepStatus } },
        async (request) => {
          await plans.setStepStatus(db, actorOf(request), request.params.id, request.params.step, request.body.status);
          live.changed([request.params.id], actorOf(request).id);
          return { ok: true } satisfies Ok;
        },
      );

      api.get<{ Params: ParsedParams<'id'> }>('/plans/:id/people', { schema: { params: params.id } }, (request) =>
        reviews.listPeople(db, actorOf(request), request.params.id),
      );
      api.put<{ Params: ParsedParams<'id'>; Body: ParsedBody<'person'> }>(
        '/plans/:id/people',
        { schema: { params: params.id, body: bodies.person, description: 'Names an owner, reviewer or approver, or removes them. One approver per plan.' } },
        async (request) => {
          await reviews.setPerson(db, actorOf(request), request.params.id, request.body);
          live.changed([request.params.id], actorOf(request).id);
          return { ok: true } satisfies Ok;
        },
      );
      api.get<{ Params: ParsedParams<'id'>; Querystring: ParsedQuery<'reviews'> }>(
        '/plans/:id/reviews',
        { schema: { params: params.id, querystring: queries.reviews, description: "Reviews of the plan's items, newest first" } },
        (request) => reviews.listReviews(db, actorOf(request), live, request.params.id, request.query.objectId),
      );
      api.post<{ Params: ParsedParams<'id'>; Body: ParsedBody<'submit'> }>(
        '/plans/:id/reviews',
        { schema: { params: params.id, body: bodies.submit, description: "Submits the plan, or an item in it, to the plan's approver" } },
        async (request, reply) => {
          const review = await reviews.submit(db, actorOf(request), live, request.params.id, request.body);
          live.changed([request.params.id, review.objectId], actorOf(request).id);
          reply.status(201);
          return review;
        },
      );
      const reviewed = (request: FastifyRequest, review: reviews.Review) => {
        live.changed([review.planId, review.objectId], actorOf(request).id);
        return review;
      };
      api.put<{ Params: ParsedParams<'id'>; Body: ParsedBody<'opinion'> }>(
        '/reviews/:id/opinion',
        { schema: { params: params.id, body: bodies.opinion, description: "A reviewer's concurrence" } },
        async (request) => reviewed(request, await reviews.setOpinion(db, actorOf(request), live, request.params.id, request.body)),
      );
      api.post<{ Params: ParsedParams<'id'>; Body: ParsedBody<'decision'> }>(
        '/reviews/:id/decision',
        { schema: { params: params.id, body: bodies.decision, description: 'The approver approves or sends back. Sending back needs a reason.' } },
        async (request) => reviewed(request, await reviews.decide(db, actorOf(request), live, request.params.id, request.body)),
      );
      api.post<{ Params: ParsedParams<'id'>; Body: ParsedBody<'withdraw'> }>(
        '/reviews/:id/withdraw',
        { schema: { params: params.id, body: bodies.withdraw, description: 'Withdraws a submission, or an approval (which needs a reason)' } },
        async (request) => reviewed(request, await reviews.withdraw(db, actorOf(request), live, request.params.id, request.body)),
      );

      api.get<{ Params: ParsedParams<'id'> }>('/objects/:id/relationships', { schema: { params: params.id } }, (request) =>
        relationships.listRelationships(db, actorOf(request), request.params.id),
      );
      api.get<{ Params: ParsedParams<'id'> }>('/objects/:id/impact', { schema: { params: params.id } }, (request) =>
        relationships.analyzeImpact(db, actorOf(request), request.params.id),
      );
      api.post<{ Body: ParsedBody<'relationship'> }>(
        '/relationships',
        { schema: { body: bodies.relationship } },
        async (request, reply) => {
          reply.status(201);
          const created = await relationships.createRelationship(db, actorOf(request), request.body);
          live.changed([created.from, created.to], actorOf(request).id);
          return created;
        },
      );
      api.delete<{ Params: ParsedParams<'id'> }>('/relationships/:id', { schema: { params: params.id } }, async (request) => {
        live.changed(await relationships.removeRelationship(db, actorOf(request), request.params.id), actorOf(request).id);
        return { ok: true } satisfies Ok;
      });

      api.post('/live/ticket', async (request) => ({ ticket: live.issueTicket(actorOf(request), sessionOf(request)?.hash) }) satisfies LiveTicket);

      api.get('/map-settings', async (): Promise<MapSettings> => ({ tiles: options.tiles ?? null }));
      api.get('/vocabulary', { schema: { description: "The installation's levels, item types, relationships, processes, workspace kinds and templates" } }, async (request): Promise<Vocabulary> => {
        actorOf(request);
        return db.vocabulary.toJSON();
      });
      api.post<{ Body: ParsedBody<'artifact'> }>(
        '/artifacts',
        { schema: { body: bodies.artifact, description: 'Creates a document, spreadsheet or map from a template or a copy' } },
        async (request, reply) => {
          reply.status(201);
          return announce(request, await artifacts.createArtifact(db, actorOf(request), live, request.body));
        },
      );
      api.get<{ Params: ParsedParams<'id'>; Querystring: ParsedQuery<'export'> }>(
        '/artifacts/:id/export',
        { schema: { params: params.id, querystring: queries.export } },
        async (request, reply) => {
          const file = await exportArtifact(db, actorOf(request), live, request.params.id, request.query.format);
          return reply
            .type(file.mediaType)
            .header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`)
            .header('cache-control', 'no-store')
            .send(file.data);
        },
      );
      api.get<{ Params: ParsedParams<'id'> }>('/artifacts/:id/versions', { schema: { params: params.id } }, (request) =>
        artifacts.listVersions(db, actorOf(request), request.params.id),
      );
      api.post<{ Params: ParsedParams<'id'>; Body: ParsedBody<'version'> }>(
        '/artifacts/:id/versions',
        { schema: { params: params.id, body: bodies.version } },
        async (request, reply) => {
          const actor = actorOf(request);
          const artifact = await artifacts.getArtifact(db, actor, request.params.id);
          await requireRole(db, actor, artifact.workspaceId, 'editor');
          await live.saveVersion(actor, artifact.id, artifact.type, request.body.note);
          reply.status(201);
          return { ok: true } satisfies Ok;
        },
      );
      api.get<{ Params: ParsedParams<'version'> }>(
        '/artifacts/:id/versions/:version',
        { schema: { params: params.version, description: 'The plain text of a version' } },
        (request) => artifacts.versionText(db, actorOf(request), request.params.id, request.params.version),
      );
      api.post<{ Params: ParsedParams<'version'> }>(
        '/artifacts/:id/versions/:version/restore',
        { schema: { params: params.version } },
        async (request) => {
          await artifacts.restoreVersion(db, actorOf(request), live, request.params.id, request.params.version);
          live.changed([request.params.id], actorOf(request).id);
          return { ok: true } satisfies Ok;
        },
      );

      api.get<{ Params: ParsedParams<'id'> }>('/objects/:id/comments', { schema: { params: params.id } }, (request) =>
        comments.listComments(db, actorOf(request), request.params.id),
      );
      api.post<{ Params: ParsedParams<'id'>; Body: ParsedBody<'comment'> }>(
        '/objects/:id/comments',
        { schema: { params: params.id, body: bodies.comment } },
        async (request, reply) => {
          const { id: commentId, notified } = await comments.addComment(db, actorOf(request), request.params.id, request.body);
          live.changed([request.params.id], actorOf(request).id);
          live.notify(notified, request.params.id);
          reply.status(201);
          return { id: commentId };
        },
      );
      api.put<{ Params: ParsedParams<'id'>; Body: ParsedBody<'resolved'> }>(
        '/comments/:id/resolved',
        { schema: { params: params.id, body: bodies.resolved } },
        async (request) => {
          live.changed([await comments.setResolved(db, actorOf(request), request.params.id, request.body.resolved)], actorOf(request).id);
          return { ok: true } satisfies Ok;
        },
      );
      api.get('/inbox', (request) => comments.listInbox(db, actorOf(request)));
      api.get<{ Params: ParsedParams<'id'> }>(
        '/reviews/:id/changes',
        { schema: { params: params.id, description: 'What changed since the item was submitted: its fields and content, what it depends on, and for the plan, its baseline' } },
        (request) => reviews.reviewChanges(db, actorOf(request), live, request.params.id),
      );
      api.get('/reviews/waiting', { schema: { description: 'Reviews in progress that need you, as approver or as a reviewer who has not given an opinion' } }, (request) =>
        reviews.waiting(db, actorOf(request)),
      );
      api.post<{ Body: ParsedBody<'read'> }>('/inbox/read', { schema: { body: bodies.read } }, async (request) => {
        await comments.markRead(db, actorOf(request), request.body.ids);
        return { ok: true } satisfies Ok;
      });
    },
    { prefix: API_PREFIX },
  );
};
