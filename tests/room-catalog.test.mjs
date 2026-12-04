import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRoomsApp} from '../server/rooms/app.mjs';
import {
  catalogPhotoReference,
  catalogSummary,
  catalogTitle,
  fetchRoomCatalog,
  saveRoomCounts,
} from '../public/js/room-catalog.js';

function createMockPool(seed) {
  const store = new Map(seed.map((row) => [row.id, {...row}]));
  const mapVersions = [];
  const feedbackRows = [];
  const format = (row) => ({
    id: row.id,
    buildingId: row.building_id,
    number: row.number,
    spaceId: row.space_id,
    purposes: row.purposes,
    capacity: row.capacity,
    computerCount: row.computer_count,
    computerCountSource: row.computer_count !== null ? (row.computer_count_source ?? 'manual') : null,
  });

  return {
    feedbackRows,
    async query(sql, params = []) {
      if (sql.includes('WHERE building_id = $1')) {
        const rows = [...store.values()]
          .filter((row) => row.building_id === params[0])
          .sort((a, b) => a.number.localeCompare(b.number, 'ru'))
          .map(format);
        return {rows};
      }
      if (sql.includes('FROM campus.rooms WHERE id = $1')) {
        const row = store.get(params[0]);
        return {rows: row ? [format(row)] : []};
      }
      if (sql.includes('UPDATE campus.rooms')) {
        const [id, capacity, computerCount, prevCapacity, prevComputerCount] = params;
        const row = store.get(id);
        if (!row || row.capacity !== prevCapacity || row.computer_count !== prevComputerCount) {
          return {rows: []};
        }
        if (computerCount === null || computerCount !== row.computer_count) {
          row.computer_count_source = null;
        }
        row.capacity = capacity;
        row.computer_count = computerCount;
        return {rows: [format(row)]};
      }
      if (sql.includes('FROM campus.map_versions ORDER BY')) {
        return {rows: [...mapVersions]};
      }
      if (sql.includes('FROM campus.map_versions WHERE id = $1')) {
        const found = mapVersions.find(v => v.id === params[0]);
        return {rows: found ? [{id: found.id, closures: found.closures}] : []};
      }
      if (sql.includes('UPDATE campus.map_versions SET is_current = false')) {
        for (const v of mapVersions) v.isCurrent = false;
        return {rows: []};
      }
      if (sql.includes('INSERT INTO campus.map_versions')) {
        const snapshot = {
          id: randomUUID(),
          createdAt: new Date(Date.now() + mapVersions.length).toISOString(),
          createdBy: 'editor',
          closures: JSON.parse(params[0]),
          isCurrent: true,
        };
        mapVersions.unshift(snapshot);
        return {rows: [{id: snapshot.id, createdAt: snapshot.createdAt, createdBy: snapshot.createdBy, closures: snapshot.closures}]};
      }
      if (sql.includes('INSERT INTO campus.feedback')) {
        const row = {
          id: randomUUID(),
          createdAt: new Date().toISOString(),
          name: params[0],
          email: params[1],
          subject: params[2],
          room: params[3],
          message: params[4],
        };
        feedbackRows.push(row);
        return {rows: [{id: row.id, createdAt: row.createdAt}]};
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
}

test('rooms Fastify API serves inventory, ETag, NLU search, map versions, feedback, and editor auth', async () => {
  const idA = '11111111-1111-4111-8111-111111111111';
  const idMissing = '22222222-2222-4222-8222-222222222222';
  const pool = createMockPool([
    {
      id: idA,
      building_id: 'voznesensky',
      number: '478',
      space_id: 'f4-s10',
      purposes: ['computer', 'laboratory'],
      capacity: 25,
      computer_count: 15,
      computer_count_source: 'inventory',
    },
  ]);

  const app = await createRoomsApp({pool, publicRoot: null});
  const localHost = '127.0.0.1:4183';
  const localOrigin = `http://${localHost}`;

  try {
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/rooms?buildingId=voznesensky',
      headers: {host: localHost},
    });
    assert.equal(listRes.statusCode, 200);
    assert.equal(listRes.headers['cache-control'], 'private, no-store');
    assert.equal(listRes.headers['cross-origin-resource-policy'], 'same-origin');
    const list = listRes.json();
    assert.equal(list.rooms.length, 1);
    assert.equal(list.rooms[0].number, '478');

    // ETag & 304 Not Modified on GET /rooms/:id
    const roomRes = await app.inject({
      method: 'GET',
      url: `/api/v1/rooms/${idA}`,
      headers: {host: localHost},
    });
    assert.equal(roomRes.statusCode, 200);
    const etag = roomRes.headers.etag;
    assert.ok(etag);
    const cachedRes = await app.inject({
      method: 'GET',
      url: `/api/v1/rooms/${idA}`,
      headers: {host: localHost, 'if-none-match': etag},
    });
    assert.equal(cachedRes.statusCode, 304);

    const badUuid = await app.inject({
      method: 'GET',
      url: '/api/v1/rooms/not-a-uuid',
      headers: {host: localHost},
    });
    assert.equal(badUuid.statusCode, 400);

    const notFound = await app.inject({
      method: 'GET',
      url: `/api/v1/rooms/${idMissing}`,
      headers: {host: localHost},
    });
    assert.equal(notFound.statusCode, 404);

    // Reject cross-site fetch metadata and mismatched origin on PATCH.
    const crossSite = await app.inject({
      method: 'GET',
      url: '/api/v1/rooms',
      headers: {host: localHost, 'sec-fetch-site': 'cross-site'},
    });
    assert.equal(crossSite.statusCode, 403);

    const badOrigin = await app.inject({
      method: 'PATCH',
      url: `/api/v1/rooms/${idA}`,
      headers: {host: localHost, 'content-type': 'application/json', origin: 'https://evil.example'},
      payload: {before: {capacity: 25, computerCount: 15}, after: {capacity: 26, computerCount: 16}},
    });
    assert.equal(badOrigin.statusCode, 403);

    // Reject coerced strings or out-of-range counts.
    const badType = await app.inject({
      method: 'PATCH',
      url: `/api/v1/rooms/${idA}`,
      headers: {host: localHost, 'content-type': 'application/json', origin: localOrigin},
      payload: {before: {capacity: 25, computerCount: 15}, after: {capacity: '26', computerCount: 16}},
    });
    assert.equal(badType.statusCode, 400);

    // Valid update transitions computerCountSource to manual.
    const patchOk = await app.inject({
      method: 'PATCH',
      url: `/api/v1/rooms/${idA}`,
      headers: {host: localHost, 'content-type': 'application/json', origin: localOrigin},
      payload: {before: {capacity: 25, computerCount: 15}, after: {capacity: 28, computerCount: 18}},
    });
    assert.equal(patchOk.statusCode, 200);
    const updated = patchOk.json();
    assert.equal(updated.capacity, 28);
    assert.equal(updated.computerCount, 18);
    assert.equal(updated.computerCountSource, 'manual');

    // Stale `before` triggers 409 Conflict with current server state.
    const conflict = await app.inject({
      method: 'PATCH',
      url: `/api/v1/rooms/${idA}`,
      headers: {host: localHost, 'content-type': 'application/json', origin: localOrigin},
      payload: {before: {capacity: 25, computerCount: 15}, after: {capacity: 30, computerCount: 20}},
    });
    assert.equal(conflict.statusCode, 409);
    const conflictBody = conflict.json();
    assert.equal(conflictBody.error, 'room_changed');
    assert.equal(conflictBody.room.capacity, 28);

    // Idempotent retry matching current `after` returns 200.
    const idempotent = await app.inject({
      method: 'PATCH',
      url: `/api/v1/rooms/${idA}`,
      headers: {host: localHost, 'content-type': 'application/json', origin: localOrigin},
      payload: {before: {capacity: 25, computerCount: 15}, after: {capacity: 28, computerCount: 18}},
    });
    assert.equal(idempotent.statusCode, 200);

    // NLU search interpret endpoint
    const nluRes = await app.inject({
      method: 'POST',
      url: '/api/v1/search/interpret',
      headers: {host: localHost, 'content-type': 'application/json'},
      payload: {query: 'как пройти от входа до 452'},
    });
    assert.equal(nluRes.statusCode, 200);
    const nluBody = nluRes.json();
    assert.equal(nluBody.intent, 'route');
    assert.equal(nluBody.routeIntent.destinationSpaceId, 'f4-s27');

    // Map versions save, list, and restore
    const v1 = await app.inject({
      method: 'POST',
      url: '/api/v1/map-versions',
      headers: {host: localHost, 'content-type': 'application/json', origin: localOrigin},
      payload: {closures: [{linkId: 'stairs-1-1|stairs-2-2', reason: 'Ремонт'}]},
    });
    assert.equal(v1.statusCode, 200);
    const snap1 = v1.json();

    const v2 = await app.inject({
      method: 'POST',
      url: '/api/v1/map-versions',
      headers: {host: localHost, 'content-type': 'application/json', origin: localOrigin},
      payload: {closures: []},
    });
    assert.equal(v2.statusCode, 200);

    const restore = await app.inject({
      method: 'POST',
      url: `/api/v1/map-versions/${snap1.id}/restore`,
      headers: {host: localHost, origin: localOrigin},
    });
    assert.equal(restore.statusCode, 200);
    assert.equal(restore.json().closures.length, 1);

    const versionsList = await app.inject({
      method: 'GET',
      url: '/api/v1/map-versions',
      headers: {host: localHost},
    });
    assert.equal(versionsList.statusCode, 200);
    assert.equal(versionsList.json().snapshots.length, 3);

    // Feedback persistence & honeypot rejection
    const spam = await app.inject({
      method: 'POST',
      url: '/api/v1/feedback',
      headers: {host: localHost, 'content-type': 'application/json', origin: localOrigin},
      payload: {name: 'Бот', email: 'bot@example.com', message: 'Спам-ссылка', website: 'https://spam.example'},
    });
    assert.equal(spam.statusCode, 400);

    const fbOk = await app.inject({
      method: 'POST',
      url: '/api/v1/feedback',
      headers: {host: localHost, 'content-type': 'application/json', origin: localOrigin},
      payload: {name: 'Кирилл', email: 'student@sutd.ru', subject: 'Вопрос по аудитории', room: '452', message: 'Проверили розетки у окна.'},
    });
    assert.equal(fbOk.statusCode, 201);
    assert.equal(pool.feedbackRows.length, 1);

    // Reject non-loopback Host header.
    const badHost = await app.inject({
      method: 'GET',
      url: '/api/v1/rooms',
      headers: {host: 'example.com:80'},
    });
    assert.equal(badHost.statusCode, 403);
  } finally {
    await app.close();
  }
});

test('optional editorToken enforces 401 on mutating routes when configured', async () => {
  const idA = '11111111-1111-4111-8111-111111111111';
  const pool = createMockPool([
    {id: idA, building_id: 'voznesensky', number: '452', space_id: 'f4-s27', purposes: ['lecture'], capacity: 40, computer_count: 0, computer_count_source: 'inventory'},
  ]);
  const app = await createRoomsApp({pool, publicRoot: null, editorToken: 'secret-diploma-token'});
  const localHost = '127.0.0.1:4183';
  const localOrigin = `http://${localHost}`;
  try {
    const unauthorized = await app.inject({
      method: 'PATCH',
      url: `/api/v1/rooms/${idA}`,
      headers: {host: localHost, 'content-type': 'application/json', origin: localOrigin},
      payload: {before: {capacity: 40, computerCount: 0}, after: {capacity: 42, computerCount: 0}},
    });
    assert.equal(unauthorized.statusCode, 401);

    const authorized = await app.inject({
      method: 'PATCH',
      url: `/api/v1/rooms/${idA}`,
      headers: {host: localHost, 'content-type': 'application/json', origin: localOrigin, authorization: 'Bearer secret-diploma-token'},
      payload: {before: {capacity: 40, computerCount: 0}, after: {capacity: 42, computerCount: 0}},
    });
    assert.equal(authorized.statusCode, 200);
    assert.equal(authorized.json().capacity, 42);
  } finally {
    await app.close();
  }
});

test('room-catalog helpers format metadata and handle fetch responses cleanly', async () => {
  assert.equal(catalogTitle({purposes: ['computer', 'laboratory']}), 'Компьютерный класс · Лаборатория');
  assert.equal(catalogSummary({capacity: null, computerCount: null}), 'Вместимость не указана. Количество компьютеров не указано.');
  assert.equal(
    catalogSummary({capacity: 24, computerCount: 8, computerCountSource: 'estimate'}),
    'Мест: 24. Компьютеров: 8 (оценка для модели).',
  );
  assert.ok(catalogPhotoReference({buildingId: 'voznesensky', number: '478'})?.computersAlongWalls);
  assert.equal(catalogPhotoReference({buildingId: 'morskaya', number: '478'}), undefined);

  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response('<html>404</html>', {
      status: 200,
      headers: {'content-type': 'text/html'},
    });
    assert.equal(await fetchRoomCatalog(), null);

    globalThis.fetch = async () => new Response(JSON.stringify({room: {id: 'r1', capacity: 12}}), {
      status: 409,
      headers: {'content-type': 'application/json'},
    });
    const conflict = await saveRoomCounts({id: 'r1', capacity: 10, computerCount: 5}, {capacity: 11, computerCount: 5});
    assert.deepEqual(conflict, {conflict: {id: 'r1', capacity: 12}});
  } finally {
    globalThis.fetch = originalFetch;
  }
});
