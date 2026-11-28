import {
  STATUS_LABELS,
  type MacroStatusKind,
  type StatusKind,
} from '../domain/status';

const STATUS_GLYPHS: Readonly<Record<StatusKind, readonly string[]>> = {
  verified: ['m3.5 8.5 3 3 6-7'],
  incomplete: [],
  unsupported: ['m3.8 12.2 8.4-8.4'],
  unranked: ['m5.2 8.3 2 2 3.6-4.4'],
  failed: ['m5.8 5.8 4.4 4.4m0-4.4-4.4 4.4'],
  timed_out: ['M8 4.8V8l2.2 1.6'],
  not_applicable: ['M5.2 8h5.6'],
};

/** One drawn mark per state, always shown beside its word: a check for correct, a ring with a glyph otherwise. */
export function StatusIcon({ kind }: { kind: StatusKind }) {
  return (
    <svg
      className="icon status-icon"
      viewBox="0 0 16 16"
      width={16}
      height={16}
      aria-hidden="true"
      focusable="false"
    >
      {kind !== 'verified' && <circle cx="8" cy="8" r="6" />}
      {kind === 'incomplete' && (
        <path className="status-fill" d="M8 2a6 6 0 0 1 0 12z" />
      )}
      {STATUS_GLYPHS[kind].map((path) => (
        <path key={path} d={path} />
      ))}
    </svg>
  );
}

export function StatusChip({
  kind,
  word = STATUS_LABELS[kind],
}: {
  kind: StatusKind;
  word?: string;
}) {
  return (
    <span className={`status-chip status-${kind}`}>
      <StatusIcon kind={kind} />
      <span className="status-word">{word}</span>
    </span>
  );
}

/** The mark of an outcome: a cross unless the result is correct. Its word always stands beside it. */
export function OutcomeMark({ passed = false }: { passed?: boolean }) {
  return (
    <span
      className={passed ? 'outcome-mark' : 'outcome-mark outcome-fail'}
      aria-hidden="true"
    >
      {passed ? '✓' : '✗'}
    </span>
  );
}

/** A result's outcome as its mark and its word: a check for correct, a cross for every unsuccessful state. */
export function OutcomeChip({
  kind,
  word = STATUS_LABELS[kind],
}: {
  kind: MacroStatusKind;
  word?: string;
}) {
  return (
    <span className={`status-chip status-${kind}`}>
      <OutcomeMark passed={kind === 'verified'} />
      <span className="status-word">{word}</span>
    </span>
  );
}

/** An unsuccessful outcome where a measured value would print: the cross, then the drawn status. */
export function OutcomeStatus({
  kind,
}: {
  kind: Exclude<MacroStatusKind, 'verified'>;
}) {
  return (
    <span className="rank-status">
      <OutcomeMark />
      <StatusChip kind={kind} />
    </span>
  );
}
