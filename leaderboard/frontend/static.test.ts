import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const board = fileURLToPath(new URL('../', import.meta.url));
const read = (name: string) => readFileSync(join(board, name), 'utf8');
const css = read('styles.css');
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
    for (const file of ['index.html', 'run.html']) {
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
