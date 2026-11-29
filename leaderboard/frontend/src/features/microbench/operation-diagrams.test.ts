import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  OPERATION_DIAGRAM_META,
  OperationDagGlyph,
  OperationDagKey,
  OperationDiagram,
} from './operation-diagrams';
import { BRANCH_OPERATIONS } from './operations';

describe('microbench operation commit-DAG diagrams', () => {
  it('renders a distinct decorative commit-DAG silhouette for every branch operation', () => {
    const markups = BRANCH_OPERATIONS.map((operation) =>
      renderToStaticMarkup(createElement(OperationDagGlyph, { operation })),
    );
    expect(markups).toHaveLength(8);
    expect(new Set(markups).size).toBe(8);
    for (const html of markups) {
      expect(html).toContain('micro-dag-glyph');
      expect(html).toContain('aria-hidden="true"');
      expect(html).toContain('viewBox="0 0 116 40"');
    }
  });

  it('renders an accessible animated diagram with caption, description, and Replay for every branch operation', () => {
    for (const operation of BRANCH_OPERATIONS) {
      const html = renderToStaticMarkup(
        createElement(OperationDiagram, { operation }),
      );
      const meta = OPERATION_DIAGRAM_META[operation];
      expect(html).toContain(`data-operation="${operation}"`);
      expect(html).toContain(meta.caption);
      expect(html).toContain(`aria-label="${operation} operation diagram"`);
      expect(html).toContain(`<desc>${meta.alt}</desc>`);
      expect(html).toContain('>Replay<');
    }
  });

  it('renders the three-item commit-DAG key for the Overview operation strip', () => {
    const html = renderToStaticMarkup(createElement(OperationDagKey));
    expect(html).toContain('Main');
    expect(html).toContain('Side branch');
    expect(html).toContain('Operation');
  });
});
