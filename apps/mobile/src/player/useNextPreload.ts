import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import { fetch } from 'expo/fetch';
import { reachedOutro } from '../../../../packages/core/client/watch-progress.js';
import { inspect, legacyServer, mediaHeaders, type Item, type Library, type Segment } from '../lib/server';
import { savedTitle } from '../lib/offline';
import { loadStreamSettings } from '../lib/stream-settings';
import { nextStreamPath } from './streamSource';

export function useNextPreload({ base, data, next, enabled, online, position, duration, markers, session }: {
  base: string; data: Library; next?: Item; enabled: boolean; online: boolean; position: number; duration: number; markers: Segment[]; session: string;
}) {
  const current = useRef({ data, next }), ready = useRef<string | null>(null);
  current.current = { data, next };
  const nextId = next?.id;
  const nearEnd = duration > 0 && (position >= Math.max(0, duration - 45) || reachedOutro(position, duration, markers));
  const eligible = enabled && online && nearEnd && !legacyServer(data);
  useEffect(() => {
    if (!eligible || !nextId) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45_000);
    const warm = async () => {
      try {
        const { data } = current.current;
        const [settings, saved] = await Promise.all([loadStreamSettings(), savedTitle(base, data.user, nextId).catch(() => undefined)]);
        if (controller.signal.aborted || saved) return;
        const info = await inspect(base, nextId, controller.signal);
        const latest = current.current;
        if (controller.signal.aborted || latest.next?.id !== nextId) return;
        const path = nextStreamPath(base, latest.next, info, latest.data, session, Platform.OS, settings);
        if (!path) return;
        const headers = await mediaHeaders(base);
        const response = await fetch(base + path, { headers, signal: controller.signal });
        if (response.ok && !controller.signal.aborted) ready.current = nextId;
      } catch { /* Playback can open the next title without a warm stream. */ }
      finally { clearTimeout(timer); controller.abort(); }
    };
    void warm();
    return () => { ready.current = null; clearTimeout(timer); controller.abort(); };
  }, [base, eligible, nextId, session]);
  return (id: string) => eligible && id === nextId && ready.current === id;
}
