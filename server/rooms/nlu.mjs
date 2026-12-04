import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {interpretCampusQuery} from '../../public/js/nlu-search.js';
import {roomPlacements} from '../../public/js/room-placements.js';

const publicDir = fileURLToPath(new URL('../../public/', import.meta.url));

let cachedCatalog = null;

export function loadStaticCampusCatalog() {
  if (cachedCatalog) return cachedCatalog;
  const floorSpaces = JSON.parse(readFileSync(`${publicDir}data/floor-spaces.json`, 'utf8'));
  const directory = JSON.parse(readFileSync(`${publicDir}data/directory.json`, 'utf8'));
  const services = JSON.parse(readFileSync(`${publicDir}data/services.json`, 'utf8'));

  const placementBySpace = new Map(roomPlacements.map(p => [p.spaceId, p]));
  const dirByNumber = new Map((directory.rooms || []).map(r => [r.number, r]));

  const spaces = [];
  for (const floorRow of floorSpaces.floors || []) {
    for (const space of floorRow.spaces || []) {
      const placement = placementBySpace.get(space.id);
      const directoryRoom = placement ? dirByNumber.get(placement.number) : undefined;
      spaces.push({
        id: space.id,
        floor: floorRow.floor,
        modelIndex: space.label,
        label: directoryRoom?.number || space.label,
        displayName: directoryRoom?.label || null,
        directoryRoom: directoryRoom || null,
      });
    }
  }

  cachedCatalog = {
    spaces,
    services,
    directoryRooms: directory.rooms || [],
  };
  return cachedCatalog;
}

/**
 * Optionally refine ambiguous/unknown queries with an OpenAI-compatible LLM,
 * strictly validating every returned entity ID against the real catalog.
 */
async function optionalLlmInterpret(query, catalog, deterministic) {
  const url = process.env.NLU_LLM_URL;
  const apiKey = process.env.NLU_LLM_API_KEY;
  if (!url || !apiKey) return deterministic;
  if (deterministic.intent === 'room' && deterministic.confidence >= 0.9) return deterministic;
  if (deterministic.intent === 'route' && deterministic.confidence >= 0.9) return deterministic;

  const validSpaceIds = new Set(catalog.spaces.map(s => s.id));
  const validServiceIds = new Set(catalog.services.map(s => s.id));

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      signal: AbortSignal.timeout(4000),
      body: JSON.stringify({
        model: process.env.NLU_LLM_MODEL || 'gpt-4o-mini',
        temperature: 0,
        response_format: {type: 'json_object'},
        messages: [
          {
            role: 'system',
            content: 'You are a strictly grounded university campus search classifier for SPbGUTD (Voznesensky 44-46). Return JSON: { "intent": "room"|"service"|"workspace"|"route"|"unknown", "serviceId": string|null, "spaceId": string|null, "clarificationQuestion": string|null }. Never invent IDs outside the provided list.',
          },
          {
            role: 'user',
            content: JSON.stringify({
              query,
              services: catalog.services.map(s => ({id: s.id, title: s.title})),
              sampleRooms: catalog.spaces.filter(s => s.directoryRoom).map(s => ({id: s.id, number: s.label, name: s.displayName})),
            }),
          },
        ],
      }),
    });
    if (!response.ok) return deterministic;
    const payload = await response.json();
    const content = payload?.choices?.[0]?.message?.content;
    if (!content) return deterministic;
    const parsed = JSON.parse(content);
    const groundedSpace = parsed.spaceId && validSpaceIds.has(parsed.spaceId)
      ? catalog.spaces.find(s => s.id === parsed.spaceId)
      : null;
    const groundedService = parsed.serviceId && validServiceIds.has(parsed.serviceId)
      ? catalog.services.find(s => s.id === parsed.serviceId)
      : null;
    if (!groundedSpace && !groundedService) return deterministic;
    return {
      ...deterministic,
      engine: 'hybrid-llm',
      intent: groundedSpace ? 'room' : 'service',
      confidence: Math.max(deterministic.confidence, 0.85),
      rooms: groundedSpace
        ? [{kind: 'space', id: groundedSpace.id, number: groundedSpace.label, floor: groundedSpace.floor, displayName: groundedSpace.displayName, rank: 0}]
        : deterministic.rooms,
      services: groundedService
        ? [{id: groundedService.id, title: groundedService.title, roomNumber: groundedService.roomNumber ?? null, score: 0.9, matchType: 'llm', service: groundedService}]
        : deterministic.services,
    };
  } catch {
    return deterministic;
  }
}

export async function interpretServerSearch(query, {catalogRooms = []} = {}) {
  const staticCatalog = loadStaticCampusCatalog();
  const deterministic = interpretCampusQuery(query, {
    ...staticCatalog,
    catalogRooms,
  });
  const result = await optionalLlmInterpret(query, staticCatalog, deterministic);
  return {
    engine: result.engine || 'deterministic-nlu',
    rawQuery: result.rawQuery,
    normalizedQuery: result.normalizedQuery,
    correctedQuery: result.correctedQuery,
    intent: result.intent,
    confidence: result.confidence,
    routeIntent: result.routeIntent,
    rooms: result.rooms.slice(0, 10),
    services: result.services.slice(0, 5).map(({id, title, roomNumber, score, matchType}) => ({
      id,
      title,
      roomNumber,
      score,
      matchType,
    })),
    workspaces: result.workspaces.slice(0, 8).map(({room, reasons}) => ({
      id: room.id,
      spaceId: room.spaceId,
      number: room.number,
      name: room.name,
      reasons,
    })),
    workConstraints: result.workConstraints,
    clarification: result.clarification,
  };
}
