import { execFileSync } from 'node:child_process';

const languages = ['en', 'ja'] as const;
const docs = 'content/docs';
const zh = `${docs}/zh/`;
const isPage = (path: string) => /\.mdx?$/.test(path);
const isDoc = (path: string) => isPage(path) || path.endsWith('/meta.json');

function git(...args: string[]) {
  return execFileSync('git', args, { encoding: 'utf8' });
}

function paths(output: string) {
  return output.split('\0').filter(isDoc);
}

function resolveCommit(ref: string) {
  return git(
    'rev-parse',
    '--verify',
    '--end-of-options',
    `${ref}^{commit}`
  ).trim();
}

function plan(baseRef: string, headRef: string) {
  const base = resolveCommit(baseRef);
  const head = resolveCommit(headRef);
  try {
    git('merge-base', '--is-ancestor', base, head);
  } catch (error) {
    if ((error as { status?: number }).status === 1) {
      throw new Error(`Translation base ${base} is not an ancestor of ${head}`);
    }
    throw error;
  }

  const current = new Set(
    paths(
      git('ls-tree', '-r', '--name-only', '--full-tree', '-z', head, '--', docs)
    )
  );
  const changed = new Set(
    paths(
      git('diff', '--name-only', '--no-renames', '-z', base, head, '--', docs)
    )
  );
  // Use zh paths from both snapshots, including deletions; unrelated locale-only
  // pages are not candidates.
  const sources = [...new Set([...current, ...changed])].filter((path) =>
    path.startsWith(zh)
  );

  const candidates = sources.sort().flatMap((source) => {
    const exists = current.has(source);
    const sourceChange = changed.has(source);
    const relative = source.slice(zh.length);
    const targets = languages.map((lang) => {
      const path = `${docs}/${lang}/${relative}`;
      const present = current.has(path);
      if (!exists)
        return { lang, path, status: present ? 'orphaned' : 'absent' };
      if (!present) return { lang, path, status: 'missing' };
      const status = changed.has(path) ? 'changed' : 'unchanged';
      return { lang, path, status };
    });

    const needsReview = exists
      ? sourceChange ||
        targets.some(
          ({ path, status }) =>
            status === 'missing' && (isPage(source) || changed.has(path))
        )
      : targets.some(({ status }) => status === 'orphaned');
    return needsReview
      ? [{ source, sourceChanged: sourceChange, targets }]
      : [];
  });

  return { base, head, candidates };
}

export type TranslationPlan = ReturnType<typeof plan>;

const [base, head = 'HEAD', ...extra] = process.argv.slice(2);
if (!base || extra.length) {
  console.error(
    'Usage: bun .agents/skills/translate-docs/scripts/plan.ts <base> [head]'
  );
  process.exitCode = 1;
} else {
  try {
    console.log(JSON.stringify(plan(base, head), null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
