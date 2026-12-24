// Subtitle files picked while the server cannot be reached: kept on the device and sent once it can be.
import { subtitleFileProblem } from './names.ts';

export type SubtitleLabel = { name: string; language: string; kind: 'full' | 'forced' | 'sdh' };
export type ServerSubtitle = { id: number; language: string; name: string; kind?: string };
export type SubtitleUpload = {
  key: string; accountId: number; itemId: string; uri: string; fileName: string; size: number; label: SubtitleLabel; queuedAt: number; error?: string;
  /** The file is still being copied; only an interrupted add leaves this behind. */
  preparing?: boolean;
  /** The temporary negative id this file is chosen by until the server gives it one. */
  local?: number;
  /** The server has the file; the saved title still has to swap in its track. */
  done?: { subtitle?: ServerSubtitle };
};
export type NewUpload = Pick<SubtitleUpload, 'accountId' | 'itemId' | 'fileName' | 'size' | 'label'>;
type Storage = { getItem(key: string): Promise<string | null>; setItem(key: string, value: string): Promise<unknown> };
type Deps = {
  storage: Storage; storageKey: string;
  /** Sends one upload; rejects with an error that may carry an HTTP `status`. */
  send(upload: SubtitleUpload, signal: AbortSignal): Promise<{ subtitle?: ServerSubtitle } | undefined>;
  /** Where the stored copy of an upload goes. */
  uriFor(key: string, fileName: string): string;
  /** True when the stored copy is there and whole. */
  intact(upload: SubtitleUpload): boolean | Promise<boolean>;
  /** Swaps the saved title's local track for the server's; runs again until it succeeds. */
  sent?(upload: SubtitleUpload, server?: ServerSubtitle): void | Promise<void>;
  /** Removes what an abandoned upload put on the saved title. */
  dropped?(upload: SubtitleUpload): void | Promise<void>;
  /** Deletes the stored copy of the file. */
  forget(uri: string): void | Promise<void>;
  /** The signed-in session; aborted when it ends or changes. */
  session?(): AbortSignal;
  now?: () => number;
  random?: () => number;
};

/** A refusal that retrying cannot fix; sign-in trouble, 408, 429, 5xx and a lost connection are tried again later. */
export const permanentFailure = (error: unknown) => {
  const { status, code } = (error ?? {}) as { status?: number; code?: string };
  return typeof status === 'number' && status >= 400 && status < 500 && ![401, 408, 429].includes(status) && code !== 'account-changed';
};

export function createSubtitleQueue({ storage, storageKey, send, uriFor, intact, sent, dropped, forget, session = () => new AbortController().signal, now = Date.now, random = Math.random }: Deps) {
  const listeners = new Set<() => void>();
  let turn: Promise<unknown> = Promise.resolve();
  const serial = <T>(task: () => Promise<T>): Promise<T> => { const next = turn.then(task, task); turn = next.catch(() => {}); return next; };
  // Only a missing key is an empty queue: treating a failed or damaged read as empty would overwrite what is waiting.
  const read = async (): Promise<SubtitleUpload[]> => {
    const raw = await storage.getItem(storageKey);
    if (raw === null) return [];
    const rows = JSON.parse(raw);
    if (!Array.isArray(rows)) throw new Error('The subtitle upload queue could not be read.');
    return rows;
  };
  const write = async (rows: SubtitleUpload[]) => { await storage.setItem(storageKey, JSON.stringify(rows)); listeners.forEach(listener => listener()); };
  const update = async (key: string, patch: Partial<SubtitleUpload>) => write((await read()).map(r => r.key === key ? { ...r, ...patch } : r));
  const remove = async (key: string) => write((await read()).filter(r => r.key !== key));
  const abandon = async (row: SubtitleUpload) => { await dropped?.(row); await forget(row.uri); await remove(row.key); };
  /** One step of one row. True when the server took the file in this call. */
  const advance = async (row: SubtitleUpload, signal: AbortSignal) => {
    if (row.preparing) {
      // Adds hold the turn until they finish, so this one was cut off.
      if (!await intact(row)) { await abandon(row); return false; }
      await update(row.key, { preparing: false });
    }
    let done = row.done, uploaded = false;
    if (!done) {
      if (signal.aborted) return false;
      try { done = { subtitle: (await send(row, signal))?.subtitle }; } catch (error) {
        if (!signal.aborted && permanentFailure(error)) await update(row.key, { error: error instanceof Error ? error.message : 'Upload failed.' });
        return false;
      }
      uploaded = true;
      await update(row.key, { done });
    }
    try { await sent?.(row, done.subtitle); } catch { return uploaded; }
    await forget(row.uri);
    await remove(row.key);
    return uploaded;
  };
  return {
    list: read,
    onChange(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    /** Same file checks as the online upload. The row is stored first, so an interrupted `prepare` is cleaned up later. */
    add: (upload: NewUpload, prepare: (row: SubtitleUpload) => Promise<Pick<SubtitleUpload, 'local'> | void>) => serial(async () => {
      const problem = subtitleFileProblem(upload.fileName, upload.size);
      if (problem) throw new Error(problem);
      const queuedAt = now(), key = `${queuedAt}-${Math.floor(random() * 1e9).toString(36)}`;
      const row: SubtitleUpload = { ...upload, key, uri: uriFor(key, upload.fileName), queuedAt, preparing: true };
      await write([...await read(), row]);
      try { const prepared = await prepare(row); await update(key, { ...prepared, preparing: false }); }
      catch (error) { await abandon(row).catch(() => {}); throw error; }
    }),
    /** Tries every upload without a standing error, oldest first. */
    flush: () => {
      const signal = session();
      return serial(async () => {
        let uploaded = 0;
        for (const { key } of await read()) {
          if (signal.aborted) break;
          const row = (await read()).find(r => r.key === key);
          if (row && !row.error && await advance(row, signal)) uploaded++;
        }
        return { sent: uploaded, waiting: (await read()).filter(r => !r.error).length };
      });
    },
    retry: (key: string) => {
      const signal = session();
      return serial(async () => {
        if (signal.aborted) return false;
        await update(key, { error: undefined });
        const row = (await read()).find(r => r.key === key);
        return row ? advance(row, signal) : false;
      });
    },
    discard: (key: string) => serial(async () => {
      const row = (await read()).find(r => r.key === key);
      if (row) await abandon(row);
    }),
  };
}
