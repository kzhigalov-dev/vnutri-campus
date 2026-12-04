import {evaluateBenchmark} from '../tests/nlu-benchmark.test.mjs';

const report = evaluateBenchmark();
console.log('# NLU Benchmark Report («внутри.» СПбГУПТД)\n');
console.log(`- Total queries: **${report.total}**`);
console.log(`- Top-1 Accuracy: **${(report.accuracy * 100).toFixed(1)}%** (${report.passed}/${report.total})`);
console.log(`- Hallucination Rate: **${((report.hallucinations / report.total) * 100).toFixed(1)}%** (${report.hallucinations})`);
console.log(`- Avg Latency: **${report.avgLatencyMs.toFixed(3)} ms**\n`);
console.log('| Category | Passed | Total | Accuracy |');
console.log('|---|---:|---:|---:|');
for (const [cat, stat] of report.byCategory) {
  console.log(`| ${cat} | ${stat.passed} | ${stat.total} | ${((stat.passed / stat.total) * 100).toFixed(1)}% |`);
}
if (report.failures.length) {
  console.log('\n## Failures');
  console.log(JSON.stringify(report.failures, null, 2));
}
