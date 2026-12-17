import { readFileSync, writeFileSync } from 'node:fs';

// A measured file boundary keeps the existing intra-shard order and shifts shared work off the slow half.
// Discovery is live: every new or renamed spec belongs to exactly one of the two contiguous sets.
const boundary = 'live-connection.spec.ts';
const [inventoryPath, shard, fileListPath, expectedPath] = process.argv.slice(2);
if (shard !== '1' && shard !== '2') throw new Error('Required browser shard must be 1 or 2.');

const all = JSON.parse(readFileSync(inventoryPath, 'utf8'));
if (all.errors?.length !== 0 || !Array.isArray(all.suites)) throw new Error('Browser discovery must finish without errors.');
const files = all.suites.map((suite) => suite.file);
if (files.some((file) => typeof file !== 'string' || !/^[-\w./]+\.spec\.(ts|js)$/.test(file))
    || new Set(files).size !== files.length) throw new Error('Invalid or repeated browser spec path.');

const split = files.indexOf(boundary) + 1;
if (split < 1 || split >= files.length) throw new Error('Measured browser boundary no longer produces two nonempty shards.');
const selected = shard === '1' ? all.suites.slice(0, split) : all.suites.slice(split);
const ids = [];
for (const file of selected) {
  const queue = [file];
  while (queue.length) {
    const suite = queue.pop();
    queue.push(...(suite.suites ?? []));
    for (const spec of suite.specs ?? []) for (const test of spec.tests ?? []) {
      ids.push(`${spec.id}:${test.projectName}`);
    }
  }
}
if (!ids.length || new Set(ids).size !== ids.length) throw new Error('Required browser shard discovery returned missing or duplicate test identities.');
writeFileSync(fileListPath, selected.map((file) => file.file).join('\n') + '\n');
writeFileSync(expectedPath, JSON.stringify(ids.sort()));
console.log(`Shard ${shard}: ${ids.length} tests in ${selected.length} files.`);
