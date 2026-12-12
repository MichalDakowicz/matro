const transitionGrace = 900;

export function createPictureInPictureLifecycle(save: (leaving?: boolean) => void, pause: () => void) {
  let foreground = true, entering = false, floating = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const clear = () => { clearTimeout(timer); timer = undefined; };
  const stopInBackground = () => {
    save(false);
    pause();
  };
  const settle = () => {
    clear();
    timer = setTimeout(() => {
      timer = undefined;
      entering = false;
      if (!foreground && !floating) stopInBackground();
    }, transitionGrace);
  };

  return {
    isFloating: () => floating,
    appState(active: boolean, autoEnter: boolean) {
      foreground = active;
      if (active) { if (!entering) clear(); return; }
      if (floating) { save(false); return; }
      // AppState can arrive before the Android PiP callback, including on Home.
      if (entering || autoEnter) { save(false); settle(); }
      else stopInBackground();
    },
    request() { entering = true; settle(); },
    failed() { entering = false; clear(); if (!foreground && !floating) stopInBackground(); },
    started() { floating = true; entering = false; clear(); save(false); },
    stopped() {
      floating = false;
      entering = false;
      save(false);
      // A close stays in the background; expanding the window can foreground us next.
      if (!foreground) settle();
    },
    dispose: clear,
  };
}
