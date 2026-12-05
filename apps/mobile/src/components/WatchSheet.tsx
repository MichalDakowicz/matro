import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { FocusPressable as Pressable } from './TvFocus';
import { suggestionsSuperseded } from '../lib/mnemo';
import { request, type DiscoverPick, type Library, type OwnedPick, type WatchSuggestions } from '../lib/server';
import { metadataFor, titleKey } from '../../../../packages/core/client/library';
import { colors, fonts, radius, themed } from '../theme';
import { MediaArt, Pill, Sheet, styles as t } from './Matro';
import type { ArtProps } from './LibraryParts';
import { failure as failureText } from '../lib/network-errors';

const SEEN_LIMIT = 200;
const ago = (iso: string) => {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return !Number.isFinite(minutes) ? '' : minutes < 2 ? 'just now' : minutes < 60 ? `${minutes} minutes ago` : minutes < 120 ? 'an hour ago' : minutes < 2880 ? `${Math.round(minutes / 60)} hours ago` : 'a while ago';
};

/** "What to watch": up to three titles from your library and a couple it does not have yet. The server picks; this sheet shows the result and hands a choice back. Prepared picks open at once; "Another" thinks for about seven seconds with the old picks dimmed. */
export function WatchSheet({ visible, onClose, data, onOpen, onPlay, onSearch, onRequest, ...art }: ArtProps & {
  visible: boolean; onClose: () => void; data: Library; onOpen: (itemId: string) => void; onPlay: (itemId: string) => void;
  /** Offered only where the account can do it (head account with downloads, or a viewer with movie requests). */
  onSearch?: (pick: DiscoverPick) => void; onRequest?: (pick: DiscoverPick) => void;
}) {
  const [shown, setShown] = useState<WatchSuggestions | null>(null), [thinking, setThinking] = useState<'first' | 'another' | null>(null);
  const [notice, setNotice] = useState(''), [failure, setFailure] = useState<{ message: string; stopped: boolean } | null>(null);
  const run = useRef(0), controller = useRef<AbortController | null>(null), seen = useRef(new Set<string>()), current = useRef<WatchSuggestions | null>(null);

  // reset: Start over. Nothing is excluded, and what was seen is forgotten only once the fresh run answers, so a failed one can be tried again.
  async function load(another: boolean, reset = false) {
    const id = ++run.current, previous = current.current;
    controller.current?.abort(); controller.current = new AbortController();
    const { signal } = controller.current;
    setNotice(''); setFailure(null);
    // Prepared picks come back at once; only a slow answer earns a thinking state, so a quick open does not flash one.
    const later = setTimeout(() => { if (id === run.current) setThinking(another && previous ? 'another' : 'first'); }, another ? 0 : 250);
    try {
      const body = another ? { another: true, exclude: reset ? [] : [...seen.current].slice(-SEEN_LIMIT) } : {};
      const result: WatchSuggestions = await request(art.base, '/api/what-to-watch', { method: 'POST', body, signal, accountId: data.user.id }, 35000);
      clearTimeout(later);
      if (id !== run.current) return;
      if (reset) seen.current = new Set();
      for (const pick of [...result.picks, ...result.discover]) seen.current.add(pick.key);
      current.current = result; setShown(result); setThinking(null);
    } catch (error) {
      clearTimeout(later);
      if (id !== run.current) return;
      setThinking(null);
      // A newer request from this account replaced ours: not a failure. Keep what is shown; with nothing shown, say so quietly (retrying here would replace the other request in turn).
      if (suggestionsSuperseded(error)) { if (!previous) setFailure({ message: 'Suggestions were updated elsewhere.', stopped: false }); return; }
      // Stopping keeps what was on screen; a real failure says so, over the old picks when there are some.
      if (previous) { if (!signal.aborted) setNotice(failureText(error, 'Could not get suggestions.')); }
      else setFailure({ message: failureText(error, 'Could not get suggestions.'), stopped: signal.aborted });
    }
  }
  useEffect(() => {
    if (!visible) { run.current++; controller.current?.abort(); return; }
    seen.current = new Set(); current.current = null; setShown(null); setThinking(null); setNotice(''); setFailure(null);
    void load(false);
    return () => { run.current++; controller.current?.abort(); };
  }, [visible]);

  const owned = (shown?.picks ?? []).map(pick => ({ pick, item: data.items.find(item => item.id === pick.itemId) })).filter((entry): entry is { pick: OwnedPick; item: Library['items'][number] } => !!entry.item);
  const discover = shown?.discover ?? [], empty = !!shown && !owned.length && !discover.length, busy = thinking !== null;
  const search = shown?.canSearchDownloads ? onSearch : undefined, ask = !search && shown?.canRequest ? onRequest : undefined;
  const close = (then: () => void) => { onClose(); then(); };
  // Cancel ends this request for good: its late answer or error is ignored, and what was on screen before stays (or "Stopped" when nothing was).
  const cancel = () => {
    run.current++; controller.current?.abort(); setThinking(null);
    if (!current.current) setFailure({ message: '', stopped: true });
  };

  return <Sheet visible={visible} onClose={onClose} title="What to watch">
    {busy && <View accessibilityRole="progressbar" accessibilityLiveRegion="polite" style={s.thinking}><ActivityIndicator color={colors.text} /><View style={{ flex: 1 }}><Text style={t.text}>{thinking === 'another' ? 'Thinking of something else…' : 'Looking through your library…'}</Text><Text style={t.dim}>This can take around seven seconds.</Text></View><Pill compact label="Cancel" onPress={cancel} /></View>}
    {notice ? <Text accessibilityRole="alert" style={[t.muted, { color: colors.warn, marginBottom: 10 }]}>{notice}</Text> : null}
    {failure && <View accessibilityRole={failure.stopped ? 'text' : 'alert'} style={{ gap: 12, paddingVertical: 8 }}><Text style={t.muted}>{failure.stopped ? 'Stopped. Nothing was changed.' : failure.message}</Text><Pill label="Try again" onPress={() => void load(false)} style={{ alignSelf: 'flex-start' }} /></View>}
    {shown && <View style={busy ? s.dimmed : undefined} pointerEvents={busy ? 'none' : 'auto'} importantForAccessibility={busy ? 'no-hide-descendants' : 'auto'}>
      {empty && <Text style={[t.muted, { paddingVertical: 8 }]}>{seen.current.size > 1 ? 'That is everything I would suggest right now.' : 'Nothing to suggest yet. Watch or add a few titles and suggestions will show up here.'}</Text>}
      {owned.length > 0 && <><Text style={s.heading}>In your library</Text>{owned.map(({ pick, item }) => { const open = () => close(() => onOpen(pick.itemId)); return <View key={pick.itemId} style={s.pick}>
        <Pressable accessibilityRole="button" accessibilityLabel={`Open ${pick.title}`} disabled={busy} focusable={false} accessibilityState={{ disabled: busy }} onPress={open}>
          <MediaArt {...art} sheen path={metadataFor(data, item).poster} artKey={titleKey(item)} title={pick.title} style={s.cover} />
        </Pressable>
        <View style={s.text}><Text style={s.name}>{pick.title}{pick.year ? <Text style={t.dim}>  {pick.year}</Text> : null}</Text><Text style={t.muted}>{pick.reason}</Text>
          <View style={[t.row, s.action]}><Pill compact primary label="Play" accessibilityLabel={`Play ${pick.title}`} disabled={busy} focusable={!busy} onPress={() => close(() => onPlay(pick.itemId))} />
            <Pill compact label="Open" accessibilityLabel={`Open ${pick.title}`} disabled={busy} focusable={!busy} onPress={open} /></View></View>
      </View>; })}</>}
      {discover.length > 0 && <><Text style={s.heading}>Not in your library yet</Text>{discover.map(pick => <View key={pick.key} style={s.pick}>
        <MediaArt {...art} artKey={pick.key} title={pick.title} style={s.cover} />
        <View style={s.text}><Text style={s.name}>{pick.title}{pick.year ? <Text style={t.dim}>  {pick.year}</Text> : null}</Text><Text style={t.muted}>{pick.reason}</Text>
          {search ? <Pill compact label="Search downloads" accessibilityLabel={`Search downloads for ${pick.title}${pick.year ? ` (${pick.year})` : ''}`} disabled={busy} focusable={!busy} onPress={() => close(() => search(pick))} style={s.action} />
            : ask ? <Pill compact label="Request" accessibilityLabel={`Request ${pick.title}${pick.year ? ` (${pick.year})` : ''}`} disabled={busy} focusable={!busy} onPress={() => close(() => ask(pick))} style={s.action} /> : null}</View>
      </View>)}</>}
      <View style={s.foot}>
        <Text style={[t.dim, { flex: 1 }]}>{shown.source === 'fallback' ? 'Picked by simple rules this time. The suggestion model was not available.' : shown.cached && shown.generatedAt ? `Prepared ${ago(shown.generatedAt)}.` : ''}</Text>
        {empty ? (seen.current.size > 1 ? <Pill label="Start over" disabled={busy} focusable={!busy} onPress={() => void load(true, true)} /> : null) : <Pill label="Another" disabled={busy} focusable={!busy} onPress={() => void load(true)} />}
      </View>
    </View>}
  </Sheet>;
}
const s = themed(() => StyleSheet.create({
  thinking: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 12 }, dimmed: { opacity: .4 },
  heading: { color: colors.dim, fontFamily: fonts.medium, fontSize: 12, letterSpacing: .3, textTransform: 'uppercase', marginTop: 10, marginBottom: 8 },
  pick: { flexDirection: 'row', gap: 14, paddingVertical: 10, alignItems: 'flex-start' }, cover: { width: 64, aspectRatio: 2 / 3, borderRadius: radius.poster }, text: { flex: 1, gap: 4 },
  name: { color: colors.text, fontFamily: fonts.medium, fontSize: 15 }, action: { alignSelf: 'flex-start', marginTop: 6 }, foot: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 14, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.hairline },
}));
