// Run after the library build: node scripts/benchmark-editor.mjs [baseline.umd.cjs candidate.umd.cjs]
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

const require = createRequire(import.meta.url);
const bundles = process.argv.slice(2);
if (!bundles.length) bundles.push('dist/block-editor.umd.cjs');
const libraries = bundles.map(file => require(resolve(file)));

function measure(runs) {
  const samples = runs.map(() => []);
  for (let i = 0; i < 16; i++) {
    for (const run of runs) run(i);
  }
  for (let sample = 0; sample < 300; sample++) {
    // Rotate sample order to reduce bias from CPU load and clock changes.
    for (let offset = 0; offset < runs.length; offset++) {
      const index = (sample + offset) % runs.length;
      const start = performance.now();
      runs[index](sample);
      samples[index].push(performance.now() - start);
    }
  }
  return samples.map(times => {
    times.sort((a, b) => a - b);
    const median = (times[times.length / 2 - 1] + times[times.length / 2]) / 2;
    const p95 = times[Math.ceil(times.length * 0.95) - 1];
    return { medianMs: +median.toFixed(4), p95Ms: +p95.toFixed(4) };
  });
}

for (const count of [1000, 5000, 10000]) {
  const cases = libraries.map(({ createEditor, inlineFromString }) => {
    const blocks = Array.from({ length: count }, (_, i) => ({
      id: 'b' + i, type: 'paragraph', content: inlineFromString('Example text for block ' + i),
    }));
    const editor = createEditor({ initialData: { blocks } });
    const id = blocks[count - 1].id;
    return {
      editor,
      caret: i => editor.commands.setSelection({ selection: { kind: 'caret', blockId: id, offset: i % 2 } }),
      edit: i => editor.commands.setText({ id, content: inlineFromString('local change ' + i) }),
      exportBoth: () => { editor.toData(); editor.toMarkdown(); },
    };
  });
  const caret = measure(cases.map(c => c.caret));
  const edit = measure(cases.map(c => c.edit));
  const exportBoth = measure(cases.map(c => c.exportBoth));
  cases.forEach(({ editor }, i) => {
    console.log(JSON.stringify({ bundle: bundles[i], count, caret: caret[i], edit: edit[i], exportBoth: exportBoth[i] }));
    editor.destroy();
  });
}
