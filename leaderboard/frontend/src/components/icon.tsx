const PATHS = {
  filters: ['M2 5h7m3 0h2M2 11h2m3 0h7', 'M9 3v4m-5 2v4'],
  chevron: ['M6 3.5L10.5 8 6 12.5'],
  caret: ['m4 6 4 4 4-4'],
  sortAsc: ['m4 10 4-4 4 4'],
  sortDesc: ['m4 6 4 4 4-4'],
  prev: ['m10 4-4 4 4 4'],
  next: ['m6 4 4 4-4 4'],
  close: ['m4 4 8 8m0-8-8 8'],
  search: ['M11.5 7a4.5 4.5 0 1 1-9 0a4.5 4.5 0 1 1 9 0', 'm10.5 10.5 3 3'],
  replay: ['M3 8a5 5 0 1 0 1.5-3.5', 'M3 2.5V5h2.5'],
  refresh: [
    'M2.3 6.5a5.8 5.8 0 0 1 9.7-2.7l1.3 1.4m0-3.2v3.2h-3.2',
    'M13.7 9.5a5.8 5.8 0 0 1-9.7 2.7l-1.3-1.4m0 3.2v-3.2h3.2',
  ],
  external: ['M9.5 3.5h3v3', 'M12.5 3.5 7 9', 'M11 9.5v3H3.5V5h3'],
  micro: ['M8.8 2L3.8 8.8h3.9l-.5 5.2l5-6.8H8.3L8.8 2Z'],
  macro: [
    'M4.5 5v6M4.5 8h4a2.5 2.5 0 0 0 2.5-2.5V5',
    'M4.5 3.5a1.75 1.75 0 1 0 0 3.5a1.75 1.75 0 1 0 0-3.5',
    'M4.5 9a1.75 1.75 0 1 0 0 3.5a1.75 1.75 0 1 0 0-3.5',
    'M11 3.5a1.75 1.75 0 1 0 0 3.5a1.75 1.75 0 1 0 0-3.5',
  ],
  simulation: [
    'M8 2.5 13.5 5.5 8 8.5 2.5 5.5Z',
    'M2.5 8.5 8 11.5 13.5 8.5',
    'M2.5 11.2 8 14.2 13.5 11.2',
  ],
} as const;

export function BrandLogo() {
  return (
    <>
      <svg viewBox="0 0 28 28" aria-hidden="true">
        <use href="#branchbench-mark" />
      </svg>
      <span>BranchBench2.</span>
    </>
  );
}

export function Icon({
  kind = 'chevron',
  className = 'icon',
}: {
  kind?: keyof typeof PATHS;
  className?: string;
}) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[kind].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
