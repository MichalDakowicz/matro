import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, Modal, ScrollView, StyleSheet, Text, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { FocusPressable as Pressable, isAndroidTv } from './TvFocus';
import { curve, useReduceMotion } from './Motion';
import { IconButton, MediaArt, Pill, styles as t } from './Matro';
import type { ArtProps } from './LibraryParts';
import { suggestionsSuperseded } from '../lib/mnemo';
import { request, type DiscoverPick, type Library, type OwnedPick, type WatchSuggestions } from '../lib/server';
import { failure as failureText } from '../lib/network-errors';
import { POSTERS, SETTLE, SPEED, UP, UP_TURN, facing, landing, stopAt, upSpeed } from '../lib/watch-reel';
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

/** What a view shows changes by fading out and back in; a newer change during the fade wins. */
function Swap({ id, style, children }: { id: string; style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const [held, setHeld] = useState({ id, children }), opacity = useRef(new Animated.Value(1)).current, latest = useRef({ id, children });
  latest.current = { id, children };
  useEffect(() => {
    if (id === held.id) { ease(opacity, 1, 380).start(); return; }
    const bring = () => { setHeld(latest.current); opacity.setValue(0); ease(opacity, 1, 380).start(); };
    if (!held.id) { bring(); return; }
    ease(opacity, 0, 260).start(({ finished }) => { if (finished) bring(); });
  }, [id, held.id]);
  return <Animated.View pointerEvents={id === held.id ? 'box-none' : 'none'} style={[style, { opacity }]}>{id === held.id ? children : held.children}</Animated.View>;
}

type SlotHandle = { spin(wait?: number): void; land(cover: Art, duration: number): Promise<boolean>; settle(cover: Art): void };
type SlotProps = ArtProps & { pool: Art[]; width: number; reduce: boolean; ghost: boolean; shown: Owned | null; index: number; disabled: boolean; onPress: () => void };

/**
 * One pick: a reel of library posters rolling top-down through a poster-sized window, shaded at the top and bottom like a drum.
 * It spins up from wherever it is and comes to rest on the pick at the speed it was turning, with no snap and no bounce. Then
 * the pick lifts off as a flat poster and its glass bar (title, year, why) eases out beside it.
 */
const Slot = forwardRef<SlotHandle, SlotProps>(function Slot({ pool, width, reduce, ghost, shown, index, disabled, onPress, ...art }, ref) {
  const height = width * 1.5, step = height + 8;
  const [faces, setFaces] = useState(() => Array.from({ length: POSTERS }, (_, i) => pool[(Math.floor(Math.random() * Math.max(1, pool.length)) + i) % Math.max(1, pool.length)] ?? { artKey: `reel-${index}-${i}` }));
  const appear = useRef(new Animated.Value(0)).current, offset = useRef(new Animated.Value(0)).current, lift = useRef(new Animated.Value(0)).current, bar = useRef(new Animated.Value(0)).current;
  // Where the reel is, worked out from its animation, so it can stop and turn on from there without asking the native side.
  const motion = useRef<{ kind: 'up' | 'loop' | 'land'; from: number; to: number; start: number; duration: number; ease: (p: number) => number; anim: Animated.CompositeAnimation } | null>(null), rest = useRef(0);
  const now = () => {
    const m = motion.current; if (!m) return rest.current;
    const elapsed = Math.max(0, Date.now() - m.start);
    return m.kind === 'loop' ? m.from + (elapsed * SPEED) % POSTERS : m.from + (m.to - m.from) * m.ease(Math.min(1, elapsed / m.duration));
  };
  const speed = () => motion.current?.kind === 'loop' ? SPEED : motion.current?.kind === 'up' ? upSpeed(Date.now() - motion.current.start) : 0;
  const hold = () => { const at = now(), v = speed(); motion.current?.anim.stop(); motion.current = null; rest.current = at; offset.setValue(at); return { at, v }; };
  const run = (kind: 'up' | 'loop' | 'land', from: number, to: number, duration: number, easing: (p: number) => number, delay = 0) => {
    offset.setValue(from);
    const anim = kind === 'loop'
      ? Animated.loop(Animated.timing(offset, { toValue: to, duration, easing, useNativeDriver: true, isInteraction: false }))
      : Animated.timing(offset, { toValue: to, duration, delay, easing, useNativeDriver: true, isInteraction: false });
    motion.current = { kind, from, to, start: Date.now() + delay, duration, ease: easing, anim };
    return anim;
  };
  const dress = (poster: number, cover: Art) => setFaces(list => list.map((face, i) => i === poster ? cover : face));
  const handle: SlotHandle = {
    spin(wait = 0) {
      if (reduce || motion.current?.kind === 'up' || motion.current?.kind === 'loop') return;
      const { at } = hold(), from = at + UP_TURN;
      const up = run('up', at, from, UP, curveIn, wait);
      up.start(({ finished }) => { if (finished && motion.current?.anim === up) run('loop', from, from + POSTERS, POSTERS / SPEED, Easing.linear).start(); });
    },
    land(cover, duration) {
      const { at, v } = hold(), { target, to, easing } = landing(at, v, duration);
      dress(target, cover);
      if (reduce) { rest.current = to; offset.setValue(to); return Promise.resolve(true); }
      const anim = run('land', at, to, duration, Easing.bezier(...easing));
      return new Promise(done => anim.start(({ finished }) => { if (finished && motion.current?.anim === anim) { motion.current = null; rest.current = to; } done(finished); }));
    },
    settle(cover) {
      const poster = facing(hold().at);
      dress(poster, cover); rest.current = poster; offset.setValue(poster);
    },
  };
  useImperativeHandle(ref, () => handle);
  useEffect(() => { ease(appear, 1, 380).start(); if (ghost) handle.spin(); return () => { motion.current?.anim.stop(); }; }, []);
  // Reduce motion turned on mid-spin: the reel stops where it is.
  useEffect(() => { if (reduce) hold(); }, [reduce]);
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
        <Animated.View style={{ position: 'absolute', left: 0, width, top: -POSTERS * step, height: (POSTERS + 1) * step, transform: [{ translateY: turn }] }}>
          {Array.from({ length: POSTERS + 1 }, (_, i) => <MediaArt key={i} {...art} {...faces[i % POSTERS]} style={[s.face, { width, height, top: (POSTERS - i) * step }]} />)}
        </Animated.View>
        <LinearGradient pointerEvents="none" colors={[colors.fade, colors.clear, colors.clear, colors.fade]} locations={[0, .3, .7, 1]} style={StyleSheet.absoluteFill} />
      </View>
      {/* The pick lifts off the reel as a flat poster at its true shape. */}
      {words && <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, s.flat, { opacity: lift, transform: reduce ? [] : [{ translateY: Animated.multiply(lift, -4) }, { scale: Animated.add(1, Animated.multiply(lift, .03)) }] }]}>
        <MediaArt {...art} {...words.cover} sheen style={StyleSheet.absoluteFill} />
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
  visible: boolean; onClose: () => void; data: Library; onOpen: (itemId: string) => void;
  /** Offered only where the account can do it (head account with downloads, or a viewer with movie requests). */
  onSearch?: (pick: DiscoverPick) => void; onRequest?: (pick: DiscoverPick) => void;
}) {
  const insets = useSafeAreaInsets(), { width: screen } = useWindowDimensions(), reduce = useReduceMotion();
  const posterWidth = Math.round(Math.min(isAndroidTv ? 120 : 116, (screen - 36) * .3));
  const [mounted, setMounted] = useState(visible);
  const [shown, setShown] = useState<WatchSuggestions | null>(null), [notice, setNotice] = useState(''), [failure, setFailure] = useState<{ message: string; stopped: boolean } | null>(null);
  const [status, setStatus] = useState(''), [slow, setSlow] = useState(false), [loading, setLoading] = useState(false), [landingNow, setLandingNow] = useState(false);
  const [machine, setMachine] = useState({ key: 0, count: 0, ghost: false }), [landed, setLanded] = useState<(Owned | null)[]>([]), [wash, setWash] = useState('');
  const [plan, setPlan] = useState<{ token: number; picks: Owned[]; animate: boolean } | null>(null);
  const run = useRef(0), painted = useRef(0), controller = useRef<AbortController | null>(null), seen = useRef(new Set<string>());
  const current = useRef<WatchSuggestions | null>(null), before = useRef<WatchSuggestions | null>(null), slots = useRef<(SlotHandle | null)[]>([]), waitTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const page = useRef(new Animated.Value(0)).current, cards = useRef(new Animated.Value(1)).current, more = useRef(new Animated.Value(0)).current;
  const pool = useRef<Art[]>([]);

  const covered = (result: WatchSuggestions) => result.picks.flatMap(pick => {
    const item = data.items.find(entry => entry.id === pick.itemId);
    return item ? [{ pick, cover: { path: metadataFor(data, item).poster, artKey: titleKey(item), title: pick.title } }] : [];
  });
  const statusFor = (result: WatchSuggestions) => result.source === 'fallback' ? 'Picked by simple rules this time. The suggestion model was not available.' : result.cached && result.generatedAt ? `Prepared ${ago(result.generatedAt)}.` : '';

  // Waiting with nothing on screen: the reels spin on random posters until an answer arrives, so the page has its shape first.
  function ghosts() {
    painted.current++;
    setLanded([]); setPlan(null); setWash('');
    setMachine(old => ({ key: old.key + 1, count: reduce ? 0 : GHOSTS, ghost: !reduce }));
  }
  function show(result: WatchSuggestions, { animate = false, notice: said = '' } = {}) {
    clearTimeout(waitTimer.current); setLoading(false); setSlow(false);
    current.current = result;
    for (const pick of [...result.picks, ...result.discover]) seen.current.add(pick.key);
    const picks = covered(result), token = ++painted.current, moving = animate && !reduce;
    setShown(result); setNotice(said); setFailure(null); setStatus(statusFor(result));
    ease(cards, 1, 350).start();
    // Reels already on the page turn on from where they are and land; any more come in at rest, any fewer go.
    setMachine(old => ({ ...old, count: picks.length, ghost: false }));
    if (!moving) setLanded(picks);
    setLandingNow(moving);
    if (!moving) ease(more, 1, 500).start();
    setPlan({ token, picks, animate: moving });
  }
  // After the render that put the reels in place: each comes to rest in turn, then "Not in your library yet" rises.
  useEffect(() => {
    if (!plan) return;
    const { token, picks, animate } = plan;
    if (!animate) { picks.forEach((entry, index) => slots.current[index]?.settle(entry.cover)); if (picks[0]) setWash(picks[0].cover.path || ''); return; }
    const landings = picks.map((entry, index) => (slots.current[index]?.land(entry.cover, stopAt(index)) ?? Promise.resolve(true)).then(finished => {
      if (!finished || token !== painted.current) return;
      setLanded(list => { const next = [...list]; next[index] = entry; return next; });
      if (index === 0) setWash(entry.cover.path || '');
    }));
    void Promise.all(landings).then(() => {
      if (token !== painted.current) return;
      ease(more, 1, 800, 250).start(() => { if (token === painted.current) setLandingNow(false); });
    });
  }, [plan]);

  function unavailable(message: string, stopped: boolean) {
    clearTimeout(waitTimer.current);
    const token = ++painted.current;
    setLoading(false); setSlow(false); setLandingNow(false); setShown(null); setPlan(null); setLanded([]); setWash(''); setNotice(''); setStatus('');
    setFailure({ message, stopped });
    // Spinning reels fade away where they stand rather than cut out.
    ease(cards, 0, 350).start(() => { if (token !== painted.current) return; setMachine(old => ({ key: old.key + 1, count: 0, ghost: false })); cards.setValue(1); });
  }
  // reset: Start over. Nothing is excluded, and what was seen is forgotten only once the fresh run answers, so a failed one can be tried again.
  async function load(another: boolean, reset = false) {
    const id = ++run.current, previous = current.current;
    before.current = previous;
    controller.current?.abort(); controller.current = new AbortController();
    const { signal } = controller.current;
    setLoading(true); setFailure(null); setNotice('');
    // The reels are the wait: picks on screen settle back and spin up again from where they are, and the suggestions slide away.
    if (previous) {
      painted.current++;
      setPlan(null); setLanded(list => list.map(() => null));
      ease(more, 0, 450).start();
      // With reduce motion nothing turns: the picks fade out while it thinks and back in with the answer.
      if (reduce) ease(cards, 0, 350).start();
      slots.current.forEach(slot => slot?.spin(SETTLE));
    } else ghosts();
    setStatus(another ? 'Thinking of something else…' : 'Looking through your library…'); setSlow(false);
    clearTimeout(waitTimer.current);
    waitTimer.current = setTimeout(() => { if (id === run.current) setSlow(true); }, another ? 0 : 250);
    try {
      const body = another ? { another: true, exclude: reset ? [] : [...seen.current].slice(-SEEN_LIMIT) } : {};
      const result: WatchSuggestions = await request(art.base, '/api/what-to-watch', { method: 'POST', body, signal, accountId: data.user.id }, 35000);
      if (id !== run.current) return;
      if (reset) seen.current = new Set();
      show(result, { animate: true });
    } catch (error) {
      if (id !== run.current) return;
      // A newer request from this account replaced ours: its answer is the cache now, so say nothing over the old picks.
      const superseded = suggestionsSuperseded(error), stopped = signal.aborted || superseded;
      if (previous) { show(previous, { animate: true, notice: stopped ? '' : failureText(error, 'Could not get suggestions.') }); return; }
      unavailable(superseded ? 'Suggestions were updated elsewhere.' : stopped ? 'Stopped. Nothing was changed.' : failureText(error, 'Could not get suggestions.'), stopped);
    }
  }
  // Cancel ends this request for good: its late answer or error is ignored, and what was on screen before comes back.
  function cancel() {
    run.current++; controller.current?.abort();
    if (before.current) show(before.current, { animate: true }); else unavailable('Stopped. Nothing was changed.', true);
  }

  useEffect(() => {
    if (!visible) {
      run.current++; painted.current++; controller.current?.abort(); clearTimeout(waitTimer.current);
      // The page fades away over whatever comes next.
      ease(page, 0, 420).start(({ finished }) => { if (finished) setMounted(false); });
      return;
    }
    const seenKeys = new Set<string>();
    pool.current = data.items.flatMap(item => { const key = titleKey(item), path = metadataFor(data, item).poster; if (!path || seenKeys.has(key)) return []; seenKeys.add(key); return [{ path, artKey: key }]; });
    seen.current = new Set(); current.current = null; before.current = null;
    setShown(null); setFailure(null); setNotice(''); more.setValue(0); cards.setValue(1);
    setMounted(true); ease(page, 1, 360).start();
    void load(false);
    return () => { run.current++; controller.current?.abort(); clearTimeout(waitTimer.current); };
  }, [visible]);
  // Reduce motion turned on mid-spin: show what is there, at rest.
  useEffect(() => { if (reduce && visible && current.current && !loading) show(current.current); }, [reduce]);

  const close = (then: () => void) => { onClose(); then(); };
  const discover = shown?.discover ?? [], empty = !!shown && !covered(shown).length && !discover.length;
  const search = shown?.canSearchDownloads ? onSearch : undefined, ask = !search && shown?.canRequest ? onRequest : undefined;
  const busy = loading || landingNow;
  const message = failure?.message || (empty ? (seen.current.size > 1 ? 'That is everything I would suggest right now.' : 'Nothing to suggest yet. Watch or add a few titles and suggestions will show up here.') : '');
  const action = loading ? 'cancel' : failure ? 'retry' : empty ? (seen.current.size > 1 ? 'again' : '') : shown ? 'another' : '';
  const actions = { cancel: ['Cancel', cancel], retry: ['Try again', () => void load(false)], again: ['Start over', () => void load(true, true)], another: ['Re-roll', () => void load(true)] } as const;

  if (!mounted) return null;
  return <Modal transparent visible animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
    <Animated.View accessibilityViewIsModal style={[s.page, { opacity: page }]}>
      {/* The pick's colour washes the page, faintly. */}
      <Swap id={wash || 'none'} style={StyleSheet.absoluteFill}>
        {wash ? <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <MediaArt {...art} path={wash} artKey="wash" quiet blur={40} style={[StyleSheet.absoluteFill, s.wash]} />
          <LinearGradient colors={[colors.clear, colors.ground]} locations={[0, .85]} style={StyleSheet.absoluteFill} />
        </View> : null}
      </Swap>
      <ScrollView contentContainerStyle={{ paddingTop: insets.top + 10, paddingBottom: insets.bottom + 28, paddingHorizontal: 18 }} showsVerticalScrollIndicator={false}>
        <View style={s.head}>
          <IconButton name="back" label="Close What to watch" onPress={onClose} />
          <Text accessibilityRole="header" style={s.hidden}>What to watch</Text>
          <View accessibilityLiveRegion="polite" style={{ flex: 1, gap: 2 }}>
            <Swap id={status || 'none'}><Text style={t.muted} numberOfLines={2}>{status}</Text></Swap>
            <Swap id={slow ? 'slow' : 'none'}>{slow ? <Text style={t.dim}>This can take around seven seconds.</Text> : null}</Swap>
          </View>
        </View>
        {machine.count > 0 && <Animated.View key={machine.key} style={[s.picks, { opacity: cards }]} pointerEvents={busy ? 'none' : 'auto'} importantForAccessibility={busy ? 'no-hide-descendants' : 'auto'}>
          {Array.from({ length: machine.count }, (_, index) => <Slot key={index} ref={slot => { slots.current[index] = slot; }} {...art} pool={pool.current} width={posterWidth} reduce={reduce} ghost={machine.ghost} index={index}
            shown={landed[index] ?? null} disabled={busy || !landed[index]} onPress={() => { const entry = landed[index]; if (entry) close(() => onOpen(entry.pick.itemId)); }} />)}
        </Animated.View>}
        <Swap id={notice || 'none'}>{notice ? <Text accessibilityRole="alert" style={[t.muted, { color: colors.warn, marginTop: 16 }]}>{notice}</Text> : null}</Swap>
        <Swap id={message || 'none'}>{message ? <Text accessibilityRole={failure?.stopped ? 'text' : 'alert'} style={[t.muted, s.message]}>{message}</Text> : null}</Swap>
        <Swap id={action || 'none'} style={s.actions}>
          {action ? <Pill label={actions[action][0]} icon={action === 'another' ? 'dice' : undefined} preferredFocus={isAndroidTv} onPress={actions[action][1]} /> : null}
        </Swap>
        {/* Not in the library: quieter rows that rise from the bottom once the picks have landed. The whole row is the action. */}
        {discover.length > 0 && <Animated.View pointerEvents={busy ? 'none' : 'auto'} importantForAccessibility={busy ? 'no-hide-descendants' : 'auto'} style={[s.more, { opacity: more, transform: reduce ? [] : [{ translateY: Animated.multiply(Animated.add(more, -1), -40) }] }]}>
          <Text accessibilityRole="header" style={s.heading}>Not in your library yet</Text>
          {discover.map(pick => {
            const named = `${pick.title}${pick.year ? ` (${pick.year})` : ''}`, go = search ? () => close(() => search(pick)) : ask ? () => close(() => ask(pick)) : undefined;
            const inner = <>
              <MediaArt {...art} artKey={pick.key} title={pick.title} quiet style={s.thumb} />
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
  wash: { opacity: .16 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, marginBottom: 18, marginLeft: -8 },
  hidden: { position: 'absolute', width: 1, height: 1, opacity: 0 },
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
