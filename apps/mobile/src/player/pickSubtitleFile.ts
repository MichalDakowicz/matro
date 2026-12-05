export async function pickSubtitleFile<T>({ pick, wasPlaying, active, onPicked, resume, onError }: {
  pick: () => Promise<{ canceled: true } | { canceled: false; result: T | null }>;
  wasPlaying: boolean;
  active: () => boolean;
  onPicked: (file: T) => void;
  resume: () => void;
  onError: () => void;
}) {
  let selected = false;
  try {
    const result = await pick();
    if (!result.canceled && result.result !== null && active()) {
      onPicked(result.result);
      selected = true;
    }
  } catch {
    if (active()) onError();
  } finally {
    if (!selected && wasPlaying && active()) resume();
  }
}
