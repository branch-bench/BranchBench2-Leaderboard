import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const board = fileURLToPath(new URL('../', import.meta.url));
const read = (name: string) => readFileSync(join(board, name), 'utf8');
const css = read('styles.css');
const architecture = read('architecture.html');
const tokens = Object.fromEntries(
  [
    ...(css.match(/:root \{([\s\S]*?)\n\}/)?.[1] ?? '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .matchAll(/(--[\w-]+):\s*([^;]+);/g),
  ].map(([, name, value]) => [name, value.trim()]),
);
const computed = (name: string): string =>
  (tokens[name] ?? '').replace(/var\((--[\w-]+)\)/g, (_, inner: string) =>
    computed(inner),
  );
const blankComments = (value: string) =>
  value.replace(/^\s*\/\/.*$|\/\*[\s\S]*?\*\//gm, (match) =>
    match.replace(/[^\n]/g, ' '),
  );

function authoredFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory()
      ? authoredFiles(path)
      : /\.tsx?$/.test(entry.name) && !/\.(test|spec)\.tsx?$/.test(entry.name)
        ? [path]
        : [];
  });
}

describe('design tokens and static presentation', () => {
  it('keeps authored colors in root tokens and browser chrome on the canvas color', () => {
    const literal =
      /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(|(?<![\w-])(?:white|black)(?![\w-])/gi;
    const offences: string[] = [];
    const report = (file: string, source: string, at: number, value: string) =>
      offences.push(
        `${file}:${source.slice(0, at).split('\n').length} uses ${value} outside a color token`,
      );
    expect(tokens['--canvas']).toBeDefined();
    const sheet = blankComments(css);
    for (const match of sheet.matchAll(literal)) {
      const open = sheet.lastIndexOf('{', match.index);
      const selector = sheet
        .slice(
          Math.max(
            sheet.lastIndexOf('}', open),
            sheet.lastIndexOf('{', open - 1),
          ) + 1,
          open,
        )
        .trim();
      if (selector !== ':root')
        report('styles.css', sheet, match.index, match[0]);
    }
    for (const file of authoredFiles(join(board, 'frontend/src'))) {
      const source = blankComments(readFileSync(file, 'utf8'));
      for (const match of source.matchAll(literal))
        report(file, source, match.index, match[0]);
    }
    for (const file of ['index.html', 'run.html', 'architecture.html']) {
      const markup = read(file);
      expect(
        markup.match(/<meta name="theme-color" content="([^"]+)">/)?.[1],
        file,
      ).toBe(computed('--canvas'));
      const source = markup.replace(
        /<meta name="theme-color"[^>]*>|<link rel="icon"[^>]*>/g,
        (match) => match.replace(/[^\n]/g, ' '),
      );
      for (const match of source.matchAll(literal))
        report(file, source, match.index, match[0]);
    }
    expect(offences).toEqual([]);
  });

  it('defines every custom property that the stylesheet reads without a fallback', () => {
    // An undefined property makes its declaration invalid, so the element silently loses that fill or border.
    const sheet = blankComments(css),
      defined = new Set(
        [...sheet.matchAll(/(--[\w-]+)\s*:/g)].map(([, name]) => name),
      );
    for (const file of authoredFiles(join(board, 'frontend/src')))
      for (const [, key, set] of blankComments(
        readFileSync(file, 'utf8'),
      ).matchAll(/['"](--[\w-]+)['"]\s*:|setProperty\(\s*['"](--[\w-]+)['"]/g))
        defined.add(key ?? set);
    const used = new Set(
      [...sheet.matchAll(/var\((--[\w-]+)\)/g)].map(([, name]) => name),
    );
    expect([...used].filter((name) => !defined.has(name))).toEqual([]);
  });

  it('preserves native table layout, pinned system cells, and readable status wrapping', () => {
    expect(css).not.toMatch(
      /\.(workflow-table|timetable|micro-matrix)\s*\{[^}]*display:\s*(block|grid|flex)/,
    );
    expect(css).not.toMatch(
      /\.(wf|done|score|ratio|system)-cell\s*(,[^{]*)?\{[^}]*display:\s*(flex|grid|block)/,
    );
    expect(css).toMatch(
      /\.micro-matrix tr:not\(\.micro-axis-row, \.micro-operation-row\) > th:first-child \{ position: sticky;/,
    );
    expect(css).not.toMatch(/data-label|attr\(data-label\)/);
    expect(css).toMatch(/\.status-chip \{[^}]*overflow-wrap: anywhere/);
    expect(css).not.toMatch(/\.status-chip[^{]*\{[^}]*word-break: break-all/);
  });

  it('keeps motion finite and preserves non-moving reduced-motion feedback', () => {
    expect(css).not.toMatch(/infinite|diagram-ring|diagram-box|diagram-settle/);
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{[^}]*\}\s*\.dialog\[open\] \{ animation: none;/,
    );
    expect(css).not.toMatch(
      /\*, \*::before, \*::after \{ (?:animation|transition): none/,
    );
  });
});

describe('architecture and hardware documentation', () => {
  it('names current repository, command, resource, and automation contracts', () => {
    expect(architecture).not.toMatch(
      /--preset=full|<sys>\s+<machine>|\bProject=BranchBench(?!Leaderboard)\b|\.phase-pill|run_verbs|validate_verbs\.py|role="tablist"|db-fork-engine/,
    );
    for (const text of [
      'Chronos',
      'python -m leaderboard.verbs',
      '--daplab-account-id &lt;account&gt;',
      '{project}-{owner}-{purpose}',
      'On-Demand t3a.xlarge',
      'GitHub serializes alpha workflow runs. Local CLI runs are not serialized with the workflow.',
    ])
      expect(architecture).toContain(text);
    for (const text of [
      'Stage 1',
      'Stage 2',
      'Paper microbenchmark',
      'Macrobenchmark lane',
      'Stage 4',
      'Stage 5',
      'aws_alpha.sh',
      'aws_worker.sh',
      'site.py',
      'BranchBench2-Leaderboard',
      'PreparedTarget',
      'SuiteRequest',
      'Adapters, connectors, metadata',
      'Alpha benchmark workflow',
      'Pin commit to main',
      'Controller runner',
      'Fresh EC2 worker',
      'Private S3 bucket',
      'Explicit work accounting',
    ])
      expect(architecture).toContain(text);
  });

  it('distinguishes the fixed production target from alpha and future fleet automation', () => {
    expect(architecture).toContain(
      'The planned launcher assigns one On-Demand <code>m7a.2xlarge</code> to each self-hosted database. Each worker has a dedicated 200 GiB <code>gp3</code> data volume.',
    );
    expect(architecture).toContain(
      'A future per-database map may override it. Different profiles must use separate hardware cohorts.',
    );
    expect(architecture).toContain(
      'low-cost smoke profile is fixed to <code>t3a.xlarge</code>. Not eligible for official production ranking.',
    );
    const readme = read('README.md');
    expect(readme).toContain(
      'All workers in one ranked cohort use this fixed profile.',
    );
    expect(readme).toContain("`project` tag and the operator's `billing-tag1`");
    expect(readme).toContain(
      'does not call a password manager or store AWS credentials',
    );
    expect(readme).toContain('The alpha phase is fixed to `us-east-1`');
    const requirements = read('requirements/README.md');
    expect(requirements).toContain(
      'one On-Demand `m7a.2xlarge` worker for each database system.',
    );
    expect(requirements).toContain('dedicated 200 GiB `gp3` data volume');
  });

  it('keeps labels within the smallest containing box in all four architecture diagrams', () => {
    const diagrams = [
      ...architecture.matchAll(/<svg\s+class="arch-svg"[\s\S]*?<\/svg>/g),
    ].map(([svg]) => svg);
    expect(diagrams).toHaveLength(4);
    const overflows: string[] = [];
    const decode = (text: string) =>
      text
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
          String.fromCodePoint(parseInt(hex, 16)),
        );
    for (const diagram of diagrams) {
      const boxes = [...diagram.matchAll(/<rect\b([^>]*)\/>/g)]
        .map(([, attributes]) => {
          const number = (key: string) =>
            Number(
              attributes.match(new RegExp(`\\b${key}="([^"]+)"`))?.[1] ?? NaN,
            );
          return {
            x: number('x'),
            y: number('y'),
            width: number('width'),
            height: number('height'),
          };
        })
        .filter((box) => Number.isFinite(box.x) && box.width < 1050);
      for (const [, attributes, raw] of diagram.matchAll(
        /<text\b([^>]*)>([\s\S]*?)<\/text>/g,
      )) {
        const x = Number(attributes.match(/\bx="([^"]+)"/)?.[1] ?? NaN);
        const y = Number(attributes.match(/\by="([^"]+)"/)?.[1] ?? NaN);
        const className = attributes.match(/\bclass="([^"]+)"/)?.[1] ?? '';
        const text = decode(raw.replace(/<[^>]+>/g, '').trim());
        const box = boxes
          .filter(
            (box) =>
              x >= box.x &&
              x <= box.x + box.width &&
              y >= box.y &&
              y <= box.y + box.height,
          )
          .sort((a, b) => a.width * a.height - b.width * b.height)[0];
        if (!box) continue;
        const charWidth = className.includes('mono')
          ? 6.4
          : className.includes('title')
            ? 6.8
            : className.includes('kicker')
              ? 7.2
              : 5.9;
        if (x - box.x + text.length * charWidth > box.width - 4)
          overflows.push(`"${text}" overflows its ${box.width}px box`);
      }
    }
    expect(overflows).toEqual([]);
  });
});
