// AbortSignal.any arrived in Safari 17.4. Older browsers combine signals by hand, so a missing
// method can't throw after a search has started and leave the Run button stuck.
export function anySignal(signals, native = AbortSignal.any) {
  if (typeof native === 'function') return native.call(AbortSignal, signals);
  const combined = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) {
      combined.abort(signal.reason);
      break;
    }
    signal.addEventListener('abort', () => combined.abort(signal.reason), { once: true, signal: combined.signal });
  }
  return combined.signal;
}
