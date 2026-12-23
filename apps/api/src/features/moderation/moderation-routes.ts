import { severitySchema, severitySourceSchema, severityReasonCodes, type Severity, type SeverityReasonCode } from '../events/severity.ts';
import type { FastifyError, FastifyPluginAsync, FastifyReply } from 'fastify';
import type { Pool } from 'pg';
import { eventCategories } from '../events/publish.ts';
import { geminiModerationSignals, localModerationSignals, moderationPriorities } from './triage.ts';
import type { ModeratorAuthConfig } from './auth-config.ts';
import { readAccessToken } from './access-token.ts';
import { ModerationRepository, type ModerationAction, type ModerationCursor, type ModerationReasonCode } from './moderation-repository.ts';

type ModerationOptions = {
  config: ModeratorAuthConfig;
  pool: Pool;
};

type ModerationParams = { id: string };
type ModerationBody = { action: ModerationAction; reasonCode: ModerationReasonCode };
type ModerationQueueQuery = { limit?: string; cursor?: string };

const uuidPattern = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

const errorSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['error'],
  properties: {
    error: {
      type: 'object',
      additionalProperties: false,
      required: ['code'],
      properties: { code: { type: 'string' } },
    },
  },
} as const;

function sendError(reply: FastifyReply, statusCode: number, code: string) {
  return reply.code(statusCode).send({ error: { code } });
}

function parseQueueCursor(value: string | undefined): ModerationCursor | null | false {
  if (value === undefined) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return false;

  try {
    const decoded = Buffer.from(value, 'base64url');
    if (decoded.toString('base64url') !== value) return false;
    const parsed: unknown = JSON.parse(decoded.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const cursor = parsed as Record<string, unknown>;
    if (Object.keys(cursor).sort().join(',') !== 'createdAt,id,priority'
      || typeof cursor.createdAt !== 'string' || typeof cursor.id !== 'string'
      || typeof cursor.priority !== 'string' || !moderationPriorities.includes(cursor.priority as typeof moderationPriorities[number])
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(cursor.createdAt)
      || !new RegExp(uuidPattern, 'i').test(cursor.id)
      || cursor.id !== cursor.id.toLowerCase()) return false;
    const timestamp = cursor.createdAt.slice(0, 19);
    if (new Date(`${timestamp}.000Z`).toISOString().slice(0, 19) !== timestamp) return false;
    return { createdAt: cursor.createdAt, id: cursor.id, priority: cursor.priority as ModerationCursor['priority'] };
  } catch {
    return false;
  }
}

function encodeQueueCursor(cursor: ModerationCursor) {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

export const moderationRoutes: FastifyPluginAsync<ModerationOptions> = async (server, { config, pool }) => {
  const repository = new ModerationRepository(pool);

  server.setErrorHandler((error: FastifyError, _request, reply) => {
    reply.header('cache-control', 'no-store');
    if (error.code === 'FST_ERR_CTP_INVALID_JSON_BODY') return sendError(reply, 400, 'INVALID_JSON');
    if (error.statusCode === 413) return sendError(reply, 413, 'VALIDATION_ERROR');
    if (error.statusCode === 415) return sendError(reply, 415, 'UNSUPPORTED_MEDIA_TYPE');
    if (error.validation) return sendError(reply, 400, 'VALIDATION_ERROR');
    return sendError(reply, 503, 'TEMPORARILY_UNAVAILABLE');
  });

  server.get<{ Querystring: ModerationQueueQuery }>('/api/v1/admin/queue', {
    schema: {
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: {
          limit: { type: 'string', pattern: '^[0-9]{1,3}$' },
          cursor: { type: 'string', minLength: 1, maxLength: 256 },
        },
      },
      response: {
        200: {
          type: 'object',
          additionalProperties: false,
          required: ['items', 'nextCursor'],
          properties: {
            items: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                  required: ['eventId', 'title', 'description', 'category', 'severity', 'severitySource', 'locality', 'createdAt', 'publicExpiresAt', 'hidden', 'publicExpired', 'priority', 'localSignals', 'geminiSignals', 'reports'],
                properties: {
                  eventId: { type: 'string', format: 'uuid' },
                  title: { type: 'string' },
                  description: { type: 'string' },
                  category: { type: 'string', enum: eventCategories },
                  severity: severitySchema,
                  severitySource: severitySourceSchema,
                  locality: { type: 'string' },
                  createdAt: { type: 'string', format: 'date-time' },
                  publicExpiresAt: { type: 'string', format: 'date-time' },
                  hidden: { type: 'boolean' },
                  publicExpired: { type: 'boolean' },
                  priority: { type: 'string', enum: moderationPriorities },
                  localSignals: { type: 'array', uniqueItems: true, items: { type: 'string', enum: localModerationSignals } },
                  geminiSignals: { type: 'array', uniqueItems: true, items: { type: 'string', enum: geminiModerationSignals } },
                  reports: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['total', 'reasons'],
                    properties: {
                      total: { type: 'integer', minimum: 0 },
                      reasons: {
                        type: 'object',
                        additionalProperties: false,
                        required: ['duplicate', 'misleading', 'inappropriate', 'personal_data'],
                        properties: {
                          duplicate: { type: 'integer', minimum: 0 },
                          misleading: { type: 'integer', minimum: 0 },
                          inappropriate: { type: 'integer', minimum: 0 },
                          personal_data: { type: 'integer', minimum: 0 },
                        },
                      },
                    },
                  },
                },
              },
            },
            nextCursor: { anyOf: [{ type: 'string' }, { type: 'null' }] },
          },
        },
        400: errorSchema,
        401: errorSchema,
        503: errorSchema,
      },
    },
  }, async (request, reply) => {
    reply.header('cache-control', 'no-store').header('pragma', 'no-cache').header('referrer-policy', 'no-referrer');
    const sessionToken = await readAccessToken(request.cookies[config.sessionCookieName], config.signingKey, config.moderationOrigin);
    if (!sessionToken) {
      reply.clearCookie(config.sessionCookieName, {
        httpOnly: true,
        secure: config.secureCookies,
        sameSite: 'lax',
        path: '/',
      });
      return sendError(reply, 401, 'AUTHENTICATION_REQUIRED');
    }

    const limit = request.query.limit === undefined ? 20 : Number(request.query.limit);
    const cursor = parseQueueCursor(request.query.cursor);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50 || cursor === false) {
      return sendError(reply, 400, 'VALIDATION_ERROR');
    }

    try {
      const result = await repository.listQueue(sessionToken, limit, cursor);
      if (result.status === 'unauthorized') {
        reply.clearCookie(config.sessionCookieName, {
          httpOnly: true,
          secure: config.secureCookies,
          sameSite: 'lax',
          path: '/',
        });
        return sendError(reply, 401, 'AUTHENTICATION_REQUIRED');
      }
      return reply.send({
        items: result.items,
        nextCursor: result.nextCursor ? encodeQueueCursor(result.nextCursor) : null,
      });
    } catch (error) {
      server.operationalMetrics.databaseFailure();
      server.log.error({ errorType: error instanceof Error ? error.name : typeof error }, 'Moderation queue failed');
      return sendError(reply, 503, 'TEMPORARILY_UNAVAILABLE');
    }
  });

  server.post<{ Params: ModerationParams; Body: ModerationBody }>('/api/v1/admin/events/:id/moderation', {
    bodyLimit: 256,
    schema: {
      params: {
        type: 'object',
        additionalProperties: false,
        required: ['id'],
        properties: { id: { type: 'string', format: 'uuid' } },
      },
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['action', 'reasonCode'],
        properties: {
          action: { type: 'string', enum: ['hide', 'restore'] },
          reasonCode: {
            type: 'string',
            enum: ['duplicate', 'misleading', 'inappropriate', 'personal_data', 'mistaken_hide', 'new_evidence'],
          },
        },
        oneOf: [
          {
            properties: {
              action: { const: 'hide' },
              reasonCode: { enum: ['duplicate', 'misleading', 'inappropriate', 'personal_data'] },
            },
          },
          {
            properties: {
              action: { const: 'restore' },
              reasonCode: { enum: ['mistaken_hide', 'new_evidence'] },
            },
          },
        ],
      },
      response: {
        200: {
          type: 'object',
          additionalProperties: false,
          required: ['eventId', 'action', 'hidden', 'changed'],
          properties: {
            eventId: { type: 'string', format: 'uuid' },
            action: { type: 'string', enum: ['hide', 'restore'] },
            hidden: { type: 'boolean' },
            changed: { type: 'boolean' },
          },
        },
        400: errorSchema,
        401: errorSchema,
        403: errorSchema,
        404: errorSchema,
        413: errorSchema,
        415: errorSchema,
        503: errorSchema,
      },
    },
  }, async (request, reply) => {
    reply.header('cache-control', 'no-store').header('pragma', 'no-cache').header('referrer-policy', 'no-referrer');
    if (request.headers.origin !== config.moderationOrigin) return sendError(reply, 403, 'FORBIDDEN');

    const sessionToken = await readAccessToken(request.cookies[config.sessionCookieName], config.signingKey, config.moderationOrigin);
    if (!sessionToken) {
      reply.clearCookie(config.sessionCookieName, {
        httpOnly: true,
        secure: config.secureCookies,
        sameSite: 'lax',
        path: '/',
      });
      return sendError(reply, 401, 'AUTHENTICATION_REQUIRED');
    }

    try {
      const result = await repository.changeVisibility(
        sessionToken,
        request.params.id,
        request.body.action,
        request.body.reasonCode,
      );
      if (result.status === 'unauthorized') {
        reply.clearCookie(config.sessionCookieName, {
          httpOnly: true,
          secure: config.secureCookies,
          sameSite: 'lax',
          path: '/',
        });
        return sendError(reply, 401, 'AUTHENTICATION_REQUIRED');
      }
      if (result.status === 'not_found') return sendError(reply, 404, 'EVENT_NOT_FOUND');
      if (result.status === 'updated') {
        try {
          server.eventBus.emit('event.moderation_changed', request.params.id);
        } catch {
          server.log.error('Moderation notification failed');
        }
      }
      return reply.code(200).send({
        eventId: request.params.id,
        action: request.body.action,
        hidden: result.hidden,
        changed: result.status === 'updated',
      });
    } catch (error) {
      server.operationalMetrics.databaseFailure();
      server.log.error({ errorType: error instanceof Error ? error.name : typeof error }, 'Moderation action failed');
      return sendError(reply, 503, 'TEMPORARILY_UNAVAILABLE');
    }
  });
  server.post<{ Params: ModerationParams; Body: { severity: Severity; reasonCode: SeverityReasonCode } }>('/api/v1/admin/events/:id/severity', {
    bodyLimit: 256,
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } },
      body: { type: 'object', additionalProperties: false, required: ['severity','reasonCode'], properties: { severity: severitySchema, reasonCode: { type: 'string', enum: severityReasonCodes } } },
      response: {
        200: { type: 'object', additionalProperties: false, required: ['eventId','severity','severitySource','changed'], properties: {
          eventId: { type: 'string', format: 'uuid' }, severity: severitySchema, severitySource: severitySourceSchema, changed: { type: 'boolean' },
        } },
        400: errorSchema, 401: errorSchema, 403: errorSchema, 404: errorSchema, 413: errorSchema, 415: errorSchema, 503: errorSchema,
      },
    },
  }, async (request, reply) => {
    reply.header('cache-control','no-store').header('pragma','no-cache').header('referrer-policy','no-referrer');
    if (request.headers.origin !== config.moderationOrigin) return sendError(reply,403,'FORBIDDEN');
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers['content-type'] ?? '') || (request.headers['content-encoding'] && request.headers['content-encoding'] !== 'identity')) return sendError(reply,415,'UNSUPPORTED_MEDIA_TYPE');
    const token = await readAccessToken(request.cookies[config.sessionCookieName], config.signingKey, config.moderationOrigin);
    if (!token) return sendError(reply,401,'AUTHENTICATION_REQUIRED');
    try {
      const result = await repository.changeSeverity(token,request.params.id,request.body.severity,request.body.reasonCode);
      if (result.status === 'unauthorized') return sendError(reply,401,'AUTHENTICATION_REQUIRED');
      if (result.status === 'not_found') return sendError(reply,404,'EVENT_NOT_FOUND');
      if (result.status === 'updated') {
        try { server.eventBus.emit('event.moderation_changed',request.params.id); }
        catch { server.log.error('Severity notification failed'); }
      }
      return reply.send({ eventId: request.params.id, severity: result.severity, severitySource: result.severitySource, changed: result.status === 'updated' });
    } catch (error) {
      server.operationalMetrics.databaseFailure();
      server.log.error({ errorType: error instanceof Error ? error.name : typeof error },'Severity correction failed');
      return sendError(reply,503,'TEMPORARILY_UNAVAILABLE');
    }
  });

};
