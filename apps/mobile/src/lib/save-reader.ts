/** Reads what each picked file holds (tracks, picture height) a few at a time, remembering successes and failures apart, so one bad file never costs the others. */
export class InfoReader<T> {
  readonly infos = new Map<string, T>();
  readonly failed = new Map<string, unknown>();
  private pending = new Map<string, Promise<void>>();
  private queue: (() => void)[] = [];
  private active = 0;
  private control = new AbortController();
  /** @param wanted a queued read for an id that is no longer wanted (unticked) is dropped before it starts. */
  private run: (id: string, signal: AbortSignal) => Promise<T>;
  private changed: () => void;
  private wanted: (id: string) => boolean;
  private limit: number;
  constructor(run: (id: string, signal: AbortSignal) => Promise<T>, changed: () => void, wanted: (id: string) => boolean = () => true, limit = 4) {
    this.run = run; this.changed = changed; this.wanted = wanted; this.limit = limit;
  }

  /** Resolves once every id is read or has failed (or was dropped by `stop`). `retry`: read again the ids that failed before. */
  read(ids: readonly string[], { retry = false }: { retry?: boolean } = {}): Promise<void> {
    const waits = ids.flatMap(id => {
      if (this.infos.has(id)) return [];
      if (retry && !this.pending.has(id) && this.failed.delete(id)) this.changed();
      if (this.failed.has(id)) return [];
      return [this.pending.get(id) ?? this.start(id)];
    });
    return Promise.all(waits).then(() => undefined);
  }

  /** How many of `ids` are read or failed. */
  settled(ids: readonly string[]) { return ids.filter(id => this.infos.has(id) || this.failed.has(id)).length; }

  /** Aborts the reads under way and drops the queued ones; a later `read` starts afresh and these ids stay unread, not failed. */
  stop() {
    this.control.abort();
    this.control = new AbortController();
    this.pending.clear();
    this.queue.splice(0).forEach(go => go());
  }

  private start(id: string) {
    const signal = this.control.signal;
    const release = () => { if (this.pending.get(id) === task) this.pending.delete(id); };
    const task: Promise<void> = new Promise<void>(resolve => {
      const go = () => {
        if (signal.aborted || !this.wanted(id)) { release(); return resolve(); }
        this.active++;
        this.run(id, signal).then(info => { if (!signal.aborted) this.infos.set(id, info); }, reason => { if (!signal.aborted) this.failed.set(id, reason); })
          .finally(() => { this.active--; release(); this.next(); resolve(); this.changed(); });
      };
      this.queue.push(go);
    });
    this.pending.set(id, task);
    this.next();
    return task;
  }

  private next() {
    while (this.active < this.limit && this.queue.length) this.queue.shift()!();
  }
}
