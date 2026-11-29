/** One action at a time: a call made while another runs is dropped synchronously, before anything awaits. */
export function exclusive() {
  let running = false;
  return async (task: () => Promise<void>): Promise<boolean> => {
    if (running) return false;
    running = true;
    try { await task(); } finally { running = false; }
    return true;
  };
}
