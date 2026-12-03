// The numbers behind the storage meter. Saved sizes and free space are read, never changed.

type Saved<R> = { uri?: string; replacement?: R };
/** Bytes on the phone for these saves, counting a replacement being downloaded beside a save once (not when it reuses the same file). */
export const totalSavedBytes = <R extends Saved<R>>(records: R[], bytesOf: (record: R) => number) =>
  records.reduce((total, record) => total + bytesOf(record) + (record.replacement && record.replacement.uri !== record.uri ? bytesOf(record.replacement) : 0), 0);

/** How much of the space Matro could use is taken by saves: 0 to 1. */
export const meterFill = (saved: number, free: number) => saved + free > 0 ? Math.max(0, Math.min(1, saved / (saved + free))) : 0;
