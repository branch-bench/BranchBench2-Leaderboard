import { Icon } from './icon';
import { ExecutionModeInfo } from './mode-info';
import { Modes } from './modes';

export function ExecutionModeControl({
  simulation,
  otherModeAvailable = true,
  onChange,
}: {
  readonly simulation: boolean;
  readonly otherModeAvailable?: boolean;
  readonly onChange: (simulation: boolean) => void;
}) {
  const unavailable = otherModeAvailable
    ? undefined
    : simulation
      ? 'native'
      : 'simulation';
  return (
    <div className="execution-mode">
      <span className="execution-mode-label">
        Execution mode <ExecutionModeInfo />
      </span>
      <Modes
        label="Execution mode"
        variant="segmented"
        options={[
          [
            'simulation',
            <>
              <Icon kind="simulation" className="icon mode-icon" /> Simulation
              enabled{unavailable === 'simulation' ? ' (not run)' : ''}
            </>,
          ],
          [
            'native',
            unavailable === 'native' ? 'Native only (not run)' : 'Native only',
          ],
        ]}
        value={simulation ? 'simulation' : 'native'}
        disabled={unavailable}
        onChange={(mode) => onChange(mode === 'simulation')}
      />
    </div>
  );
}
