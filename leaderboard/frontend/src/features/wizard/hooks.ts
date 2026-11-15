import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import {
  readPreviewResponse,
  responseMessage,
  type LaunchState,
  type PreparedRun,
  type RemotePreview,
  type RunConfig,
} from './model';

const UNAVAILABLE =
  'Local launcher unavailable. Start it below to enable Run in Terminal.';

/**
 * Asks the local launcher to prepare the script for the settings 200ms after they settle. A response is discarded when
 * a newer change replaced its request, so an obsolete preview never replaces the script for the current settings.
 */
export function usePreview(config: RunConfig, key: string, enabled: boolean) {
  const [remote, setRemote] = useState<RemotePreview | null>(null);
  const version = useRef(0);
  /** Drops the shown preview and any response still in flight. */
  const discard = useCallback(() => {
    version.current += 1;
    setRemote(null);
  }, []);
  useEffect(() => {
    if (!enabled) return;
    const requested = version.current,
      controller = new AbortController(),
      current = () =>
        !controller.signal.aborted && requested === version.current;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const response = await fetch('/api/preview', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(config),
            signal: AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(5000),
            ]),
          });
          const result: unknown = await response.json();
          if (!current()) return;
          if (!response.ok) {
            setRemote({
              kind: 'error',
              key,
              error: responseMessage(
                result,
                'error',
                'Unable to prepare this run.',
              ),
              unavailable: false,
            });
            return;
          }
          const preview = readPreviewResponse(result);
          setRemote(
            preview
              ? {
                  kind: 'ready',
                  key,
                  prepared: { ...config, script: preview.script },
                  canLaunch: preview.can_launch,
                }
              : { kind: 'error', key, error: UNAVAILABLE, unavailable: true },
          );
        } catch {
          // An unreachable launcher, a timeout or an unreadable answer all mean the launcher is unavailable.
          if (current())
            setRemote({
              kind: 'error',
              key,
              error: UNAVAILABLE,
              unavailable: true,
            });
        }
      })();
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [config, key, enabled]);
  return { remote: remote?.key === key ? remote : null, discard };
}

/** Opens the reviewed script in a new Terminal window. */
export function useLaunch() {
  const [launch, setLaunch] = useState<LaunchState>({ kind: 'idle' });
  const pending = useRef(false);
  const run = async (prepared: PreparedRun) => {
    pending.current = true;
    setLaunch({ kind: 'opening' });
    try {
      const response = await fetch('/api/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(prepared),
        signal: AbortSignal.timeout(25000),
      });
      const result: unknown = await response.json();
      setLaunch(
        response.ok
          ? {
              kind: 'opened',
              message: responseMessage(
                result,
                'message',
                'Opened your reviewed script in Terminal.',
              ),
            }
          : {
              kind: 'error',
              error: responseMessage(
                result,
                'error',
                'Could not open Terminal.',
              ),
            },
      );
    } catch (error: unknown) {
      // A dropped connection or timeout may come after Terminal opened, so the reader checks before retrying.
      const uncertain =
        error instanceof Error &&
        ['TypeError', 'TimeoutError'].includes(error.name);
      setLaunch({
        kind: 'error',
        error: uncertain
          ? 'Could not confirm launch. Check Terminal before retrying, or copy the script.'
          : error instanceof Error
            ? error.message
            : 'Could not open Terminal.',
      });
    } finally {
      pending.current = false;
    }
  };
  return {
    launch,
    run,
    /** Whether a launch is under way, read synchronously so a change cannot slip in before React renders. */
    isPending: () => pending.current,
    reset: () => setLaunch({ kind: 'idle' }),
  };
}

/** Copies the script, or selects it so the reader can copy it when the clipboard is unavailable. */
export function useCopy(script: string, target: RefObject<HTMLElement | null>) {
  const [copied, setCopied] = useState(false),
    [status, setStatus] = useState('');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(script);
      setCopied(true);
      setStatus('Script copied.');
    } catch {
      if (target.current) {
        const range = document.createRange();
        range.selectNodeContents(target.current);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      setStatus('Commands selected. Press Ctrl+C or ⌘C to copy.');
    }
  };
  const reset = () => {
    setStatus('');
    setCopied(false);
  };
  return { copied, status, copy, reset };
}
