import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import {interpretServerSearch} from './nlu.mjs';

const roomFields = `id, building_id AS "buildingId", number, space_id AS "spaceId",
  purposes, capacity, computer_count AS "computerCount",
  CASE WHEN computer_count IS NOT NULL THEN COALESCE(computer_count_source, 'manual') END AS "computerCountSource"`;
const roomId = {type: 'object', required: ['id'], properties: {id: {type: 'string', format: 'uuid'}}};
const count = {anyOf: [{type: 'integer', minimum: 0, maximum: 1000}, {type: 'null'}]};
const roomCounts = {
  type: 'object',
  additionalProperties: false,
  required: ['capacity', 'computerCount'],
  properties: {capacity: count, computerCount: count},
};

function roomEtag(room) {
  const digest = createHash('sha1')
    .update(JSON.stringify([room.id, room.capacity, room.computerCount, room.computerCountSource, room.purposes]))
    .digest('hex')
    .slice(0, 16);
  return `W/"${digest}"`;
}

export async function createRoomsApp({
  pool,
  publicRoot = fileURLToPath(new URL('../../public/', import.meta.url)),
  editorToken = process.env.ROOMS_EDITOR_TOKEN || '',
} = {}) {
  const app = Fastify({
    ajv: {customOptions: {coerceTypes: false, removeAdditional: false}},
  });

  if (publicRoot) {
    await app.register(fastifyStatic, {
      root: publicRoot,
      index: ['index.html'],
      redirect: false,
      dotfiles: 'deny',
      cacheControl: false,
    });
  }

  async function findRoom(id) {
    const {rows: [room]} = await pool.query(`SELECT ${roomFields} FROM campus.rooms WHERE id = $1`, [id]);
    return room;
  }

  function requireSameOrigin(request, reply, done) {
    if (request.headers.origin !== `http://${request.headers.host}`) {
      reply.code(403).send({error: 'same_origin_required'});
      return;
    }
    done();
  }

  function requireEditorAuth(request, reply, done) {
    if (!editorToken) {
      done();
      return;
    }
    const authHeader = String(request.headers.authorization || '');
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const headerToken = String(request.headers['x-editor-token'] || '').trim();
    if (bearer !== editorToken && headerToken !== editorToken) {
      reply.code(401).send({error: 'editor_auth_required'});
      return;
    }
    done();
  }

  app.addHook('onRequest', async (request, reply) => {
    const port = app.server.address()?.port;
    const host = request.headers.host;
    if (port) {
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
        return reply.code(403).send({error: 'local_access_only'});
      }
    } else if (!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(host || '')) {
      return reply.code(403).send({error: 'local_access_only'});
    }
  });

  await app.register(async (api) => {
    api.addHook('onRequest', async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      reply.header('Cross-Origin-Resource-Policy', 'same-origin');
      if (['cross-site', 'same-site'].includes(request.headers['sec-fetch-site'])) {
        return reply.code(403).send({error: 'same_origin_required'});
      }
    });

    api.setErrorHandler((error, request, reply) => {
      if (error.statusCode >= 400 && error.statusCode < 500) {
        return reply.code(error.statusCode).send({error: 'invalid_request'});
      }
      console.error('Room catalog request failed.');
      return reply.code(503).send({error: 'catalog_unavailable'});
    });

    api.get('/rooms', {
      schema: {querystring: {type: 'object', properties: {buildingId: {type: 'string', maxLength: 64}}}},
    }, async ({query}) => {
      const {rows} = await pool.query(`SELECT ${roomFields} FROM campus.rooms
      WHERE building_id = $1 ORDER BY number`, [query.buildingId ?? 'voznesensky']);
      return {rooms: rows};
    });

    api.get('/rooms/:id', {
      schema: {params: roomId},
    }, async (request, reply) => {
      const room = await findRoom(request.params.id);
      if (!room) return reply.code(404).send({error: 'room_not_found'});
      const etag = roomEtag(room);
      reply.header('ETag', etag);
      if (request.headers['if-none-match'] === etag) {
        return reply.code(304).send();
      }
      return room;
    });

    api.patch('/rooms/:id', {
      bodyLimit: 2048,
      schema: {
        params: roomId,
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['before', 'after'],
          properties: {before: roomCounts, after: roomCounts},
        },
      },
      onRequest: [requireSameOrigin, requireEditorAuth],
    }, async ({params: {id}, body: {before, after}}, reply) => {
      const {rows: [saved]} = await pool.query(`
      UPDATE campus.rooms
      SET capacity = $2, computer_count = $3
      WHERE id = $1
        AND capacity IS NOT DISTINCT FROM $4
        AND computer_count IS NOT DISTINCT FROM $5
      RETURNING ${roomFields}
    `, [id, after.capacity, after.computerCount, before.capacity, before.computerCount]);
      if (saved) return saved;

      const current = await findRoom(id);
      if (!current) return reply.code(404).send({error: 'room_not_found'});
      if (current.capacity === after.capacity && current.computerCount === after.computerCount) return current;
      return reply.code(409).send({error: 'room_changed', room: current});
    });

    api.post('/search/interpret', {
      bodyLimit: 2048,
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['query'],
          properties: {
            query: {type: 'string', maxLength: 300},
            originId: {type: 'string', maxLength: 64},
          },
        },
      },
    }, async ({body}) => {
      let catalogRooms = [];
      if (pool) {
        try {
          const {rows} = await pool.query(`SELECT ${roomFields} FROM campus.rooms WHERE building_id = $1 ORDER BY number`, ['voznesensky']);
          catalogRooms = rows;
        } catch {
          catalogRooms = [];
        }
      }
      return interpretServerSearch(body.query, {catalogRooms});
    });

    api.get('/map-versions', async () => {
      const {rows} = await pool.query(
        'SELECT id, created_at AS "createdAt", created_by AS "createdBy", closures, is_current AS "isCurrent" FROM campus.map_versions ORDER BY created_at DESC LIMIT 30'
      );
      const current = rows.find(row => row.isCurrent) ?? rows[0] ?? null;
      return {
        version: 1,
        currentId: current?.id ?? null,
        snapshots: rows.map(({id, createdAt, createdBy, closures}) => ({id, createdAt, createdBy, closures})),
      };
    });

    api.post('/map-versions', {
      bodyLimit: 32768,
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['closures'],
          properties: {
            closures: {
              type: 'array',
              maxItems: 200,
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['linkId'],
                properties: {
                  linkId: {type: 'string', minLength: 1, maxLength: 120},
                  startsAt: {type: ['string', 'null'], maxLength: 64},
                  endsAt: {type: ['string', 'null'], maxLength: 64},
                  reason: {type: ['string', 'null'], maxLength: 500},
                },
              },
            },
          },
        },
      },
      onRequest: [requireSameOrigin, requireEditorAuth],
    }, async ({body}) => {
      await pool.query('UPDATE campus.map_versions SET is_current = false WHERE is_current = true');
      const {rows: [saved]} = await pool.query(
        `INSERT INTO campus.map_versions (closures, is_current) VALUES ($1::jsonb, true)
         RETURNING id, created_at AS "createdAt", created_by AS "createdBy", closures`,
        [JSON.stringify(body.closures)],
      );
      return saved;
    });

    api.post('/map-versions/:id/restore', {
      schema: {params: roomId},
      onRequest: [requireSameOrigin, requireEditorAuth],
    }, async ({params: {id}}, reply) => {
      const {rows: [target]} = await pool.query('SELECT id, closures FROM campus.map_versions WHERE id = $1', [id]);
      if (!target) return reply.code(404).send({error: 'version_not_found'});
      await pool.query('UPDATE campus.map_versions SET is_current = false WHERE is_current = true');
      const {rows: [saved]} = await pool.query(
        `INSERT INTO campus.map_versions (closures, is_current) VALUES ($1::jsonb, true)
         RETURNING id, created_at AS "createdAt", created_by AS "createdBy", closures`,
        [JSON.stringify(target.closures)],
      );
      return saved;
    });

    api.post('/feedback', {
      bodyLimit: 8192,
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'email', 'message'],
          properties: {
            name: {type: 'string', minLength: 2, maxLength: 120},
            email: {type: 'string', minLength: 5, maxLength: 180},
            subject: {type: 'string', maxLength: 160},
            room: {type: 'string', maxLength: 64},
            message: {type: 'string', minLength: 5, maxLength: 2000},
            website: {type: 'string', maxLength: 200},
          },
        },
      },
      onRequest: requireSameOrigin,
    }, async ({body}, reply) => {
      if (body.website && body.website.trim().length > 0) {
        return reply.code(400).send({error: 'invalid_request'});
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email.trim())) {
        return reply.code(400).send({error: 'invalid_request'});
      }
      const {rows: [saved]} = await pool.query(
        `INSERT INTO campus.feedback (name, email, subject, room, message)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, created_at AS "createdAt"`,
        [body.name.trim(), body.email.trim(), (body.subject || 'Вопрос по аудитории').trim(), body.room?.trim() || null, body.message.trim()],
      );
      return reply.code(201).send(saved);
    });
  }, {prefix: '/api/v1'});

  return app;
}
