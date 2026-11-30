import type { PublishedRecord } from '../data/types';
import { HOSTING, shortVersion } from '../domain/format';

/** The system's name over its version and hosting, as each timetable row prints it. */
export function SystemName({
  row,
  name = row.system,
}: {
  row: PublishedRecord;
  /** The printed name, when a row needs its machine to tell it from another run of the system. */
  name?: string;
}) {
  const hosting = HOSTING[row.hosted];
  const version = row.version ? shortVersion(row.version) : '';
  return (
    <>
      <span className="nm">{name}</span>{' '}
      <span className="meta">
        {version ? (
          <>
            v{version}
            <span className="mh">, {hosting?.toLowerCase()}</span>
          </>
        ) : (
          hosting
        )}
      </span>
    </>
  );
}

/** The ramp printed in a key, fastest first. */
export function Ramp() {
  return (
    <span className="ramp" aria-hidden="true">
      {[5, 4, 3, 2, 1].map((level) => (
        <i key={level} className={`h${level}`} />
      ))}
    </span>
  );
}
