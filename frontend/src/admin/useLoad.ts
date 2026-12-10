import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from './format';

export type Loadable<T> = { status: 'loading'; data?: T } | { status: 'ready'; data: T } | { status: 'error'; error: string; data?: T };

/** Runs `load` whenever `deps` change; keeps the previous data visible while reloading. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]): [Loadable<T>, () => void] {
  const [state, setState] = useState<Loadable<T>>({ status: 'loading' });
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });
  useEffect(() => {
    let live = true;
    setState((s) => ({ status: 'loading', data: s.data }));
    loadRef
      .current()
      .then((data) => live && setState({ status: 'ready', data }))
      .catch((err: unknown) => live && setState((s) => ({ status: 'error', error: errorMessage(err), data: s.data })));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return [state, reload];
}
