import test from 'node:test';
import assert from 'node:assert/strict';
import {interpretCampusQuery, fixKeyboardLayout, damerauLevenshtein} from '../public/js/nlu-search.js';
import {loadStaticCampusCatalog} from '../server/rooms/nlu.mjs';

export const NLU_BENCHMARK_CASES = [
  // 1. Exact rooms & prefixes
  {category: 'exact_rooms', query: '452', expectIntent: 'room', expectRoom: '452'},
  {category: 'exact_rooms', query: 'каб. 415', expectIntent: 'room', expectRoom: '415'},
  {category: 'exact_rooms', query: 'аудитория № 462', expectIntent: 'room', expectRoom: '462'},
  {category: 'exact_rooms', query: 'помещение 484', expectIntent: 'room', expectRoom: '484'},
  {category: 'exact_rooms', query: '304', expectIntent: 'room', expectRoom: '304'},
  {category: 'exact_rooms', query: 'кабинет 201', expectIntent: 'room', expectRoom: '201'},
  {category: 'exact_rooms', query: '313а', expectIntent: 'room', expectRoom: '313a'},
  {category: 'exact_rooms', query: 'П1.02', expectIntent: 'room', expectRoom: 'П1.02'},
  {category: 'exact_rooms', query: 'П5.03', expectIntent: 'room', expectRoom: 'П5.03'},
  {category: 'exact_rooms', query: '459', expectIntent: 'room', expectRoom: '459'},
  {category: 'exact_rooms', query: '466', expectIntent: 'room', expectRoom: '466'},
  {category: 'exact_rooms', query: '411', expectIntent: 'room', expectRoom: '411'},

  // 2. Range rooms
  {category: 'range_rooms', query: '215', expectIntent: 'room', expectRoom: '211-220'},
  {category: 'range_rooms', query: 'ауд 248', expectIntent: 'room', expectRoom: '244-253'},
  {category: 'range_rooms', query: 'каб. 267', expectIntent: 'room', expectRoom: '265-269'},
  {category: 'range_rooms', query: '260', expectIntent: 'room', expectRoom: '258-264'},
  {category: 'range_rooms', query: '342', expectIntent: 'room', expectRoom: '340-345'},
  {category: 'range_rooms', query: '384', expectIntent: 'room', expectRoom: '382-385'},
  {category: 'range_rooms', query: '417', expectIntent: 'room', expectRoom: '416-417'},
  {category: 'range_rooms', query: '230', expectIntent: 'room', expectRoom: '229-230'},
  {category: 'range_rooms', query: '255', expectIntent: 'room', expectRoom: '254-257'},
  {category: 'range_rooms', query: '211', expectIntent: 'room', expectRoom: '211-220'},
  {category: 'range_rooms', query: '269', expectIntent: 'room', expectRoom: '265-269'},
  {category: 'range_rooms', query: '340', expectIntent: 'room', expectRoom: '340-345'},

  // 3. Typos & wrong keyboard layout
  {category: 'typos_layout', query: 'rf,bytn 452', expectIntent: 'room', expectRoom: '452', expectCorrected: true},
  {category: 'typos_layout', query: 'hbygj', expectIntent: 'service', expectService: 'rinpo', expectCorrected: true},
  {category: 'typos_layout', query: ',b,kbjntrf', expectIntent: 'service', expectService: 'library', expectCorrected: true},
  {category: 'typos_layout', query: 'библеотека', expectIntent: 'service', expectService: 'library'},
  {category: 'typos_layout', query: 'каардината', expectIntent: 'service', expectService: 'koordinata'},
  {category: 'typos_layout', query: 'комьютерная графика', expectIntent: 'room', expectRoom: '462'},
  {category: 'typos_layout', query: 'эликтронная библиотека', expectIntent: 'service', expectService: 'electronic-library'},
  {category: 'typos_layout', query: 'матпомащь', expectIntent: 'service', expectService: 'financial-support'},
  {category: 'typos_layout', query: 'приемная комисия', expectIntent: 'service', expectService: 'admissions'},
  {category: 'typos_layout', query: 'веб и дизйн', expectIntent: 'room', expectRoom: '484'},
  {category: 'typos_layout', query: 'rjjhlbyfnf', expectIntent: 'service', expectService: 'koordinata', expectCorrected: true},
  {category: 'typos_layout', query: 'hfcgbcfybt', expectIntent: 'service', expectService: 'schedule', expectCorrected: true},

  // 4. Conversational services
  {category: 'services', query: 'где получить справку об обучении', expectIntent: 'service', expectService: 'student-certificate'},
  {category: 'services', query: 'где находится РИНПО', expectIntent: 'service', expectService: 'rinpo'},
  {category: 'services', query: 'часы работы библиотеки', expectIntent: 'service', expectService: 'library'},
  {category: 'services', query: 'как войти в личный кабинет', expectIntent: 'service', expectService: 'student-portal'},
  {category: 'services', query: 'где посмотреть расписание пар', expectIntent: 'service', expectService: 'schedule'},
  {category: 'services', query: 'выставка в координате', expectIntent: 'service', expectService: 'koordinata'},
  {category: 'services', query: 'скачать методичку в электронной библиотеке', expectIntent: 'service', expectService: 'electronic-library'},
  {category: 'services', query: 'как подать на материальную помощь', expectIntent: 'service', expectService: 'financial-support'},
  {category: 'services', query: 'где деканат ИИТА', expectIntent: 'service', expectService: 'iita-deanery'},
  {category: 'services', query: 'кафедра информационных технологий', expectIntent: 'service', expectService: 'kit-department'},
  {category: 'services', query: 'куда поступать в университет', expectIntent: 'service', expectService: 'admissions'},
  {category: 'services', query: 'доступная среда сопровождение', expectIntent: 'service', expectService: 'accessibility-office'},
  {category: 'services', query: 'где находится СЦНИТ', expectIntent: 'service', expectService: 'scnit'},
  {category: 'services', query: 'документы для студентов ВШТЭ', expectIntent: 'service', expectService: 'vshpe-certificate'},

  // 5. Multi-constraint workspaces
  {category: 'workspaces', query: 'место на троих с компьютером и проектором', expectIntent: 'workspace', expectWorkspaceMinSeats: 3, expectWorkspaceAny: true},
  {category: 'workspaces', query: 'тихая комната для двоих', expectIntent: 'workspace', expectWorkspaceMinSeats: 2, expectWorkspaceAny: true},
  {category: 'workspaces', query: 'где поработать с проектором', expectIntent: 'workspace', expectWorkspaceAny: true},
  {category: 'workspaces', query: 'компьютерный класс на 4 этаже', expectIntent: 'workspace', expectWorkspaceAny: true},
  {category: 'workspaces', query: 'аудитория с экраном на 4 человека', expectIntent: 'workspace', expectWorkspaceMinSeats: 4, expectWorkspaceAny: true},
  {category: 'workspaces', query: 'место для команды с общим столом', expectIntent: 'workspace', expectWorkspaceAny: true},
  {category: 'workspaces', query: 'тихое место почитать книги', expectIntent: 'workspace', expectWorkspaceAny: true},
  {category: 'workspaces', query: 'где поработать втроем с компьютерами', expectIntent: 'workspace', expectWorkspaceMinSeats: 3, expectWorkspaceAny: true},
  {category: 'workspaces', query: 'место с цифровой графикой', expectIntent: 'workspace', expectWorkspaceAny: true},
  {category: 'workspaces', query: 'место для 3 человек с розетками', expectIntent: 'workspace', expectWorkspaceEmpty: true},

  // 6. Route-between & step-free intents
  {category: 'routes', query: 'как пройти из 201 в 452', expectIntent: 'route', expectRouteOrigin: 'f2-s10', expectRouteDest: 'f4-s27'},
  {category: 'routes', query: 'маршрут от входа до 415', expectIntent: 'route', expectRouteOrigin: 'start-1', expectRouteDest: 'f4-s2'},
  {category: 'routes', query: 'как добраться с 3 этажа в 462', expectIntent: 'route', expectRouteOrigin: 'start-3', expectRouteDest: 'f4-s8'},
  {category: 'routes', query: 'путь в 459 без лестниц', expectIntent: 'route', expectRouteDest: 'f4-s4', expectStepFree: true},
  {category: 'routes', query: 'как дойти до РИНПО', expectIntent: 'route', expectRouteDest: 'f4-s2'},
  {category: 'routes', query: 'маршрут от 304 до 484', expectIntent: 'route', expectRouteDest: 'f4-s20'},
  {category: 'routes', query: 'как пройти из 210 в 312', expectIntent: 'route', expectRouteOrigin: 'f2-s2', expectRouteDest: 'f3-s3'},
  {category: 'routes', query: 'дойти до 466', expectIntent: 'route', expectRouteDest: 'f4-s13'},
  {category: 'routes', query: 'проведи к библиотеке', expectIntent: 'route', expectRouteService: 'library'},
  {category: 'routes', query: 'путь в 420 без лестниц', expectIntent: 'route', expectRouteDest: 'f4-s37', expectStepFree: true},

  // 7. Ambiguous & out-of-scope (0% hallucinations)
  {category: 'ambiguous_oos', query: 'где получить справку', expectIntent: 'ambiguous', expectClarification: true},
  {category: 'ambiguous_oos', query: 'справка', expectIntent: 'ambiguous', expectClarification: true},
  {category: 'ambiguous_oos', query: 'кабинет 999', expectIntent: 'unknown', expectNoResults: true},
  {category: 'ambiguous_oos', query: 'аудитория 888', expectIntent: 'unknown', expectNoResults: true},
  {category: 'ambiguous_oos', query: 'бассейн на 7 этаже', expectIntent: 'unknown', expectNoResults: true},
  {category: 'ambiguous_oos', query: 'вертолетная площадка', expectIntent: 'unknown', expectNoResults: true},
  {category: 'ambiguous_oos', query: 'подземный паркинг', expectIntent: 'unknown', expectNoResults: true},
  {category: 'ambiguous_oos', query: 'где купить билеты на самолет', expectIntent: 'unknown', expectNoResults: true},
  {category: 'ambiguous_oos', query: 'кабинет 777', expectIntent: 'unknown', expectNoResults: true},
  {category: 'ambiguous_oos', query: 'общежитие на луне', expectIntent: 'unknown', expectNoResults: true},
];

export function evaluateBenchmark() {
  const catalog = loadStaticCampusCatalog();
  const validSpaceIds = new Set(catalog.spaces.map(s => s.id));
  const validServiceIds = new Set(catalog.services.map(s => s.id));
  const byCategory = new Map();
  let hallucinations = 0;
  let passed = 0;
  let totalMs = 0;
  const failures = [];

  for (const item of NLU_BENCHMARK_CASES) {
    const t0 = performance.now();
    const res = interpretCampusQuery(item.query, catalog);
    const dt = performance.now() - t0;
    totalMs += dt;

    // Grounding check: 0% fabricated IDs
    for (const r of res.rooms) {
      if (r.kind === 'space' && !validSpaceIds.has(r.id)) hallucinations++;
    }
    for (const s of res.services) {
      if (!validServiceIds.has(s.id)) hallucinations++;
    }
    if (res.routeIntent?.destinationSpaceId && !validSpaceIds.has(res.routeIntent.destinationSpaceId)) hallucinations++;

    let ok = res.intent === item.expectIntent;
    if (ok && item.expectRoom) ok = res.rooms[0]?.number === item.expectRoom;
    if (ok && item.expectService) ok = res.services[0]?.id === item.expectService;
    if (ok && item.expectCorrected) ok = Boolean(res.correctedQuery);
    if (ok && item.expectWorkspaceAny) ok = res.workspaces.length > 0;
    if (ok && item.expectWorkspaceMinSeats) ok = res.workspaces.every(w => w.room.seatCount >= item.expectWorkspaceMinSeats);
    if (ok && item.expectWorkspaceEmpty) ok = res.workspaces.length === 0;
    if (ok && item.expectRouteOrigin) ok = res.routeIntent?.originSpaceId === item.expectRouteOrigin;
    if (ok && item.expectRouteDest) ok = res.routeIntent?.destinationSpaceId === item.expectRouteDest;
    if (ok && item.expectRouteService) ok = res.routeIntent?.destinationServiceId === item.expectRouteService;
    if (ok && item.expectStepFree) ok = res.routeIntent?.stepFree === true;
    if (ok && item.expectClarification) ok = Boolean(res.clarification?.options?.length >= 2);
    if (ok && item.expectNoResults) ok = res.rooms.length === 0 && res.services.length === 0 && res.workspaces.length === 0;

    if (ok) passed++;
    else failures.push({query: item.query, expected: item, got: {intent: res.intent, room: res.rooms[0]?.number, service: res.services[0]?.id, route: res.routeIntent, clarification: Boolean(res.clarification)}});

    if (!byCategory.has(item.category)) byCategory.set(item.category, {total: 0, passed: 0});
    const stat = byCategory.get(item.category);
    stat.total++;
    if (ok) stat.passed++;
  }

  return {
    total: NLU_BENCHMARK_CASES.length,
    passed,
    accuracy: passed / NLU_BENCHMARK_CASES.length,
    hallucinations,
    avgLatencyMs: totalMs / NLU_BENCHMARK_CASES.length,
    byCategory,
    failures,
  };
}

test('keyboard layout fixer and Damerau-Levenshtein handle typos safely', () => {
  assert.equal(fixKeyboardLayout('rf,bytn 452'), 'кабинет 452');
  assert.equal(fixKeyboardLayout('452a'), '452a');
  assert.equal(fixKeyboardLayout('f4-s8'), 'f4-s8');
  assert.equal(damerauLevenshtein('библиотека', 'библеотека'), 1);
});

test('NLU benchmark achieves >= 90% Top-1 accuracy and 0% hallucinations across 80 cases', () => {
  const report = evaluateBenchmark();
  assert.equal(report.total, 80);
  assert.equal(report.hallucinations, 0);
  assert.ok(
    report.accuracy >= 0.9,
    `Expected NLU Top-1 accuracy >= 90%, got ${(report.accuracy * 100).toFixed(1)}%. Failures: ${JSON.stringify(report.failures, null, 2)}`,
  );
});
