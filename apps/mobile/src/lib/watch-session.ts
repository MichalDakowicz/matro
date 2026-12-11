// What to watch's request bookkeeping, kept free of React Native so node tests can read it. Every check is synchronous, so two
// taps in one frame, a Cancel racing the answer, or an answer arriving after the page was dismissed cannot both act.

/** What to watch is offered (the Library pill) and stays open (the page) only on a live server that has it on. */
export const whatToWatchAvailable = (data: { whatToWatchEnabled?: boolean } | null | undefined, offline: boolean) => !offline && !!data?.whatToWatchEnabled;

export function watchSession() {
  let open = false, run = 0, pending = 0, locked = false;
  return {
    get open() { return open; },
    get pending() { return pending; },
    /** The page opened: a fresh session that accepts one load. */
    begin() { open = true; pending = 0; locked = false; run++; },
    /** Dismissed: nothing pending applies and nothing new starts. False when it was already closed, so a second tap does nothing. */
    end() { if (!open) return false; open = false; pending = 0; locked = true; run++; return true; },
    /** A new request's id, or 0 while one is pending or still landing, or the page is closed. */
    start() { if (!open || locked) return 0; locked = true; pending = ++run; return pending; },
    /** The answer (or error) for `id` may be applied. It stops being pending first, so a Cancel arriving after cannot also act. */
    settle(id: number) { if (!open || !id || id !== pending) return false; pending = 0; return true; },
    /** Cancel the request `id` the button was showing. False when that request already answered or another replaced it. */
    cancel(id: number) { if (!open || !id || id !== pending) return false; pending = 0; run++; return true; },
    /** The answer is on screen and has landed: the next load may start. */
    landed() { if (open && !pending) locked = false; },
  };
}
