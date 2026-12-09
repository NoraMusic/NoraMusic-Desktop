import { useEffect, useState } from 'react';
import { EMPTY_CLOUD_STATE } from '../../shared/cloud';
import { useCapabilities, useDesktopClient } from './DesktopContext';

export function useCloud() {
  const client = useDesktopClient();
  const available = useCapabilities().cloudSync;
  const [cloud, setCloud] = useState(EMPTY_CLOUD_STATE);
  useEffect(() => {
    if (!available) return;
    let live = true;
    let updated = false;
    const dispose = client.subscribe('cloud.changed', (state) => { updated = true; setCloud(state); });
    void client.cloud.read().then((result) => { if (live && !updated && result.ok) setCloud(result.data); });
    return () => { live = false; dispose(); };
  }, [client, available]);
  return cloud;
}
