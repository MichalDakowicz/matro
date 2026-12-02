import { useEffect, useState } from 'react';
import { Paths } from 'expo-file-system';
import type { MatroUser } from '../../../../packages/core/client/server';
import { savedBytes, savedTitles, watchOffline } from '../lib/offline';
import { loadMobileQuality, loadServerHistory, removeServerFromHistory, saveMobileQuality } from '../lib/storage';
import { mobileQualityPreference, type MobileQuality } from '../lib/stream-choice';
import { totalSavedBytes } from '../lib/storage-meter';
import { savedServers } from '../lib/server-history';

/** What the Server page reads and keeps on this device: the storage meter (read-only), the mobile-data quality and the saved server list. */
export function useServerPage(base: string, user: MatroUser) {
  const [storage, setStorage] = useState({ saved: 0, free: 0 }), [quality, setQuality] = useState<MobileQuality>('auto'), [history, setHistory] = useState<string[]>([]);
  useEffect(() => {
    let run = 0;
    const refresh = () => {
      const current = ++run;
      void savedTitles(base, user).then(records => {
        const free = (() => { try { return Paths.availableDiskSpace; } catch { return 0; } })();
        if (current === run) setStorage({ saved: totalSavedBytes(records, savedBytes), free });
      }).catch(() => {});
    };
    refresh();
    const unsubscribe = watchOffline(refresh);
    return () => { run++; unsubscribe(); };
  }, [base, user.accountKey, user.id, user.username]);
  useEffect(() => { void loadMobileQuality().then(id => setQuality(mobileQualityPreference(id))); void loadServerHistory().then(setHistory); }, []);
  return {
    ...storage, quality, servers: savedServers(history, base),
    pickQuality: (id: MobileQuality) => { setQuality(id); void saveMobileQuality(id); },
    // Only the saved address goes. Titles saved on this phone belong to their server and account, not to this list.
    forget: (address: string) => { setHistory(list => list.filter(entry => entry !== address)); void removeServerFromHistory(address); },
  };
}
