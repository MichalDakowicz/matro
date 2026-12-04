// Subtitle files picked while the server cannot be reached: kept on the device and sent once it can be.
import { subtitleFileProblem } from './names.ts';

export type SubtitleLabel = { name: string; language: string; kind: 'full' | 'forced' | 'sdh' };
export type SubtitleUpload = { key: string; itemId: string; uri: string; fileName: string; size: number; label: SubtitleLabel; queuedAt: number; error?: string; /** The negative id of the copy attached to the saved title meanwhile. */ localId?: number };
type Storage = { getItem(key: string): Promise<string | null>; setItem(key: string, value: string): Promise<unknown> };
type Deps = {
  storage: Storage; storageKey: string;
  /** Sends one upload; rejects with an error that may carry an HTTP `status`. */
  send(upload: SubtitleUpload): Promise<unknown>;
  /** The server took the upload; `result` is what `send` returned. */
  sent?(upload: SubtitleUpload, result: unknown): void | Promise<void>;
  /** The person discarded the upload. */
  dropped?(upload: SubtitleUpload): void | Promise<void>;
  /** Deletes the stored copy of the file. */
  forget(uri: string): void | Promise<void>;
  now?: () => number;
};

/** A refusal that retrying cannot fix; 401, 408, 429 and a lost connection are tried again later. */
export const permanentFailure = (error: unknown) => {
  const status = (error as { status?: number } | null)?.status;
  return typeof status === 'number' && status >= 400 && status < 500 && ![401, 408, 429].includes(status);
};

export function createSubtitleQueue({ storage, storageKey, send, sent, dropped, forget, now = Date.now }: Deps) {
  const listeners = new Set<() => void>();
  let turn: Promise<unknown> = Promise.resolve();
  const serial = <T>(task: () => Promise<T>): Promise<T> => { const next = turn.then(task, task); turn = next.catch(() => {}); return next; };
  const read = async (): Promise<SubtitleUpload[]> => {
    try { const rows = JSON.parse(await storage.getItem(storageKey) || '[]'); return Array.isArray(rows) ? rows : []; } catch { return []; }
  };
  const write = async (rows: SubtitleUpload[]) => { await storage.setItem(storageKey, JSON.stringify(rows)); listeners.forEach(listener => listener()); };
  const send1 = async (row: SubtitleUpload, rows: SubtitleUpload[]) => {
    let result: unknown;
    try { result = await send(row); } catch (error) {
      if (permanentFailure(error)) await write(rows.map(r => r.key === row.key ? { ...r, error: error instanceof Error ? error.message : 'Upload failed.' } : r));
      return false;
    }
    await write(rows.filter(r => r.key !== row.key));
    await forget(row.uri);
    try { await sent?.(row, result); } catch { /* The upload is done; the saved copy keeps its local track until the next library refresh. */ }
    return true;
  };
  return {
    list: read,
    onChange(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    /** Same file checks as the online upload. */
    enqueue: (upload: Omit<SubtitleUpload, 'key' | 'queuedAt' | 'error'>) => serial(async () => {
      const problem = subtitleFileProblem(upload.fileName, upload.size);
      if (problem) throw new Error(problem);
      const queuedAt = now();
      await write([...await read(), { ...upload, key: `${queuedAt}:${upload.itemId}:${upload.fileName}`, queuedAt }]);
    }),
    /** Tries every upload without a standing error, oldest first. Returns how many went through. */
    flush: () => serial(async () => {
      let sent = 0;
      for (const row of await read()) if (!row.error && await send1(row, await read())) sent++;
      return sent;
    }),
    retry: (key: string) => serial(async () => {
      const rows = (await read()).map(r => r.key === key ? { ...r, error: undefined } : r), row = rows.find(r => r.key === key);
      if (!row) return false;
      await write(rows);
      return send1(row, rows);
    }),
    discard: (key: string) => serial(async () => {
      const rows = await read(), row = rows.find(r => r.key === key);
      if (!row) return;
      await write(rows.filter(r => r.key !== key));
      await forget(row.uri);
      try { await dropped?.(row); } catch { /* Nothing more to undo. */ }
    }),
  };
}
