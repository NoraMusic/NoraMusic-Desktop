import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { EMPTY_TOGETHER_STATE } from '../../shared/together';
import { useCapabilities, useDesktopClient } from './DesktopContext';

const TogetherContext = createContext(EMPTY_TOGETHER_STATE);

export function TogetherProvider({ children }: { children: ReactNode }) {
  const client = useDesktopClient();
  const available = useCapabilities().together;
  const [state, setState] = useState(EMPTY_TOGETHER_STATE);
  useEffect(() => {
    if (!available) return;
    let active = true;
    let changed = false;
    const stop = client.subscribe('together.changed', (next) => {
      changed = true;
      setState(next);
    });
    void client.together.read().then((result) => {
      if (active && !changed && result.ok) setState(result.data);
    });
    return () => { active = false; stop(); };
  }, [available, client]);
  return <TogetherContext.Provider value={available ? state : EMPTY_TOGETHER_STATE}>{children}</TogetherContext.Provider>;
}

export const useTogether = () => useContext(TogetherContext);
