import type { FastifyError, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import type { createParticipationProtection } from '../participation/protection.ts';

type VoteOptions = {
  pool: Pool;
  publicOrigin: string;
  protection: ReturnType<typeof createParticipationProtection>;
};

type VoteInput = { value: 'up' | 'down' };
type VoteIdentity = { browserToken: string; ipAddress: string };
type VoteReservation = Extract<ReturnType<VoteOptions['protection']['reserveVoteChange']>, { status: 'reserved' }>;

const requestSchema = {
  params: {
    type: 'object',
    additionalProperties: false,
    required: ['id'],
    properties: { id: { type: 'string', format: 'uuid' } },
  },
  body: {
    type: 'object',
    additionalProperties: false,
    required: ['value'],
    properties: { value: { type: 'string', enum: ['up', 'down'] } },
  },
  response: {
    200: {
      type: 'object',
      additionalProperties: false,
      required: ['value', 'summary'],
      properties: {
        value: { type: 'string', enum: ['up', 'down'] },
        summary: {
          type: 'object',
          additionalProperties: false,
          required: ['up', 'down'],
          properties: {
            up: { type: 'integer', minimum: 0 },
            down: { type: 'integer', minimum: 0 },
          },
        },
      },
    },
  },
} as const;

function sendError(reply: FastifyReply, statusCode: number, code: string) {
  const messages: Record<string, string> = {
    INVALID_ORIGIN: 'Request origin is not allowed.',
    INVALID_JSON: 'The request body is not valid JSON.',
    VALIDATION_ERROR: 'The request is invalid.',
    UNSUPPORTED_MEDIA_TYPE: 'Use an uncompressed UTF-8 JSON request.',
    EVENT_NOT_VISIBLE: 'This event is not available for voting.',
    RATE_LIMITED: 'Too many requests. Try again later.',
    TEMPORARILY_UNAVAILABLE: 'Voting is temporarily unavailable. Try again later.',
  };
  return reply.code(statusCode).send({ error: { code, message: messages[code] ?? 'The request could not be completed.' } });
}

function setRetryAfter(reply: FastifyReply, seconds: number) {
  return reply.header('retry-after', String(Math.max(1, Math.ceil(seconds))));
}

function sendRateLimit(reply: FastifyReply, retryAfter: number) {
  return sendError(setRetryAfter(reply, retryAfter), 429, 'RATE_LIMITED');
}

async function readSummary(client: PoolClient, eventId: string) {
  const result = await client.query<{ up: string; down: string }>(`
    SELECT
      count(*) FILTER (WHERE value = 'up') AS up,
      count(*) FILTER (WHERE value = 'down') AS down
    FROM event_votes
    WHERE event_id = $1
  `, [eventId]);
  const up = Number(result.rows[0]?.up);
  const down = Number(result.rows[0]?.down);
  if (!Number.isSafeInteger(up) || !Number.isSafeInteger(down)) throw new Error('Vote count is outside the supported range');
  return { up, down };
}

export const voteRoutes: FastifyPluginAsync<VoteOptions> = async (server, options) => {
  const contexts = new WeakMap<FastifyRequest, VoteIdentity>();

  server.setErrorHandler((error: FastifyError, _request, reply) => {
    reply.header('cache-control', 'no-store');
    if (error.code === 'FST_ERR_CTP_INVALID_JSON_BODY') return sendError(reply, 400, 'INVALID_JSON');
    if (error.statusCode === 413) return sendError(reply, 413, 'VALIDATION_ERROR');
    if (error.statusCode === 415) return sendError(reply, 415, 'UNSUPPORTED_MEDIA_TYPE');
    if (error.validation) return sendError(reply, 400, 'VALIDATION_ERROR');
    return sendError(reply, 503, 'TEMPORARILY_UNAVAILABLE');
  });

  server.put<{ Params: { id: string }; Body: VoteInput }>('/api/v1/events/:id/vote', {
    bodyLimit: 128,
    schema: requestSchema,
    onRequest: async (request, reply) => {
      reply.header('cache-control', 'no-store');
      if (request.headers.origin !== options.publicOrigin) return sendError(reply, 403, 'INVALID_ORIGIN');

      const ipAddress = request.ip;
      if (!ipAddress) return sendError(reply, 503, 'TEMPORARILY_UNAVAILABLE');

      let browserToken = request.cookies[options.protection.cookieName];
      if (!options.protection.isBrowserToken(browserToken)) {
        browserToken = options.protection.createBrowserToken();
        reply.setCookie(options.protection.cookieName, browserToken, {
          path: '/api/v1',
          httpOnly: true,
          secure: options.protection.secureCookies,
          sameSite: 'lax',
          maxAge: 14 * 24 * 60 * 60,
        });
      }

      const identity = { browserToken, ipAddress };
      const attempt = options.protection.recordHttpAttempt(identity);
      if (attempt.status === 'unavailable') {
        server.operationalMetrics.rateLimitCapacityRejected();
        return sendError(reply, 503, 'TEMPORARILY_UNAVAILABLE');
      }
      if (attempt.status === 'limited') return sendRateLimit(reply, attempt.retryAfter);
      contexts.set(request, identity);

      const contentType = request.headers['content-type'];
      if (!contentType || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(contentType.trim())
        || (request.headers['content-encoding'] && request.headers['content-encoding'] !== 'identity')) {
        return sendError(reply, 415, 'UNSUPPORTED_MEDIA_TYPE');
      }
    },
  }, async (request, reply) => {
    const identity = contexts.get(request);
    if (!identity) return sendError(reply, 503, 'TEMPORARILY_UNAVAILABLE');

    let client: PoolClient;
    try {
      client = await options.pool.connect();
    } catch (error) {
      server.operationalMetrics.databaseFailure();
      server.log.error({ errorType: error instanceof Error ? error.name : typeof error }, 'Vote database connection failed');
      return sendError(setRetryAfter(reply, 30), 503, 'TEMPORARILY_UNAVAILABLE');
    }
    let transactionOpen = false;
    let reservation: VoteReservation | undefined;

    try {
      await client.query('BEGIN');
      transactionOpen = true;
      const visible = await client.query(`
        SELECT id FROM events
        WHERE id = $1
          AND is_hidden = false
          AND created_at <= now()
          AND created_at >= now() - interval '144 hours'
        FOR UPDATE
      `, [request.params.id]);
      if (!visible.rowCount) {
        await client.query('ROLLBACK');
        transactionOpen = false;
        return sendError(reply, 404, 'EVENT_NOT_VISIBLE');
      }

      const browserHash = options.protection.hashBrowserToken(identity.browserToken);
      const current = await client.query<{ value: 'up' | 'down' }>(
        'SELECT value FROM event_votes WHERE event_id = $1 AND browser_hash = $2',
        [request.params.id, browserHash],
      );
      if (current.rows[0]?.value === request.body.value) {
        const summary = await readSummary(client, request.params.id);
        await client.query('COMMIT');
        transactionOpen = false;
        return reply.code(200).send({ value: request.body.value, summary });
      }

      const reserved = options.protection.reserveVoteChange(identity);
      if (reserved.status === 'unavailable') {
        server.operationalMetrics.rateLimitCapacityRejected();
        await client.query('ROLLBACK');
        transactionOpen = false;
        return sendError(reply, 503, 'TEMPORARILY_UNAVAILABLE');
      }
      if (reserved.status === 'limited') {
        await client.query('ROLLBACK');
        transactionOpen = false;
        return sendRateLimit(reply, reserved.retryAfter);
      }
      reservation = reserved;

      await client.query(`
        INSERT INTO event_votes (event_id, browser_hash, value)
        VALUES ($1, $2, $3)
        ON CONFLICT (event_id, browser_hash)
        DO UPDATE SET value = EXCLUDED.value, updated_at = statement_timestamp()
      `, [request.params.id, browserHash, request.body.value]);
      const summary = await readSummary(client, request.params.id);
      await client.query('COMMIT');
      transactionOpen = false;
      reservation.commit();

      try {
        server.eventBus.emit('event.vote_summary_changed', request.params.id);
      } catch {
        server.log.error('Vote summary notification failed');
      }

      return reply.code(200).send({ value: request.body.value, summary });
    } catch (error) {
      server.operationalMetrics.databaseFailure();
      if (transactionOpen) {
        try {
          await client.query('ROLLBACK');
        } catch {
          server.log.error('Vote transaction rollback failed');
        }
      }
      reservation?.release();
      server.log.error({ errorType: error instanceof Error ? error.name : typeof error }, 'Vote update failed');
      return sendError(setRetryAfter(reply, 30), 503, 'TEMPORARILY_UNAVAILABLE');
    } finally {
      client.release();
    }
  });
};
