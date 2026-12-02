import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { TranslationPlan } from './plan';

const script = fileURLToPath(new URL('./plan.ts', import.meta.url));

function withRepo(run: (repo: ReturnType<typeof makeRepo>) => void) {
  const cwd = mkdtempSync(join(tmpdir(), 'docs-translation-'));
  try {
    run(makeRepo(cwd));
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
}

function makeRepo(cwd: string) {
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd,
      encoding: 'utf8',
    }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Translation test');
  git('config', 'user.email', 'translation@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  return {
    write(path: string, contents = path) {
      const file = join(cwd, 'content/docs', path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, contents);
    },
    move(from: string, to: string) {
      renameSync(
        join(cwd, 'content/docs', from),
        join(cwd, 'content/docs', to)
      );
    },
    commit(message: string) {
      git('add', '--', 'content/docs');
      git('commit', '-qm', message);
      return git('rev-parse', 'HEAD');
    },
    plan: (...refs: string[]) =>
      spawnSync(process.execPath, [script, ...refs], { cwd, encoding: 'utf8' }),
  };
}

test('plans only relevant changes and committed translation gaps', () =>
  withRepo(({ write, move, commit, plan }) => {
    for (const path of [
      'zh/tutorial/old page.mdx',
      'en/tutorial/old page.mdx',
      'zh/tutorial/update.mdx',
      'en/tutorial/update.mdx',
      'ja/tutorial/update.mdx',
      'zh/known gap.md',
      'ja/known gap.md',
      'zh/api/meta.json',
      'zh/meta.json',
      'en/meta.json',
      'ja/meta.json',
      'ja/locale-only.md',
    ])
      write(path);
    const base = commit('base');

    write('zh/tutorial/update.mdx', 'revised source');
    write('en/tutorial/update.mdx', 'revised English');
    commit('revise two languages');

    move('zh/tutorial/old page.mdx', 'zh/tutorial/new page.mdx');
    write('en/tutorial/new page.mdx');
    write('zh/meta.json', 'revised navigation');
    const head = commit('move page and update nav');

    write('en/known gap.md', 'not committed');
    write('zh/untracked.mdx');
    const result = plan(base, head);
    assert.equal(result.status, 0, result.stderr);
    const data = JSON.parse(result.stdout) as TranslationPlan;
    assert.equal(data.base, base);
    assert.equal(data.head, head);
    assert.deepEqual(
      data.candidates.map(({ source, targets }) => [
        source.replace('content/docs/zh/', ''),
        ...targets.map(({ status }) => status),
      ]),
      [
        ['known gap.md', 'missing', 'unchanged'],
        ['meta.json', 'unchanged', 'unchanged'],
        ['tutorial/new page.mdx', 'changed', 'missing'],
        ['tutorial/old page.mdx', 'orphaned', 'absent'],
        ['tutorial/update.mdx', 'changed', 'unchanged'],
      ]
    );
  }));

test('clean committed snapshots are no-ops and reversed ranges fail', () =>
  withRepo(({ write, commit, plan }) => {
    for (const lang of ['zh', 'en', 'ja']) write(`${lang}/index.mdx`);
    const base = commit('all languages present');
    const unchanged = plan(base);
    assert.equal(unchanged.status, 0, unchanged.stderr);
    assert.deepEqual(JSON.parse(unchanged.stdout).candidates, []);

    write('en/index.mdx', 'English-only edit');
    const head = commit('locale edit');
    const reversed = plan(head, base);
    assert.notEqual(reversed.status, 0);
    assert.match(reversed.stderr, /is not an ancestor/);
  }));
