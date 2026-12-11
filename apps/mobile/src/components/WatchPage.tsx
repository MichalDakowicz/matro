import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Easing, Modal, ScrollView, StyleSheet, Text, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { FocusPressable as Pressable, isAndroidTv } from './TvFocus';
import { curve, useReduceMotion } from './Motion';
import { IconButton, MediaArt, Pill, styles as t } from './Matro';
import { watchSession } from '../lib/watch-session';
import type { ArtProps } from './LibraryParts';
import { suggestionsSuperseded } from '../lib/mnemo';
import { request, type DiscoverPick, type Library, type OwnedPick, type WatchSuggestions } from '../lib/server';
import { failure as failureText } from '../lib/network-errors';
import { POSTERS, SETTLE, SPEED, UP, UP_TURN, landing, stopAt, upSpeed } from '../lib/watch-reel';
import { metadataFor, titleKey } from '../../../../packages/core/client/library';
import { colors, fonts, radius, themed } from '../theme';

const SEEN_LIMIT = 200, GHOSTS = 3;
// The house curve played backwards: it leaves rest gently and ends at speed, so a reel can spin up into its steady turn.
const curveIn = Easing.bezier(.85, 0, .8, .25);
const ease = (value: Animated.Value, toValue: number, duration: number, delay = 0) => Animated.timing(value, { toValue, duration, delay, easing: curve, useNativeDriver: true, isInteraction: false });
const ago = (iso: string) => {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return !Number.isFinite(minutes) ? '' : minutes < 2 ? 'just now' : minutes < 60 ? `${minutes} minutes ago` : minutes < 120 ? 'an hour ago' : minutes < 2880 ? `${Math.round(minutes / 60)} hours ago` : 'a while ago';
};
type Art = { path?: string; artKey: string; title?: string };
type Owned = { pick: OwnedPick; cover: Art };

/**
 * What a view shows changes by fading out and back in; a newer change during the fade wins. The outgoing content can no longer
 * be touched, read by TalkBack or reached with the D-pad: `children` as a function gets `live` to drop its focus.
 */
function Swap({ id, style, children }: { id: string; style?: StyleProp<ViewStyle>; children: ReactNode | ((live: boolean) => ReactNode) }) {
  const [held, setHeld] = useState({ id, children }), opacity = useRef(new Animated.Value(1)).current, latest = useRef({ id, children });
  latest.current = { id, children };
  useEffect(() => {
    if (id === held.id) { ease(opacity, 1, 380).start(); return; }
    const bring = () => { setHeld(latest.current); opacity.setValue(0); ease(opacity, 1, 380).start(); };
    if (!held.id) { bring(); return; }
    ease(opacity, 0, 260).start(({ finished }) => { if (finished) bring(); });
  }, [id, held.id]);
  const live = id === held.id, shown = live ? children : held.children;
  return <Animated.View pointerEvents={live ? 'box-none' : 'none'} importantForAccessibility={live ? 'auto' : 'no-hide-descendants'} accessibilityElementsHidden={!live} style={[style, { opacity }]}>{typeof shown === 'function' ? shown(live) : shown}</Animated.View>;
}

type SlotHandle = { spin(wait?: number): void; land(cover: Art, duration: number): Promise<boolean>; stop(): void };
type SlotProps = ArtProps & { pool: Art[]; width: number; reduce: boolean; ghost: boolean; shown: Owned | null; leaving: boolean; onGone: () => void; index: number; disabled: boolean; onPress: () => void };

/**
 * One pick: a reel of library posters rolling top-down through a poster-sized window, shaded at the top and bottom like a drum.
 * It spins up from wherever it is and comes to rest on the pick at the speed it was turning, with no snap and no bounce. Then
 * the pick lifts off as a flat poster and its glass bar (title, year, why) eases out beside it. With reduce motion there is no
 * reel at all, only the flat poster fading in.
 */
const Slot = forwardRef<SlotHandle, SlotProps>(function Slot({ pool, width, reduce, ghost, shown, leaving, onGone, index, disabled, onPress, ...art }, ref) {
  const height = width * 1.5, step = height + 8;
  const [faces, setFaces] = useState(() => Array.from({ length: POSTERS }, (_, i) => pool[(Math.floor(Math.random() * Math.max(1, pool.length)) + i) % Math.max(1, pool.length)] ?? { artKey: `reel-${index}-${i}` }));
  const appear = useRef(new Animated.Value(0)).current, offset = useRef(new Animated.Value(0)).current, lift = useRef(new Animated.Value(0)).current, bar = useRef(new Animated.Value(0)).current;
  // What the reel is doing, for its speed when a landing takes over. Where it is comes from the native side.
  const motion = useRef<{ kind: 'up' | 'loop' | 'land'; start: number; anim: Animated.CompositeAnimation } | null>(null);
  // Each command, a stop and unmounting move this on, so a position read for an older command changes nothing.
  const gen = useRef(0), alive = useRef(true);
  const speed = () => motion.current?.kind === 'loop' ? SPEED : motion.current?.kind === 'up' ? upSpeed(Date.now() - motion.current.start) : 0;
  function hold(then: (at: number, v: number) => void, lost?: () => void) {
    const mine = ++gen.current, v = speed(), anim = motion.current?.anim;
    motion.current = null; anim?.stop();
    offset.stopAnimation(at => { if (mine === gen.current && alive.current) then(at, v); else lost?.(); });
  }
  const run = (kind: 'up' | 'loop' | 'land', from: number, to: number, duration: number, easing: (p: number) => number, delay = 0) => {
    offset.setValue(from);
    const anim = kind === 'loop'
      ? Animated.loop(Animated.timing(offset, { toValue: to, duration, easing, useNativeDriver: true, isInteraction: false }))
      : Animated.timing(offset, { toValue: to, duration, delay, easing, useNativeDriver: true, isInteraction: false });
    motion.current = { kind, start: Date.now() + delay, anim };
    return anim;
  };
  const dress = (poster: number, cover: Art) => setFaces(list => list.map((face, i) => i === poster ? cover : face));
  const handle: SlotHandle = {
    spin(wait = 0) {
      if (reduce || motion.current?.kind === 'up' || motion.current?.kind === 'loop') return;
      hold(at => {
        const from = at + UP_TURN, up = run('up', at, from, UP, curveIn, wait);
        up.start(({ finished }) => { if (finished && motion.current?.anim === up) run('loop', from, from + POSTERS, POSTERS / SPEED, Easing.linear).start(); });
      });
    },
    land(cover, duration) {
      if (reduce) return Promise.resolve(true);
      return new Promise(done => hold((at, v) => {
        const { target, to, easing } = landing(at, v, duration);
        dress(target, cover);
        const anim = run('land', at, to, duration, Easing.bezier(...easing));
        anim.start(({ finished }) => { if (motion.current?.anim === anim) motion.current = null; done(finished); });
      }, () => done(false)));
    },
    stop() { gen.current++; const anim = motion.current?.anim; motion.current = null; anim?.stop(); offset.stopAnimation(); },
  };
  useImperativeHandle(ref, () => handle);
  useEffect(() => {
    if (ghost) handle.spin();
    return () => { alive.current = false; handle.stop(); appear.stopAnimation(); lift.stopAnimation(); bar.stopAnimation(); };
  }, []);
  // Reduce motion turned on mid-spin: the reel stops and goes.
  useEffect(() => { if (reduce) handle.stop(); }, [reduce]);
  // A re-roll with fewer picks: the spare reel fades away where it stands (and comes back if a later answer needs it).
  useEffect(() => { if (leaving) ease(appear, 0, 380).start(({ finished }) => { if (finished) onGone(); }); else ease(appear, 1, 380).start(); }, [leaving]);
  // The bar keeps its last words while the reel turns; the new ones go in once it has gone.
  const [words, setWords] = useState(shown);
  useEffect(() => {
    if (shown) { setWords(shown); Animated.parallel([ease(lift, 1, 450), ease(bar, 1, 700, 80)]).start(); }
    else Animated.parallel([ease(lift, 0, SETTLE), ease(bar, 0, SETTLE)]).start();
  }, [shown]);

  const turn = Animated.multiply(Animated.modulo(offset, POSTERS), step);
  const label = words ? `Open ${words.pick.title}${words.pick.year ? `, ${words.pick.year}` : ''}. ${words.pick.reason}` : 'Picking';
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} focusable={!disabled} onPress={onPress} style={s.slot}>
    <Animated.View style={{ width, height, opacity: appear }}>
      <View style={[s.window, { width, height }]}>
        {/* POSTERS + 1 faces: the last repeats the first, so the loop wraps without a seam. Face i sits i steps above the window. */}
        {!reduce && <Animated.View style={{ position: 'absolute', left: 0, width, top: -POSTERS * step, height: (POSTERS + 1) * step, transform: [{ translateY: turn }] }}>
          {Array.from({ length: POSTERS + 1 }, (_, i) => <MediaArt key={i} {...art} {...faces[i % POSTERS]} small style={[s.face, { width, height, top: (POSTERS - i) * step }]} />)}
        </Animated.View>}
        {!reduce && <LinearGradient pointerEvents="none" colors={[colors.fade, colors.clear, colors.clear, colors.fade]} locations={[0, .3, .7, 1]} style={StyleSheet.absoluteFill} />}
      </View>
      {/* The pick lifts off the reel as a flat poster at its true shape. */}
      {words && <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, s.flat, { opacity: lift, transform: reduce ? [] : [{ translateY: Animated.multiply(lift, -4) }, { scale: Animated.add(1, Animated.multiply(lift, .03)) }] }]}>
        <MediaArt {...art} {...words.cover} sheen small style={StyleSheet.absoluteFill} />
      </Animated.View>}
    </Animated.View>
    <Animated.View style={[s.bar, { opacity: bar, transform: reduce ? [] : [{ translateX: Animated.multiply(Animated.add(bar, -1), 14) }] }]}>
      {words && <>
        <Text style={s.barTitle} numberOfLines={2}>{words.pick.title}{words.pick.year ? <Text style={s.year}>  {words.pick.year}</Text> : null}</Text>
        <Text style={s.why} numberOfLines={5}>{words.pick.reason}</Text>
      </>}
    </Animated.View>
  </Pressable>;
});

/**
 * "What to watch" as a page with no header: the reels are the page. The server picks a few titles from the library and a couple
 * it does not have yet; the phone's version of the web drums stacks the picks top to bottom, each a reel that rolls through your
 * posters and comes to rest on its pick, one after another. "Not in your library yet" rises from the bottom once they have
 * landed. Android Back closes it. Everything that comes, goes or moves eases on the house curve; with reduce motion it only fades.
 */
export function WatchPage({ visible, onClose, data, onOpen, onSearch, onRequest, ...art }: ArtProps & {
  visible: boolean; /** `back`: closed with Back or the close button, so focus goes back to where it was opened. */ onClose: (back: boolean) => void; data: Library; onOpen: (itemId: string) => void;
  /** Offered only where the account can do it (head account with downloads, or a viewer with movie requests). */
  onSearch?: (pick: DiscoverPick) => void; onRequest?: (pick: DiscoverPick) => void;
}) {
  const insets = useSafeAreaInsets(), { width: screen } = useWindowDimensions(), reduce = useReduceMotion();
  const posterWidth = Math.round(Math.min(isAndroidTv ? 120 : 116, (screen - 36) * .3));
  const [mounted, setMounted] = useState(visible), [leaving, setLeaving] = useState(false), [pendingId, setPendingId] = useState(0);
  const [shown, setShown] = useState<WatchSuggestions | null>(null), [notice, setNotice] = useState(''), [failure, setFailure] = useState<{ message: string; stopped: boolean } | null>(null);
  const [status, setStatus] = useState(''), [slow, setSlow] = useState(false), [landingNow, setLandingNow] = useState(false);
  // `count` reels are on screen; the first `live` hold picks, any after them are fading away.
  const [machine, setMachine] = useState({ key: 0, count: 0, live: 0, ghost: false }), [landed, setLanded] = useState<(Owned | null)[]>([]), [wash, setWash] = useState('');
  const [plan, setPlan] = useState<{ token: number; picks: Owned[]; animate: boolean } | null>(null);
  const session = useRef(watchSession()).current, painted = useRef(0), controller = useRef<AbortController | null>(null), seen = useRef(new Set<string>());
  const current = useRef<WatchSuggestions | null>(null), before = useRef<WatchSuggestions | null>(null), slots = useRef<(SlotHandle | null)[]>([]);
  const waitTimer = useRef<ReturnType<typeof setTimeout>>(undefined), focusTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const page = useRef(new Animated.Value(0)).current, cards = useRef(new Animated.Value(1)).current, more = useRef(new Animated.Value(0)).current;
  const pool = useRef<Art[]>([]), entry = useRef<View>(null);
  // Read when an answer is applied, not when its request started: reduce motion may have been turned on in between.
  const reduced = useRef(reduce); reduced.current = reduce;

  const covered = (result: WatchSuggestions) => result.picks.flatMap(pick => {
    const item = data.items.find(entry => entry.id === pick.itemId);
    return item ? [{ pick, cover: { path: metadataFor(data, item).poster, artKey: titleKey(item), title: pick.title } }] : [];
  });
  const statusFor = (result: WatchSuggestions) => result.source === 'fallback' ? 'Picked by simple rules this time. The suggestion model was not available.' : result.cached && result.generatedAt ? `Prepared ${ago(result.generatedAt)}.` : '';
  const ready = (picks: Owned[]) => {
    session.landed(); setLandingNow(false);
    if (picks.length) AccessibilityInfo.announceForAccessibility(`Picked ${picks.map(entry => entry.pick.title).join(', ')}.`);
  };

  // Waiting with nothing on screen: the reels spin on random posters until an answer arrives, so the page has its shape first.
  function ghosts() {
    painted.current++;
    setLanded([]); setPlan(null); setWash('');
    const count = reduced.current ? 0 : GHOSTS;
    setMachine(old => ({ key: old.key + 1, count, live: count, ghost: count > 0 }));
  }
  function show(result: WatchSuggestions, { animate = false, notice: said = '' } = {}) {
    clearTimeout(waitTimer.current); setSlow(false);
    current.current = result;
    for (const pick of [...result.picks, ...result.discover]) seen.current.add(pick.key);
    const picks = covered(result), token = ++painted.current, moving = animate && !reduced.current;
    setShown(result); setNotice(said); setFailure(null); setStatus(statusFor(result));
    ease(cards, 1, 350).start();
    // Reels already on the page turn on from where they are and land; any more come in at rest, any fewer fade away.
    setMachine(old => ({ ...old, count: Math.max(old.count, picks.length), live: picks.length, ghost: false }));
    setLandingNow(moving);
    setPlan({ token, picks, animate: moving });
    if (!moving) { setLanded(picks); setWash(picks[0]?.cover.path || ''); ease(more, 1, 500).start(); ready(picks); }
  }
  // After the render that put the reels in place: each comes to rest in turn, then "Not in your library yet" rises.
  useEffect(() => {
    if (!plan?.animate) return;
    const { token, picks } = plan;
    const landings = picks.map((entry, index) => (slots.current[index]?.land(entry.cover, stopAt(index)) ?? Promise.resolve(true)).then(finished => {
      if (!finished || token !== painted.current) return;
      setLanded(list => { const next = [...list]; next[index] = entry; return next; });
      if (index === 0) setWash(entry.cover.path || '');
    }));
    void Promise.all(landings).then(() => {
      if (token !== painted.current) return;
      ease(more, 1, 800, 250).start(() => { if (token === painted.current) ready(picks); });
    });
  }, [plan]);

  function unavailable(message: string, stopped: boolean) {
    clearTimeout(waitTimer.current);
    const token = ++painted.current;
    setSlow(false); setShown(null); setPlan(null); setLanded([]); setWash(''); setNotice(''); setStatus('');
    setFailure({ message, stopped });
    ready([]);
    // Spinning reels fade away where they stand rather than cut out.
    ease(cards, 0, 350).start(() => { if (token !== painted.current) return; setMachine(old => ({ key: old.key + 1, count: 0, live: 0, ghost: false })); cards.setValue(1); });
  }
  // reset: Start over. Nothing is excluded, and what was seen is forgotten only once the fresh run answers, so a failed one can be tried again.
  async function load(another: boolean, reset = false) {
    // One at a time: refused while a request is out or its answer is still landing, and once the page is dismissed.
    const id = session.start(); if (!id) return;
    const previous = current.current;
    before.current = previous; setPendingId(id);
    controller.current?.abort(); controller.current = new AbortController();
    const { signal } = controller.current;
    setFailure(null); setNotice('');
    // The reels are the wait: picks on screen settle back and spin up again from where they are, and the suggestions slide away.
    if (previous) {
      painted.current++;
      setPlan(null); setLanded(list => list.map(() => null));
      ease(more, 0, 450).start();
      // With reduce motion nothing turns: the picks fade out while it thinks and back in with the answer.
      if (reduced.current) ease(cards, 0, 350).start();
      slots.current.forEach(slot => slot?.spin(SETTLE));
    } else ghosts();
    setStatus(another ? 'Thinking of something else…' : 'Looking through your library…'); setSlow(false);
    clearTimeout(waitTimer.current);
    waitTimer.current = setTimeout(() => { if (session.pending === id) setSlow(true); }, another ? 0 : 250);
    try {
      const body = another ? { another: true, exclude: reset ? [] : [...seen.current].slice(-SEEN_LIMIT) } : {};
      const result: WatchSuggestions = await request(art.base, '/api/what-to-watch', { method: 'POST', body, signal, accountId: data.user.id }, 35000);
      if (!session.settle(id)) return;
      setPendingId(0);
      if (reset) seen.current = new Set();
      show(result, { animate: true });
    } catch (error) {
      if (!session.settle(id)) return;
      setPendingId(0);
      // A newer request from this account replaced ours: its answer is the cache now, so say nothing over the old picks.
      const superseded = suggestionsSuperseded(error), stopped = signal.aborted || superseded;
      if (previous) { show(previous, { animate: true, notice: stopped ? '' : failureText(error, 'Could not get suggestions.') }); return; }
      unavailable(superseded ? 'Suggestions were updated elsewhere.' : stopped ? 'Stopped. Nothing was changed.' : failureText(error, 'Could not get suggestions.'), stopped);
    }
  }
  // Cancel ends the request it was shown for: its late answer or error is ignored, and what was on screen before comes back.
  function cancel(id: number) {
    if (!session.cancel(id)) return;
    setPendingId(0); controller.current?.abort();
    if (before.current) show(before.current, { animate: true }); else unavailable('Stopped. Nothing was changed.', true);
  }

  // Everything that could still act on this visit stops at once: requests, landings, timers and the reels.
  function teardown() {
    painted.current++; controller.current?.abort(); clearTimeout(waitTimer.current); clearTimeout(focusTimer.current);
    slots.current.forEach(slot => slot?.stop());
    setLeaving(true); setPendingId(0);
  }
  // The one way out (Back, the close button, a pick, a suggestion). A second tap during the fade does nothing.
  function dismiss(back: boolean, then?: () => void) {
    if (!session.end()) return;
    teardown(); onClose(back); then?.();
  }
  useEffect(() => {
    if (!visible) {
      if (session.end()) teardown();
      // The page fades away over whatever comes next.
      ease(page, 0, 420).start(({ finished }) => { if (finished) setMounted(false); });
      return;
    }
    const seenKeys = new Set<string>();
    pool.current = data.items.flatMap(item => { const key = titleKey(item), path = metadataFor(data, item).poster; if (!path || seenKeys.has(key)) return []; seenKeys.add(key); return [{ path, artKey: key }]; });
    seen.current = new Set(); current.current = null; before.current = null;
    setShown(null); setFailure(null); setNotice(''); setLeaving(false); more.setValue(0); cards.setValue(1);
    session.begin();
    setMounted(true); ease(page, 1, 360).start();
    // TalkBack starts on the close button, a stable place above the reels.
    focusTimer.current = setTimeout(() => { if (entry.current) AccessibilityInfo.sendAccessibilityEvent(entry.current, 'focus'); }, 120);
    void load(false);
  }, [visible]);
  useEffect(() => () => { session.end(); teardown(); page.stopAnimation(); cards.stopAnimation(); more.stopAnimation(); }, []);
  // Reduce motion turned on mid-landing: show what is there, flat and at rest. Mid-request, the answer reads it when it comes.
  useEffect(() => { if (reduce && session.open && current.current && !session.pending) show(current.current); }, [reduce]);

  const discover = shown?.discover ?? [], empty = !!shown && !covered(shown).length && !discover.length;
  const search = shown?.canSearchDownloads ? onSearch : undefined, ask = !search && shown?.canRequest ? onRequest : undefined;
  const busy = !!pendingId || landingNow || leaving;
  const message = failure?.message || (empty ? (seen.current.size > 1 ? 'That is everything I would suggest right now.' : 'Nothing to suggest yet. Watch or add a few titles and suggestions will show up here.') : '');
  const action = leaving ? '' : pendingId ? 'cancel' : failure ? 'retry' : empty ? (seen.current.size > 1 ? 'again' : '') : shown ? 'another' : '';
  const actions = { cancel: ['Cancel', () => cancel(pendingId)], retry: ['Try again', () => void load(false)], again: ['Start over', () => void load(true, true)], another: ['Re-roll', () => void load(true)] } as const;

  if (!mounted) return null;
  return <Modal transparent visible animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={() => dismiss(true)}>
    <Animated.View accessibilityViewIsModal pointerEvents={leaving ? 'none' : 'auto'} importantForAccessibility={leaving ? 'no-hide-descendants' : 'auto'} style={[s.page, { opacity: page }]}>
      {/* The pick's colour washes the page, faintly: a tiny decode of its poster, blurred and stretched over the page. */}
      <Swap id={wash || 'none'} style={StyleSheet.absoluteFill}>
        {wash ? <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <View style={[s.washBox, { transform: [{ scale: Math.max(screen, 400) / 24 }] }]}><MediaArt {...art} path={wash} artKey="wash" quiet small blur={2} style={StyleSheet.absoluteFill} /></View>
          <LinearGradient colors={[colors.clear, colors.ground]} locations={[0, .85]} style={StyleSheet.absoluteFill} />
        </View> : null}
      </Swap>
      <ScrollView contentContainerStyle={{ paddingTop: insets.top + 10, paddingBottom: insets.bottom + 28, paddingHorizontal: 18 }} showsVerticalScrollIndicator={false}>
        <View style={s.head}>
          <IconButton ref={entry} name="back" label="Close What to watch" preferredFocus={isAndroidTv} onPress={() => dismiss(true)} />
          <View accessibilityLiveRegion="polite" style={{ flex: 1, gap: 2 }}>
            <Swap id={status || 'none'}><Text style={t.muted} numberOfLines={2}>{status}</Text></Swap>
            <Swap id={slow ? 'slow' : 'none'}>{slow ? <Text style={t.dim}>This can take around seven seconds.</Text> : null}</Swap>
          </View>
        </View>
        {machine.count > 0 && <Animated.View key={machine.key} style={[s.picks, { opacity: cards }]} pointerEvents={busy ? 'none' : 'auto'} importantForAccessibility={busy ? 'no-hide-descendants' : 'auto'}>
          {Array.from({ length: machine.count }, (_, index) => <Slot key={index} ref={slot => { slots.current[index] = slot; }} {...art} pool={pool.current} width={posterWidth} reduce={reduce} ghost={machine.ghost} index={index}
            leaving={index >= machine.live} onGone={() => setMachine(old => old.count > old.live ? { ...old, count: old.live } : old)}
            shown={landed[index] ?? null} disabled={busy || !landed[index]} onPress={() => { const entry = landed[index]; if (entry) dismiss(false, () => onOpen(entry.pick.itemId)); }} />)}
        </Animated.View>}
        <Swap id={notice || 'none'}>{notice ? <Text accessibilityRole="alert" style={[t.muted, { color: colors.warn, marginTop: 16 }]}>{notice}</Text> : null}</Swap>
        <Swap id={message || 'none'}>{message ? <Text accessibilityRole={failure?.stopped ? 'text' : 'alert'} style={[t.muted, s.message]}>{message}</Text> : null}</Swap>
        <Swap id={action || 'none'} style={s.actions}>
          {live => action ? <Pill label={actions[action][0]} icon={action === 'another' ? 'dice' : undefined} focusable={live} onPress={actions[action][1]} /> : null}
        </Swap>
        {/* Not in the library: quieter rows that rise from the bottom once the picks have landed. The whole row is the action. */}
        {discover.length > 0 && <Animated.View pointerEvents={busy ? 'none' : 'auto'} importantForAccessibility={busy ? 'no-hide-descendants' : 'auto'} style={[s.more, { opacity: more, transform: reduce ? [] : [{ translateY: Animated.multiply(Animated.add(more, -1), -40) }] }]}>
          <Text accessibilityRole="header" style={s.heading}>Not in your library yet</Text>
          {discover.map(pick => {
            const named = `${pick.title}${pick.year ? ` (${pick.year})` : ''}`, go = search ? () => dismiss(false, () => search(pick)) : ask ? () => dismiss(false, () => ask(pick)) : undefined;
            const inner = <>
              <MediaArt {...art} artKey={pick.key} title={pick.title} quiet small style={s.thumb} />
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={s.name}>{pick.title}{pick.year ? <Text style={s.year}>  {pick.year}</Text> : null}</Text>
                <Text style={s.why}>{pick.reason}</Text>
                {go ? <Text style={s.go}>{search ? 'Search downloads' : 'Request'}</Text> : null}
              </View>
            </>;
            return go ? <Pressable key={pick.key} accessibilityRole="button" accessibilityLabel={`${search ? 'Search downloads for' : 'Request'} ${named}. ${pick.reason}`} disabled={busy} focusable={!busy} onPress={go} style={({ pressed }) => [s.row, pressed && { backgroundColor: colors.tint }]}>{inner}</Pressable>
              : <View key={pick.key} accessible accessibilityLabel={`${named}. ${pick.reason}`} style={s.row}>{inner}</View>;
          })}
        </Animated.View>}
      </ScrollView>
    </Animated.View>
  </Modal>;
}

const s = themed(() => StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.ground },
  // 24 dp wide, scaled up to cover the page from its top-left corner.
  washBox: { position: 'absolute', left: 0, top: 0, width: 24, height: 36, opacity: .16, transformOrigin: 'top left' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, marginBottom: 18, marginLeft: -8 },
  picks: { gap: 18 },
  slot: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  window: { overflow: 'hidden', borderRadius: radius.poster, backgroundColor: colors.panel },
  face: { position: 'absolute', left: 0, borderRadius: radius.poster },
  flat: { borderRadius: radius.poster, boxShadow: colors.posterShadow },
  bar: { flex: 1, gap: 5, paddingHorizontal: 14, paddingTop: 13, paddingBottom: 14, borderRadius: radius.panel, backgroundColor: colors.glass, borderWidth: 1, borderColor: colors.hairline },
  barTitle: { color: colors.text, fontFamily: fonts.semibold, fontSize: 15, letterSpacing: -.3, lineHeight: 19 },
  year: { color: colors.dim, fontFamily: fonts.mono, fontSize: 12, letterSpacing: 0 },
  why: { color: colors.muted, fontFamily: fonts.regular, fontSize: 13, lineHeight: 19 },
  message: { paddingVertical: 12 },
  actions: { flexDirection: 'row', marginTop: 24 },
  more: { marginTop: 30, gap: 4 },
  heading: { color: colors.dim, fontFamily: fonts.semibold, fontSize: 13, letterSpacing: -.1, marginBottom: 8 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 14, padding: 8, marginHorizontal: -8, borderRadius: 12 },
  thumb: { width: 52, aspectRatio: 2 / 3, borderRadius: radius.poster },
  name: { color: colors.text, fontFamily: fonts.semibold, fontSize: 14.5, letterSpacing: -.2 },
  go: { color: colors.text, fontFamily: fonts.medium, fontSize: 13, marginTop: 2 },
}));
