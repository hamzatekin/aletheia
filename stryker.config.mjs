// Mutation testing (StrykerJS): `pnpm mutate`. Stryker makes small changes
// (mutants) to the code below and runs the unit tests against each one; a
// mutant that no test notices "survives" and points at a missing assertion.
// The scope is the pure logic, where a unit test can pin behavior down.
import { availableParallelism } from 'node:os';

export default {
  testRunner: 'vitest',
  // Stryker's default (cores - 1) is 17 workers on the 18-core Mac: every core busy and loud fans.
  // Six matches its performance cores; runs take longer but the machine stays usable.
  concurrency: Math.min(6, availableParallelism()),
  plugins: ['@stryker-mutator/vitest-runner'],
  mutate: [
    'src/model/*.ts',
    'src/commands/*.ts',
    'src/search/*.ts',
    'src/io/*.ts',
    'src/sync/wire.ts',
    'src/sync/outbox.ts',
    'src/sync/clock.ts',
    'src/sync/service.ts',
    'worker/sync.ts',
    'worker/capture.ts',
    'worker/pages.ts',
    'worker/feed.ts',
    'worker/mcp.ts',
    'src/app/pages.ts',
    'src/editor/markdown-doc.ts',
    '!**/*.test.ts',
    '!src/model/index.ts',
    '!src/commands/index.ts',
    '!src/io/index.ts',
    '!src/model/seed.ts',
    '!src/io/browser.ts',
    '!src/io/types.ts',
    '!src/model/operation.ts',
  ],
  reporters: ['clear-text', 'progress', 'html', 'json'],
  htmlReporter: { fileName: 'reports/mutation/index.html' },
  jsonReporter: { fileName: 'reports/mutation/mutation.json' },
  incremental: true,
  incrementalFile: 'reports/stryker-incremental.json',
  tempDirName: '.stryker-tmp',
  thresholds: { high: 90, low: 80, break: 85 },
};
