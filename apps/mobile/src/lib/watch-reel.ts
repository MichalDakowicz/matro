// What to watch's reels, the phone's version of the web drums (packages/browser-ui/watch-page.js). Kept free of React Native
// so node tests can read it. A reel is a loop of POSTERS posters rolling top-down through a one-poster window; offsets count
// posters, so poster k faces the window at offset k (mod POSTERS).
export const POSTERS = 6;
// The web's steady spin, a turn of six posters in 820 ms, in posters per millisecond.
export const SPEED = POSTERS / 820;
// The spin-up eases in on the house curve played backwards, which ends 3.75 times faster than its average.
export const UP = 700, UP_TURN = SPEED * UP / 3.75;
// The reels come to rest one after another with a beat between them; a lifted poster settles back before a re-roll spins.
export const STOPS = [1300, 1900, 2500] as const;
export const SETTLE = 380;
export const stopAt = (index: number) => STOPS[index] ?? STOPS[STOPS.length - 1] + 600 * (index - 2);

const mod = (a: number, n: number) => ((a % n) + n) % n;
export const facing = (at: number) => mod(Math.round(at), POSTERS);
/** How fast a reel turns `elapsed` ms into its spin-up (the web's quadratic estimate of the eased-in curve). */
export const upSpeed = (elapsed: number) => SPEED * Math.min(1, Math.max(0, elapsed / UP)) ** 2;

/**
 * Where a reel at `from`, turning at `speed`, comes to rest in `duration` ms. The pick goes on the poster opposite the window,
 * out of sight, so nothing changes in view; it rolls in over the top. The reel travels about as far as a full-speed spin easing
 * out on the house curve would, leaves at the speed it was turning (from rest it eases off gently) and settles with no snap.
 */
export function landing(from: number, speed: number, duration: number) {
  const target = mod(facing(from) + POSTERS / 2, POSTERS), ideal = SPEED * duration / 3.75;
  let distance = mod(target - from, POSTERS);
  while (distance < 1.5 || Math.abs(distance + POSTERS - ideal) < Math.abs(distance - ideal)) distance += POSTERS;
  const moving = speed > SPEED * .2, x1 = moving ? Math.min(.9, Math.max(.05, .75 * distance / (speed * duration))) : .45;
  return { target, to: from + distance, easing: [x1, moving ? .75 : 0, .15, 1] as const };
}
