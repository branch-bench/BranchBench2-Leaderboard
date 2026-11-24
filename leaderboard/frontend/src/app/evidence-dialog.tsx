import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Icon } from '../components/icon';
import { Parts } from '../components/meta';
import type { Evidence } from '../data/types';
import { macroEvidence } from '../features/macrobench/campaign';
import { microEvidence } from '../features/microbench/details';

/** What the dialog shows for one result: a title and subtitle, the record's body, and its raw JSON. */
export interface EvidenceView {
  readonly title: string;
  readonly subtitle: readonly string[];
  readonly source: string;
  readonly body: ReactNode;
}

/**
 * The full record of one result in a modal dialog. It opens at the top with Close focused, and closing returns focus
 * to the control that opened it.
 */
export function EvidenceDialog({
  evidence,
  onClose,
}: {
  evidence: Evidence | null;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null),
    body = useRef<HTMLDivElement>(null),
    close = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!evidence) return;
    const dialog = ref.current!,
      opener = document.getElementById(evidence.opener);
    opener?.setAttribute('aria-expanded', 'true');
    if (!dialog.open) dialog.showModal();
    body.current!.scrollTop = 0;
    close.current!.focus({ preventScroll: true });
    return () => opener?.removeAttribute('aria-expanded');
  }, [evidence]);
  const finish = () => {
    if (!evidence) return;
    const opener = document.getElementById(evidence.opener);
    onClose();
    opener?.focus();
  };
  const view =
    evidence &&
    (evidence.suite === 'macro'
      ? macroEvidence(evidence)
      : microEvidence(evidence));
  const record =
    evidence?.suite === 'macro' ? evidence.campaign : evidence?.record;
  return (
    <dialog
      ref={ref}
      id="run-dialog"
      className="dialog"
      aria-labelledby="run-title"
      aria-describedby="run-subtitle"
      onClose={finish}
      onClick={(event) => {
        if (event.target === ref.current) {
          const box = ref.current.getBoundingClientRect();
          if (
            event.clientX < box.left ||
            event.clientX > box.right ||
            event.clientY < box.top ||
            event.clientY > box.bottom
          )
            ref.current.close();
        }
      }}
    >
      <header className="dialog-head">
        <div className="dialog-title">
          <h2 id="run-title">{view?.title}</h2>
          <p id="run-subtitle">
            <Parts items={view?.subtitle ?? []} />
          </p>
        </div>
        <button
          ref={close}
          id="close-run"
          className="close"
          type="button"
          aria-label="Close details"
          onClick={() => ref.current?.close()}
        >
          <Icon kind="close" />
          Close
        </button>
      </header>
      <div
        ref={body}
        className="dialog-body"
        id="run-body"
        tabIndex={0}
        role="region"
        aria-label="Result details"
      >
        {view?.body}
      </div>
      <footer className="dialog-foot">
        <span>
          {record?.demo
            ? record.note
            : 'Recorded measurements and run provenance.'}
        </span>
        {view?.source && (
          <a
            className="link"
            id="run-source"
            href={view.source}
            target="_blank"
            rel="noopener"
          >
            Raw record JSON{' '}
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        )}
      </footer>
    </dialog>
  );
}
