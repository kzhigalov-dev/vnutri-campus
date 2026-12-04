import {normalizeRoomSearch, searchRoom} from './room-search.js';
import {searchServices} from './service-search.js';
import {parseWorkSearch} from './work-search.js?v=20261113-navigation';
import {filterPilotRooms, pilotEquipment} from './pilot-spaces.js?v=20261113-navigation';
import {roomPlacements} from './room-placements.js';

const EN_TO_RU = {
  q: 'й', w: 'ц', e: 'у', r: 'к', t: 'е', y: 'н', u: 'г', i: 'ш', o: 'щ', p: 'з',
  '[': 'х', ']': 'ъ', a: 'ф', s: 'ы', d: 'в', f: 'а', g: 'п', h: 'р', j: 'о', k: 'л',
  l: 'д', ';': 'ж', "'": 'э', z: 'я', x: 'ч', c: 'с', v: 'м', b: 'и', n: 'т', m: 'ь',
  ',': 'б', '.': 'ю', '/': '.', '`': 'ё',
};

const STOP_WORDS = new Set([
  'где', 'как', 'куда', 'когда', 'можно', 'нужно', 'надо', 'хочу', 'подскажите', 'скажите',
  'найти', 'пройти', 'дойти', 'попасть', 'добраться', 'показать', 'маршрут', 'путь', 'дорога',
  'мне', 'для', 'на', 'в', 'во', 'из', 'от', 'до', 'по', 'с', 'со', 'к', 'ко', 'у', 'об', 'о',
  'и', 'или', 'а', 'но', 'ли', 'что', 'это', 'тут', 'здесь', 'есть', 'ли', 'пожалуйста',
  'находится', 'расположен', 'расположена', 'работает', 'открыт', 'открыта', 'кабинет', 'каб',
  'аудитория', 'ауд', 'помещение', 'комната', 'этаж', 'этаже', 'этажа', 'корпус',
]);

const STEM_SUFFIXES = [
  'иями', 'ями', 'ами', 'ость', 'ение', 'ание', 'ться', 'тся',
  'ого', 'его', 'ому', 'ему', 'ыми', 'ими', 'ая', 'яя', 'ое', 'ее', 'ые', 'ие',
  'ой', 'ей', 'ом', 'ем', 'ам', 'ям', 'ах', 'ях', 'ов', 'ев',
  'ия', 'ии', 'ию', 'ий', 'ую', 'юю', 'у', 'ю', 'а', 'я', 'е', 'и', 'ы', 'ь',
];

const EXTRA_EQUIPMENT_TERMS = [
  ['Компьютеры', /(?:комп|пк|компьютер|компьютерн)/u],
  ['Проектор', /(?:проектор)/u],
  ['Экран', /(?:экран|монитор)/u],
  ['Доска', /(?:доск|маркерн)/u],
  ['Цифровая графика', /(?:график|дизайн|рисован|планшет)/u],
  ['Тишина', /(?:тих|спокойн|почитать|книг)/u],
  ['Общий стол', /(?:команд|совещ|групп|переговор|совместн)/u],
  ['Розетки', /(?:розет|заряд|ноутбук)/u],
];

const PEOPLE_WORDS = {
  одного: 1, один: 1,
  двоих: 2, два: 2, вдвоем: 2, вдвоём: 2,
  троих: 3, три: 3, втроем: 3, втроём: 3,
  четверых: 4, четыре: 4, вчетвером: 4,
  пятерых: 5, пять: 5, впятером: 5,
  шестерых: 6, шесть: 6,
  семерых: 7, семь: 7,
  восьмерых: 8, восемь: 8,
};

/** Convert mistaken QWERTY-in-Russian input (e.g. `rf,bytn 452`) to Cyrillic. */
export function fixKeyboardLayout(raw = '') {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  // Preserve explicit space IDs (e.g. `f4-s8`), room numbers with A/B suffix (`452a`), or URLs.
  if (/^[fф]\d+-s\d+$/iu.test(value) || /^\d{3}[ab]?$/iu.test(value)) return value;
  const latinChars = (value.match(/[a-z[\];',.`]/gi) || []).length;
  const cyrillicChars = (value.match(/[а-яё]/gi) || []).length;
  if (latinChars < 2 || cyrillicChars > 0) return value;
  let converted = '';
  for (const ch of value.toLowerCase()) {
    converted += EN_TO_RU[ch] ?? ch;
  }
  return converted;
}

/** Damerau-Levenshtein distance for typo tolerance. */
export function damerauLevenshtein(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  const dp = Array.from({length: m + 1}, () => new Int32Array(n + 1));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + cost);
      }
      dp[i][j] = val;
    }
  }
  return dp[m][n];
}

export function stemRu(word) {
  if (!word || word.length < 4) return word;
  for (const suffix of STEM_SUFFIXES) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 3) {
      return word.slice(0, -suffix.length);
    }
  }
  return word;
}

function tokenMatches(queryToken, candidateToken) {
  if (!queryToken || !candidateToken) return 0;
  if (queryToken === candidateToken) return 1;
  const qStem = stemRu(queryToken);
  const cStem = stemRu(candidateToken);
  if (qStem.length >= 3 && (qStem === cStem || candidateToken.startsWith(qStem))) return 0.92;
  if (qStem.length >= 4 && cStem.length >= 4) {
    const stemDist = damerauLevenshtein(qStem, cStem);
    const maxStemDist = Math.min(qStem.length, cStem.length) >= 7 ? 2 : 1;
    if (stemDist <= maxStemDist) return stemDist === 1 ? 0.84 : 0.78;
  }
  if (queryToken.length >= 4 && candidateToken.length >= 4) {
    const dist = damerauLevenshtein(queryToken, candidateToken);
    const maxDist = Math.min(queryToken.length, candidateToken.length) >= 7 ? 2 : 1;
    if (dist <= maxDist) return dist === 1 ? 0.84 : 0.78;
  }
  return 0;
}

function normalizeHomoglyphs(value) {
  return String(value ?? '').replace(/[авекмнорстух]/giu, ch => ({
    а: 'a', в: 'b', е: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x',
  }[ch.toLowerCase()] ?? ch));
}

function extractWorkConstraints(normalized) {
  const base = parseWorkSearch(normalized);
  let minSeats = base?.minSeats ?? 1;
  const numMatch = normalized.match(/(?:на|для)\s+(\d{1,2})(?:\s+(?:чел|человек|человека|людей|мест|места))?/u);
  if (numMatch) minSeats = Math.max(minSeats, Number(numMatch[1]));
  for (const [word, count] of Object.entries(PEOPLE_WORDS)) {
    if (new RegExp(`(?:^| )${word}(?: |$)`, 'u').test(normalized)) {
      minSeats = Math.max(minSeats, count);
    }
  }

  const equipSet = new Set(base?.equipment ?? []);
  for (const [name, rx] of EXTRA_EQUIPMENT_TERMS) {
    if (rx.test(normalized)) equipSet.add(name);
  }
  let category = 'all';
  if (/(?:тих|спокойн|читаль|почитать)/u.test(normalized)) category = 'quiet';
  else if (/(?:компьютер|пк|код|веб|график|дизайн)/u.test(normalized)) category = 'computer';
  else if (/(?:команд|групп|проектн|переговор|совещ|лекци)/u.test(normalized)) category = 'team';

  const floorMatch = normalized.match(/([1-5])\s*(?:-?[йя]|)\s*этаж/u);
  const floor = floorMatch ? Number(floorMatch[1]) : null;
  const equipment = [...equipSet];
  const hasPlaceTrigger = Boolean(base) ||
    /(?:^| )(?:поработать|работать|тихая|тихое|тихий|компьютерн|коворкинг|проектор|розетк|занят|учебы|учёбы|сесть|посидеть)(?: |$)/u.test(normalized) ||
    (minSeats > 1 && (equipment.length > 0 || category !== 'all'));
  if (!hasPlaceTrigger) return null;
  if (!base && minSeats === 1 && !equipment.length && category === 'all') return null;
  return {minSeats, equipment, category, floor};
}

function resolveEntityTarget(fragment, {spaces = [], services = [], directoryRooms = [], catalogRooms = []}) {
  const norm = normalizeRoomSearch(fragment);
  if (!norm) return null;
  if (/^(?:вход|главн\p{L}*\s*вход|старт|улиц|двер)/u.test(norm)) {
    return {kind: 'start', spaceId: 'start-1', label: 'Главный вход (1-й этаж)'};
  }
  const floorStart = norm.match(/^([1-5])\s*(?:-?[йя])?\s*этаж/u);
  if (floorStart) {
    const fl = Number(floorStart[1]);
    return {kind: 'start', spaceId: `start-${fl}`, label: `Старт · ${fl}-й этаж`};
  }

  // Exact or range room number in spaces
  const roomMatches = spaces
    .map(space => ({
      space,
      rank: searchRoom(fragment, {
        numbers: [space.label, space.modelIndex],
        text: [space.displayName],
      }),
    }))
    .filter(item => Number.isFinite(item.rank) && item.rank <= 2)
    .sort((a, b) => a.rank - b.rank);
  if (roomMatches.length) {
    const best = roomMatches[0].space;
    return {kind: 'space', spaceId: best.id, label: best.label, floor: best.floor};
  }

  // Exact roomPlacement
  const numOnly = norm.match(/\b(\d{3})\b/)?.[1];
  if (numOnly) {
    const placement = roomPlacements.find(p => p.number === numOnly && p.confidence === 'exact');
    if (placement) {
      return {kind: 'space', spaceId: placement.spaceId, label: placement.number, floor: Number(placement.spaceId[1]) || 4};
    }
    const dir = directoryRooms.find(r => r.number === numOnly);
    const cat = catalogRooms.find(r => r.number === numOnly);
    if (dir || cat) {
      return {kind: 'unplaced', spaceId: null, label: numOnly};
    }
  }

  // Service match that resolves to a pinned room
  const serviceMatches = matchServicesFuzzy(fragment, services);
  if (serviceMatches.length) {
    const top = serviceMatches[0].service;
    if (top.roomNumber) {
      const placement = roomPlacements.find(p => p.number === top.roomNumber && p.confidence === 'exact');
      const space = spaces.find(s => s.id === placement?.spaceId || s.label === top.roomNumber);
      if (space) return {kind: 'space', spaceId: space.id, label: `${space.label} (${top.title})`, floor: space.floor};
    }
    return {kind: 'service', serviceId: top.id, spaceId: null, label: top.title};
  }
  return null;
}

function parseRouteIntent(normalized, context) {
  const stepFree = /(?:без\s+лестниц|лифт|пандус|маломобил|на\s+коляск)/u.test(normalized);
  const cleaned = normalized
    .replace(/\b(?:без\s+лестниц|пожалуйста|срочно|быстро)\b/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Pattern 1: "из X в Y" / "от X до Y" / "с X в Y"
  const between = cleaned.match(
    /(?:^|.*\s)(?:из|от|с)\s+(.+?)\s+(?:в|во|до|к|на)\s+(.+)$/u
  );
  if (between) {
    const fromTarget = resolveEntityTarget(between[1], context);
    const toTarget = resolveEntityTarget(between[2], context);
    if (fromTarget && toTarget) {
      return {
        originQuery: between[1],
        destinationQuery: between[2],
        originSpaceId: fromTarget.spaceId,
        originLabel: fromTarget.label,
        destinationSpaceId: toTarget.spaceId,
        destinationLabel: toTarget.label,
        destinationServiceId: toTarget.serviceId ?? null,
        stepFree,
      };
    }
  }

  // Pattern 2: "как пройти к/в/до Y" / "маршрут до Y" / "дойти до Y"
  const toOnly = cleaned.match(
    /(?:(?:как\s+)?(?:пройти|дойти|попасть|добраться)|маршрут|путь|дорога|проведи)\s+(?:в|во|до|к|на)?\s*(.+)$/u
  );
  if (toOnly) {
    const toTarget = resolveEntityTarget(toOnly[1], context);
    if (toTarget) {
      return {
        originQuery: null,
        destinationQuery: toOnly[1],
        originSpaceId: null,
        originLabel: null,
        destinationSpaceId: toTarget.spaceId,
        destinationLabel: toTarget.label,
        destinationServiceId: toTarget.serviceId ?? null,
        stepFree,
      };
    }
  }

  if (stepFree) {
    const target = resolveEntityTarget(cleaned, context);
    if (target?.spaceId) {
      return {
        originQuery: null,
        destinationQuery: cleaned,
        originSpaceId: null,
        originLabel: null,
        destinationSpaceId: target.spaceId,
        destinationLabel: target.label,
        destinationServiceId: null,
        stepFree: true,
      };
    }
  }
  return null;
}

function matchServicesFuzzy(query, services = []) {
  if (!Array.isArray(services) || !services.length) return [];
  // First try strict deterministic searchServices
  const exactHits = searchServices(query, services);
  const scoreMap = new Map(exactHits.map((service, i) => [service.id, 1 - i * 0.03]));

  const norm = normalizeRoomSearch(query);
  const queryTokens = norm.split(' ').filter(t => t.length >= 2 && !STOP_WORDS.has(t));
  if (!queryTokens.length) return exactHits.map((service, i) => ({service, score: 1 - i * 0.03, matchType: 'exact'}));

  const results = [];
  for (const service of services) {
    const strictScore = scoreMap.get(service.id);
    const fields = [
      {text: service.title, weight: 1.0},
      ...(Array.isArray(service.aliases) ? service.aliases.map(a => ({text: a, weight: 0.96})) : []),
      ...(Array.isArray(service.keywords) ? service.keywords.map(k => ({text: k, weight: 0.85})) : []),
    ];

    let fuzzyBest = 0;
    for (const {text, weight} of fields) {
      const fNorm = normalizeRoomSearch(text);
      if (!fNorm) continue;
      if (fNorm === norm) {
        fuzzyBest = Math.max(fuzzyBest, 1.0 * weight);
        continue;
      }
      const fieldTokens = fNorm.split(' ').filter(t => t.length >= 2 && !STOP_WORDS.has(t));
      if (!fieldTokens.length) continue;

      let matchedWeight = 0;
      for (const qt of queryTokens) {
        let bestTok = 0;
        for (const ft of fieldTokens) {
          bestTok = Math.max(bestTok, tokenMatches(qt, ft));
        }
        matchedWeight += bestTok;
      }
      const coverage = matchedWeight / queryTokens.length;
      if (coverage >= 0.72) {
        fuzzyBest = Math.max(fuzzyBest, coverage * weight * 0.9);
      }
    }

    const finalScore = Math.max(strictScore ?? 0, fuzzyBest);
    if (finalScore >= 0.62) {
      results.push({
        service,
        score: Number(finalScore.toFixed(4)),
        matchType: strictScore ? 'exact' : 'fuzzy',
      });
    }
  }

  return results.sort((a, b) => b.score - a.score);
}

/**
 * Grounded natural-language interpreter for campus rooms, services, workspaces, and routes.
 * Every returned ID comes strictly from the provided catalog collections (zero hallucination).
 */
export function interpretCampusQuery(rawQuery, {
  spaces = [],
  services = [],
  directoryRooms = [],
  catalogRooms = [],
} = {}) {
  const raw = String(rawQuery ?? '').trim();
  if (!raw) {
    return {
      rawQuery: raw,
      normalizedQuery: '',
      correctedQuery: null,
      intent: 'empty',
      confidence: 1,
      routeIntent: null,
      rooms: [],
      services: [],
      workspaces: [],
      workConstraints: null,
      clarification: null,
    };
  }

  const fixed = fixKeyboardLayout(raw);
  const correctedQuery = fixed !== raw ? fixed : null;
  const activeQuery = fixed;
  const normalizedQuery = normalizeRoomSearch(activeQuery);

  const context = {spaces, services, directoryRooms, catalogRooms};
  const routeIntent = parseRouteIntent(normalizedQuery, context);
  const workConstraints = extractWorkConstraints(normalizedQuery);
  const serviceMatches = matchServicesFuzzy(activeQuery, services);

  // Room search across spaces, catalogRooms, directoryRooms
  const effectiveRoomQuery = routeIntent?.destinationQuery || activeQuery;
  const effectiveNorm = normalizeRoomSearch(effectiveRoomQuery);
  const numberToken = effectiveNorm.match(/\b(\d{3}[а-я]?)\b/iu)?.[1] ?? null;
  const textTokens = effectiveNorm.split(' ').filter(t => t.length >= 2 && !STOP_WORDS.has(t));

  const roomSearchText = textTokens.length ? textTokens.join(' ') : effectiveRoomQuery;
  const matchedSpaces = spaces
    .map(space => {
      let rank = searchRoom(effectiveRoomQuery, {
        numbers: [space.label, space.modelIndex],
        text: [space.displayName],
      });
      if (!Number.isFinite(rank) && /^\d{3}[а-яa-z]$/iu.test(effectiveNorm)) {
        rank = searchRoom(normalizeHomoglyphs(effectiveRoomQuery), {
          numbers: [normalizeHomoglyphs(space.label), normalizeHomoglyphs(space.modelIndex)],
          text: [],
        });
      }
      if (!Number.isFinite(rank) && textTokens.length && textTokens.join(' ') !== effectiveNorm) {
        rank = searchRoom(roomSearchText, {
          numbers: [space.label, space.modelIndex],
          text: [space.displayName],
        });
      }
      // Fuzzy token fallback for room displayName
      if (!Number.isFinite(rank) && textTokens.length && space.displayName) {
        const nameTokens = normalizeRoomSearch(space.displayName).split(' ').filter(Boolean);
        let sum = 0;
        for (const qt of textTokens) {
          let best = 0;
          for (const nt of nameTokens) best = Math.max(best, tokenMatches(qt, nt));
          sum += best;
        }
        if (sum / textTokens.length >= 0.72) rank = 3.5;
      }
      return {space, rank};
    })
    .filter(item => Number.isFinite(item.rank))
    .sort((a, b) => a.rank - b.rank || a.space.floor - b.space.floor)
    .slice(0, 12);

  // Also check unplaced catalog / directory rooms if number or name matches
  const placedSpaceIds = new Set(matchedSpaces.map(m => m.space.id));
  const matchedUnplaced = [];
  if (effectiveNorm.length >= 2) {
    for (const room of catalogRooms) {
      if (room.spaceId && placedSpaceIds.has(room.spaceId)) continue;
      const rank = searchRoom(effectiveRoomQuery, {numbers: [room.number], text: room.purposes});
      if (Number.isFinite(rank)) matchedUnplaced.push({kind: 'catalog', id: room.id, number: room.number, label: room.number, rank});
    }
    for (const room of directoryRooms) {
      if (spaces.some(s => s.directoryRoom?.id === room.id)) continue;
      const rank = searchRoom(effectiveRoomQuery, {numbers: [room.number], text: [room.label]});
      if (Number.isFinite(rank)) matchedUnplaced.push({kind: 'directory', id: room.id, number: room.number, label: room.label, rank});
    }
  }

  // Workspaces matching
  let workspaces = [];
  if (workConstraints) {
    const knownEquipment = workConstraints.equipment.filter(item => pilotEquipment.includes(item));
    const hasUnknownEquipment = workConstraints.equipment.length > knownEquipment.length;
    if (!hasUnknownEquipment) {
      const filtered = filterPilotRooms({
        query: '',
        category: workConstraints.category,
        minSeats: workConstraints.minSeats,
        equipment: knownEquipment,
      });
      workspaces = filtered
        .filter(room => !workConstraints.floor || room.floor === workConstraints.floor)
        .map(room => {
          const reasons = [];
          if (workConstraints.minSeats > 1) reasons.push(`до ${room.seatCount} мест`);
          for (const eq of knownEquipment) reasons.push(eq);
          if (workConstraints.category !== 'all') {
            reasons.push({quiet: 'Тихая зона', computer: 'С компьютером', team: 'Для команды'}[workConstraints.category]);
          }
          return {room, reasons};
        });
    }
  }

  // Disambiguation detection
  let clarification = null;
  if (serviceMatches.length >= 2) {
    const topGroup = serviceMatches[0].service.disambiguationGroup;
    const sameGroup = topGroup
      ? serviceMatches.filter(m => m.service.disambiguationGroup === topGroup)
      : [];
    const explicitlyScoped = /(?:вштэ|иита|иди|игд|кит|ринпо)/u.test(normalizedQuery);
    if (sameGroup.length >= 2 && !explicitlyScoped) {
      clarification = {
        question: 'Уточните ваш институт или подразделение:',
        options: sameGroup.map(m => ({
          label: m.service.disambiguationLabel || m.service.title,
          query: m.service.aliases?.[0] || m.service.title,
          serviceId: m.service.id,
          spaceId: null,
        })),
      };
    }
  } else if (!routeIntent && !numberToken && serviceMatches.length >= 2 && Math.abs(serviceMatches[0].score - serviceMatches[1].score) < 0.05) {
    clarification = {
      question: 'Возможно, вы имели в виду одно из этих направлений:',
      options: serviceMatches.slice(0, 3).map(m => ({
        label: m.service.title,
        query: m.service.title,
        serviceId: m.service.id,
        spaceId: null,
      })),
    };
  }

  // Choose primary intent
  let intent = 'unknown';
  let confidence = 0;

  if (routeIntent && (routeIntent.destinationSpaceId || routeIntent.destinationServiceId)) {
    intent = 'route';
    confidence = 0.94;
  } else if (clarification) {
    intent = 'ambiguous';
    confidence = 0.76;
  } else if (numberToken && (matchedSpaces.length || matchedUnplaced.length)) {
    intent = 'room';
    confidence = matchedSpaces[0]?.rank === 0 ? 1 : 0.9;
  } else if (workConstraints && (workspaces.length || workConstraints.minSeats > 1 || workConstraints.equipment.length)) {
    intent = 'workspace';
    confidence = workspaces.length ? 0.9 : 0.65;
  } else if (matchedSpaces.length && (!serviceMatches.length || matchedSpaces[0].rank <= 3.5 && serviceMatches[0].matchType === 'fuzzy' && serviceMatches[0].score < 0.88)) {
    intent = 'room';
    confidence = matchedSpaces[0].rank <= 2 ? 0.88 : 0.8;
  } else if (serviceMatches.length) {
    intent = 'service';
    confidence = serviceMatches[0].score;
  } else if (matchedSpaces.length || matchedUnplaced.length) {
    intent = 'room';
    confidence = matchedSpaces[0]?.rank <= 2 ? 0.88 : 0.72;
  }

  // Guard: pure unknown 3-digit room number like "999" must return intent 'unknown'
  if (numberToken && !matchedSpaces.length && !matchedUnplaced.length && !serviceMatches.length) {
    intent = 'unknown';
    confidence = 0;
  }

  return {
    rawQuery: raw,
    normalizedQuery,
    correctedQuery,
    intent,
    confidence,
    routeIntent,
    rooms: matchedSpaces.map(({space, rank}) => ({
      kind: 'space',
      id: space.id,
      number: space.label,
      floor: space.floor,
      displayName: space.displayName || null,
      rank,
    })).concat(matchedUnplaced),
    services: serviceMatches.map(({service, score, matchType}) => ({
      id: service.id,
      title: service.title,
      roomNumber: service.roomNumber ?? null,
      score,
      matchType,
      service,
    })),
    workspaces,
    workConstraints,
    clarification,
  };
}
