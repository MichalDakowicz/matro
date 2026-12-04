// The host download client: its settings, the activity poll and everything sent to it.
import { useEffect, useRef, useState } from 'react';
import { RECONNECTING } from '../../../../packages/core/client/download-rules.js';
import { createBackoff, createCoalescer, forgetSent, isTemporary, markSent, seedFields, sendKey, type Config, type Job, type SeedAnswer, type SendBody, type SendResult, type Sent, type Transfer } from './download-state';
import { request } from './server';

export type { SeedAnswer };
const message = (error: unknown) => error instanceof Error ? error.message : 'Download request failed.';

export function useDownloads(base: string, playerUp: boolean) {
  const [config, setConfig] = useState<Config | null>(null), [jobs, setJobs] = useState<Job[]>([]), [transfers, setTransfers] = useState<Transfer[]>([]);
  const [listError, setListError] = useState(''), [reconnecting, setReconnecting] = useState(false);
  const [sent, setSent] = useState<Sent>(new Map()), [sending, setSending] = useState<ReadonlySet<string>>(new Set());
  const [asking, setAsking] = useState<{ answer: (value: SeedAnswer) => void } | null>(null);
  const configRef = useRef<Config | null>(null), backoff = useRef(createBackoff()), busy = useRef(new Set<string>()), session = useRef(0);
  const call = async (route: string, body?: unknown) => (await request(base, '/api/admin/downloads/' + route, body === undefined ? {} : { method: 'POST', body }, route === 'series-releases' ? 55000 : 20000)).result;
  const keep = (value: Config) => { configRef.current = value; setConfig(value); };

  const poll = async (superseded: () => boolean) => {
    // A request still in flight when the player opens belongs to the old session: its late answer is dropped.
    const id = session.current, stale = () => id !== session.current || superseded();
    try {
      if (!configRef.current) { const value = await call('config'); if (stale()) return; keep(value); }
      const [nextJobs, nextTransfers] = configRef.current?.server ? await Promise.all([call('jobs'), call('list')]) : [[], []];
      if (stale()) return;
      setJobs(nextJobs); setTransfers(nextTransfers); setListError(''); setReconnecting(false); backoff.current.reset();
    } catch (error) {
      if (stale()) return;
      const temporary = isTemporary(error);
      if (temporary) backoff.current.fail();
      else setTransfers([]);
      setReconnecting(temporary); setListError(temporary ? RECONNECTING : message(error));
    }
  };
  const latest = useRef(poll); latest.current = poll;
  const polls = useRef(createCoalescer(superseded => latest.current(superseded)));
  /** `force` is the Refresh button and every change made here: it skips the reconnect wait. */
  const refresh = async (force = false) => {
    if (force || !polls.current.busy() && backoff.current.due()) await polls.current.run();
  };
  useEffect(() => { configRef.current = null; setConfig(null); backoff.current.reset(); }, [base]);
  useEffect(() => {
    if (playerUp) return;
    void polls.current.run(); const timer = setInterval(() => void refresh(), 5000);
    return () => { session.current++; clearInterval(timer); };
  }, [base, playerUp]);

  const mark = (key: string, on: boolean) => {
    if (on) busy.current.add(key); else busy.current.delete(key);
    setSending(new Set(busy.current));
  };
  /** Null when it was already sent or the seeding question was cancelled. A remembered choice sends at once. */
  const send = async (body: SendBody): Promise<SendResult | null> => {
    const key = sendKey(body);
    if (busy.current.has(key) || sent.has(key)) return null;
    mark(key, true);
    try {
      const choice = await seedFields(async () => { const value = await call('config'); keep(value); return value; }, () => new Promise<SeedAnswer>(answer => setAsking({ answer })));
      setAsking(null);
      if (!choice) return null;
      const result: SendResult = await call('add', { target: 'server', ...body, ...choice });
      setSent(previous => markSent(previous, body, result));
      if ('seed' in choice && choice.rememberSeed && configRef.current) keep({ ...configRef.current, seeding: choice.seed });
      void refresh(true);
      return result;
    } finally { mark(key, false); }
  };
  const remove = async (hash: string) => {
    await call('remove', { target: 'server', hash });
    setSent(previous => forgetSent(previous, hash));
    setJobs(previous => previous.filter(job => job.hash !== hash)); setTransfers(previous => previous.filter(item => item.hash !== hash));
    void refresh(true);
  };
  const retry = async (id: string) => { await call('retry', { id }); await refresh(true); };
  const configure = async (values: { username: string; password: string; seeding: string }) => {
    keep(await call('configure', { target: 'server', ...values }));
    void refresh(true);
  };
  /** A season batch id is only good for the sheet that found it. */
  const forgetBatch = (id: string) => setSent(previous => forgetSent(previous, id));
  return { config, jobs, transfers, listError, reconnecting, sent, sending, asking, call, refresh, send, remove, retry, configure, forgetBatch };
}
export type Downloads = ReturnType<typeof useDownloads>;
