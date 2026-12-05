import { useCallback, useEffect, useRef, useState } from 'react';
import { request, type Item, type Segment } from '../lib/server';
import { failure } from '../lib/network-errors';

export function useSeasonScan(base: string, item: Item, accountId: number, disabled: boolean, applyMarkers: (markers: Segment[]) => void) {
  const [scanning, setScanning] = useState(false), [status, setStatus] = useState('');
  const apply = useRef(applyMarkers), run = useRef<AbortController | null>(null);
  const scanningRequest = useRef(false);
  apply.current = applyMarkers;
  const compare = useCallback(async (force: boolean) => {
    if (disabled || item.kind !== 'show' || !run.current || scanningRequest.current) return;
    const signal = run.current.signal;
    scanningRequest.current = true;
    setScanning(true);
    setStatus('Comparing season episodes…');
    try {
      const { markers }: { markers: Segment[] } = await request(base, `/api/items/${encodeURIComponent(item.id)}/segments`, { method: 'POST', body: { force }, accountId, signal }, 600000);
      if (signal.aborted) return;
      apply.current(markers);
      setStatus(markers.some(marker => marker.source === 'automatic') ? 'Markers ready. Background scanning continues through your library.' : 'No reliable repeats found. Background scans will check full episodes for more matches.');
    } catch (error) {
      if (!signal.aborted) setStatus(`Detection unavailable: ${failure(error)}`);
    } finally {
      if (!signal.aborted) { scanningRequest.current = false; setScanning(false); }
    }
  }, [accountId, base, disabled, item.id, item.kind]);

  useEffect(() => {
    if (disabled) return;
    const controller = new AbortController();
    run.current = controller;
    scanningRequest.current = false;
    setScanning(false);
    setStatus('');
    const poll = async () => {
      if (scanningRequest.current) return;
      try {
        const update = await request(base, '/api/segments', { accountId, signal: controller.signal });
        if (!controller.signal.aborted && !scanningRequest.current) apply.current(update.markers[item.id] || []);
      } catch { /* Keep the last known markers. */ }
    };
    void compare(false);
    void poll();
    const timer = setInterval(poll, 5000);
    return () => { controller.abort(); run.current = null; clearInterval(timer); };
  }, [accountId, base, compare, disabled, item.id]);
  return !disabled && item.kind === 'show' ? { scanning, status, compare: () => void compare(true) } : null;
}
