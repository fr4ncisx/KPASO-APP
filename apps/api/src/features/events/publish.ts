import { createHash, randomUUID } from 'node:crypto';
import { severitySchema, severitySourceSchema } from './severity.ts';
import { severityModel, severityPolicyVersion } from '../moderation/gemini.ts';
import type { FastifyError, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { createCoverageResolver } from '../coverage/resolve.ts';
import type { PublicationReviewer } from '../moderation/analysis-service.ts';
import { createPublicationProtection, verifyTurnstile } from './protection.ts';

export type PublicationOptions = {
  pool: Pool;
  publicOrigin: string;
  turnstileSecret?: string;
  reviewPublication?: PublicationReviewer;
};

type Submission = {
  title: string;
  description?: string;
  category: string;
  location: { longitude: number; latitude: number };
  challengeToken?: string;
  impactScope?: typeof impactScopes[number];
};

type PublishContext = { browserToken: string; ipAddress: string };

export const impactScopes = ['point', 'block', 'blocks', 'neighborhood', 'locality', 'unspecified'] as const;
export const eventCategories = ['public_services', 'traffic', 'security', 'weather', 'infrastructure', 'health', 'other', 'flooding'] as const;
const controlCharacter = /\p{Cc}/u;
const requestSchema = {
  body: {
    type: 'object',
    additionalProperties: false,
    required: ['title', 'category', 'location'],
    properties: {
      title: { type: 'string' },
      description: { type: 'string' },
      category: { type: 'string', enum: eventCategories },
            impactScope: { type: 'string', enum: impactScopes },
      location: {
        type: 'object',
        additionalProperties: false,
        required: ['longitude', 'latitude'],
        properties: {
          longitude: { type: 'number', minimum: -180, maximum: 180 },
          latitude: { type: 'number', minimum: -90, maximum: 90 },
        },
      },
      challengeToken: { type: 'string', minLength: 1, maxLength: 2048 },
    },
  },
  response: {
    201: {
      type: 'object',
      additionalProperties: false,
      required: ['event'],
      properties: {
        event: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'createdAt', 'category', 'impactScope', 'severity', 'severitySource', 'locality', 'neighborhood'],
          properties: {
            id: { type: 'string', format: 'uuid' },
            createdAt: { type: 'string', format: 'date-time' },
            category: { type: 'string', enum: eventCategories },
            impactScope: { type: 'string', enum: impactScopes },
            severity: severitySchema,
            severitySource: severitySourceSchema,
            locality: {
              type: 'object',
              additionalProperties: false,
              required: ['name', 'accuracy'],
              properties: { name: { type: 'string' }, accuracy: { type: 'string', const: 'approximate' } },
            },
            neighborhood: {
              anyOf: [
                { type: 'object', additionalProperties: false, required: ['name'], properties: { name: { type: 'string' } } },
                { type: 'null' },
              ],
            },
          },
        },
      },
    },
  },
} as const;

function sendError(reply: FastifyReply, statusCode: number, code: string, fields?: Array<{ field: string; code: string }>) {
  const messages: Record<string, string> = {
    INVALID_ORIGIN: 'Request origin is not allowed.',
    INVALID_JSON: 'The request body is not valid JSON.',
    VALIDATION_ERROR: 'The request is invalid.',
    UNSUPPORTED_MEDIA_TYPE: 'Use an uncompressed UTF-8 JSON request.',
    OUTSIDE_COVERAGE: 'The location is outside the supported area.',
    AMBIGUOUS_COVERAGE: 'The location matches more than one area.',
    CHALLENGE_REQUIRED: 'Complete the security check and try again.',
    CHALLENGE_INVALID: 'The security check expired or is invalid.',
    RATE_LIMITED: 'Too many requests. Try again later.',
    TEMPORARILY_UNAVAILABLE: 'Publication is temporarily unavailable. Try again later.',
    MODERATION_REJECTED: 'The notice did not pass the pre-publication review.',
    MODERATION_UNAVAILABLE: 'The notice could not be reviewed and was not published.',
  };
  const error = { code, message: messages[code] ?? 'The request could not be completed.' };
  return reply.code(statusCode).send({ error: fields?.length ? { ...error, fields } : error });
}

function setRetryAfter(reply: FastifyReply, seconds: number) {
  return reply.header('retry-after', String(Math.max(1, Math.ceil(seconds))));
}

function hasForbiddenControl(value: string, allowTabAndLineBreaks = false) {
  return Array.from(value).some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return controlCharacter.test(character)
      && (!allowTabAndLineBreaks || (codePoint !== 9 && codePoint !== 10));
  });
}

function normalizeSubmission(submission: Submission) {
  const fieldErrors: Array<{ field: string; code: string }> = [];
  if (!submission.title.isWellFormed()) fieldErrors.push({ field: 'title', code: 'INVALID_UNICODE' });
  if (submission.description !== undefined && !submission.description.isWellFormed()) {
    fieldErrors.push({ field: 'description', code: 'INVALID_UNICODE' });
  }
  if (fieldErrors.length) return { error: fieldErrors };

  const title = submission.title.normalize('NFC').trim();
  const description = submission.description?.normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u2028\u2029]/g, '\n')
    .trim();

  if (hasForbiddenControl(title)) fieldErrors.push({ field: 'title', code: 'INVALID_CHARACTER' });
  if (description !== undefined && hasForbiddenControl(description, true)) {
    fieldErrors.push({ field: 'description', code: 'INVALID_CHARACTER' });
  }

  const titleLength = Array.from(title).length;
  if (titleLength < 5) fieldErrors.push({ field: 'title', code: 'TOO_SHORT' });
  if (titleLength > 120) fieldErrors.push({ field: 'title', code: 'TOO_LONG' });
  if (description !== undefined) {
    const descriptionLength = Array.from(description).length;
    if (descriptionLength < 10) fieldErrors.push({ field: 'description', code: 'TOO_SHORT' });
    if (descriptionLength > 1500) fieldErrors.push({ field: 'description', code: 'TOO_LONG' });
  }
  if (fieldErrors.length) return { error: fieldErrors.slice(0, 10) };

  return {
    value: {
      title,
      description: description ?? null,
      category: submission.category,
      impactScope: submission.impactScope ?? 'unspecified',
      location: submission.location,
      challengeToken: submission.challengeToken,
    },
  };
}

function publicOrigin(value: string) {
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.origin !== value || (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))) {
    throw new Error('PUBLIC_ORIGIN must be an HTTPS origin or a loopback HTTP origin');
  }
  return url;
}

function sendRateLimit(reply: FastifyReply, retryAfter: number) {
  return sendError(setRetryAfter(reply, retryAfter), 429, 'RATE_LIMITED');
}

export const publicationRoutes: FastifyPluginAsync<PublicationOptions> = async (server, options) => {
  const origin = publicOrigin(options.publicOrigin);
  const secureCookies = origin.protocol === 'https:';
  const protection = createPublicationProtection(secureCookies);
  const resolveCoverage = createCoverageResolver(options.pool);
  const contexts = new WeakMap<FastifyRequest, PublishContext>();

  server.addHook('onClose', async () => protection.close());
  server.setErrorHandler((error: FastifyError, _request, reply) => {
    reply.header('cache-control', 'no-store');
    if (error.code === 'FST_ERR_CTP_INVALID_JSON_BODY') return sendError(reply, 400, 'INVALID_JSON');
    if (error.statusCode === 413) return sendError(reply, 413, 'VALIDATION_ERROR');
    if (error.statusCode === 415) return sendError(reply, 415, 'UNSUPPORTED_MEDIA_TYPE');
    if (error.validation) return sendError(reply, 400, 'VALIDATION_ERROR');
    return sendError(reply, 503, 'TEMPORARILY_UNAVAILABLE');
  });

  server.post('/api/v1/events', {
    schema: requestSchema,
    onRequest: async (request, reply) => {
      reply.header('cache-control', 'no-store');
      if (request.headers.origin !== options.publicOrigin) return sendError(reply, 403, 'INVALID_ORIGIN');

      const ipAddress = request.ip;
      if (!ipAddress) return sendError(reply, 503, 'TEMPORARILY_UNAVAILABLE');

      let token = request.cookies[protection.cookieName];
      if (!protection.isBrowserToken(token)) {
        token = protection.createBrowserToken();
      }
      reply.setCookie(protection.cookieName, token, {
        path: '/',
        httpOnly: true,
        secure: secureCookies,
        sameSite: 'strict',
        maxAge: 600,
      });

      const identity = { browserToken: token, ipAddress };
      const attempt = protection.recordAttempt(identity);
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
    const context = contexts.get(request);
    const normalized = normalizeSubmission(request.body as Submission);
    if ('error' in normalized) return sendError(reply, 400, 'VALIDATION_ERROR', normalized.error);
    if (!context) return sendError(reply, 503, 'TEMPORARILY_UNAVAILABLE');

    const key = request.headers['idempotency-key'];
    if (key !== undefined && (typeof key !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key))) {
      return sendError(reply, 400, 'VALIDATION_ERROR');
    }
    const { title, description, category, impactScope, location } = normalized.value;
    const hash = createHash('sha256').update(JSON.stringify({ title, description, category, impactScope, longitude: location.longitude, latitude: location.latitude })).digest('hex');
    if (key) {
      const previous = await options.pool.query<{ request_hash: string; response: unknown }>(
        'SELECT request_hash,response FROM publication_requests WHERE key=$1', [key]);
      const stored = previous.rows[0];
      if (stored) return stored.request_hash === hash ? reply.code(201).send(stored.response) : sendError(reply, 409, 'IDEMPOTENCY_CONFLICT');
    }

    const reservation = protection.reserve(context);
    if (reservation.status === 'unavailable') {
      server.operationalMetrics.rateLimitCapacityRejected();
      return sendError(reply, 503, 'TEMPORARILY_UNAVAILABLE');
    }
    if (reservation.status === 'limited') return sendRateLimit(reply, reservation.retryAfter);

    try {
      if (reservation.challengeRequired) {
        if (!normalized.value.challengeToken) {
          reservation.release();
          return sendError(reply, 403, 'CHALLENGE_REQUIRED');
        }
        const validation = await verifyTurnstile(normalized.value.challengeToken, options.turnstileSecret, origin.hostname);
        server.operationalMetrics.turnstileResult(validation === 'valid' ? 'success' : validation);
        if (validation === 'invalid') {
          reservation.release();
          return sendError(reply, 403, 'CHALLENGE_INVALID');
        }
        if (validation === 'unavailable') {
          reservation.release();
          return sendError(setRetryAfter(reply, 30), 503, 'TEMPORARILY_UNAVAILABLE');
        }
      }

      const coverage = await resolveCoverage(normalized.value.location);
      if (coverage.status === 'outside_coverage') {
        reservation.release();
        return sendError(reply, 422, 'OUTSIDE_COVERAGE');
      }
      if (coverage.status === 'ambiguous_coverage') {
        reservation.release();
        return sendError(reply, 422, 'AMBIGUOUS_COVERAGE');
      }
      if (coverage.status === 'unavailable') {
        server.operationalMetrics.databaseFailure();
        reservation.release();
        return sendError(setRetryAfter(reply, 30), 503, 'TEMPORARILY_UNAVAILABLE');
      }

      const id = randomUUID();
      const review = await options.reviewPublication?.({
        eventId: id,
        title: normalized.value.title,
        description: normalized.value.description ?? null,
        category: normalized.value.category,
        localitySourceCode: coverage.locality.sourceCode,
      }) ?? { kind: 'unavailable' as const, retryAfterSeconds: 30 };
      if (review.kind === 'rejected') {
        reservation.release();
        return sendError(reply, 422, 'MODERATION_REJECTED');
      }
      if (review.kind === 'unavailable') {
        reservation.release();
        return sendError(setRetryAfter(reply, review.retryAfterSeconds), 503, 'MODERATION_UNAVAILABLE');
      }

      const client = await options.pool.connect();
      let transactionOpen = false;
      let stored: { rows: Array<{ created_at: Date }> };
      let responseBody: unknown;
      try {
        await client.query('BEGIN');
        transactionOpen = true;
        if (key) {
          const claim = await client.query('INSERT INTO publication_requests(key,request_hash,response) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING key', [key, hash, '{}']);
          if (!claim.rowCount) {
            const previous = await client.query<{ request_hash: string; response: unknown }>('SELECT request_hash,response FROM publication_requests WHERE key=$1', [key]);
            await client.query('ROLLBACK');
            transactionOpen = false;
            reservation.release();
            const replay = previous.rows[0];
            return replay?.request_hash === hash ? reply.code(201).send(replay.response) : sendError(reply, 409, 'IDEMPOTENCY_CONFLICT');
          }
        }
        stored = await client.query<{ created_at: Date }>(`
        INSERT INTO events (
          id, title, description, category, location, locality_source_code, locality_name, neighborhood_id, impact_scope, severity, severity_source
        ) VALUES (
          $1, $2, $3, $4, ST_SetSRID(ST_MakePoint($5, $6), 4326), $7, $8, $9, $10, $11, 'ai'
        )
        RETURNING created_at
      `, [
        id,
        normalized.value.title,
        normalized.value.description,
        normalized.value.category,
        normalized.value.location.longitude,
        normalized.value.location.latitude,
        coverage.locality.sourceCode,
        coverage.locality.name,
        coverage.neighborhood?.id ?? null,
        normalized.value.impactScope,
        review.severity,
      ]);
        await client.query(`
          INSERT INTO event_moderation_analysis (event_id, status, local_signals, gemini_signals, analyzed_at, ai_severity, severity_model, severity_policy_version)
          VALUES ($1, 'completed', $2::text[], $3::text[], statement_timestamp(), $4, $5, $6)
        `, [id, review.localSignals, review.geminiSignals, review.severity, severityModel, severityPolicyVersion]);
        const createdAt = stored.rows[0]?.created_at;
        if (!createdAt) throw new Error('Event insert returned no timestamp');
        responseBody = { event: {
          id, createdAt: createdAt.toISOString(), category: normalized.value.category,
          impactScope: normalized.value.impactScope, severity: review.severity, severitySource: 'ai',
          locality: { name: coverage.locality.name, accuracy: coverage.accuracy },
          neighborhood: coverage.neighborhood ? { name: coverage.neighborhood.name } : null,
        } };
        if (key) await client.query('UPDATE publication_requests SET response=$2,event_id=$3 WHERE key=$1', [key, JSON.stringify(responseBody), id]);
        await client.query('COMMIT');
        transactionOpen = false;
      } catch (error) {
        if (transactionOpen) {
          try {
            await client.query('ROLLBACK');
          } catch (rollbackError) {
            throw new AggregateError([error, rollbackError], 'Event and moderation analysis transaction failed', { cause: rollbackError });
          }
        }
        throw error;
      } finally {
        client.release();
      }
      reservation.commit();
      try {
        server.eventBus.emit('event.created', id);
      } catch {
        server.log.error('Event publication notification failed');
      }

      return reply.code(201).send(responseBody);
    } catch (error) {
      reservation.release();
      server.operationalMetrics.databaseFailure();
      server.log.error({ errorType: error instanceof Error ? error.name : typeof error }, 'Event publication failed');
      return sendError(setRetryAfter(reply, 30), 503, 'TEMPORARILY_UNAVAILABLE');
    }
  });
};
