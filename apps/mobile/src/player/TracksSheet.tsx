import { useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { FocusInput } from '../components/TvFocus';
import { Icon } from '../components/Matro';
import { languageName } from '../../../../packages/core/client/library';
import type { Track } from '../lib/server';
import { colors, fonts, themed } from '../theme';
import { chrome } from './playerTheme';
import { trackName } from './playerView';
import { Label, MenuRow } from './sheetParts';
import { audioMeta, audioTitle, filterPlaceholder, subtitleFilterShown, subtitleItems } from './trackList';

type Props = {
  audio: Track[]; audioIndex: number | null; onAudio: (index: number) => void;
  subtitles: Track[]; subtitleIndex: number | null; onSubtitle: (index: number | null) => void;
  preferences?: object; timing: string; onTiming: () => void; onFind?: () => void; onLoadFile?: () => void;
};

/** Audio, then subtitles in one list, as on the web player. Subtitles are grouped by language with the account's languages
 * first; repeats fold under "N more", and a filter appears once a file carries more than eight. Timing and style is its own view. */
export function TracksSheet({ audio, audioIndex, onAudio, subtitles, subtitleIndex, onSubtitle, preferences, timing, onTiming, onFind, onLoadFile }: Props) {
  const [query, setQuery] = useState(''), [unfolded, setUnfolded] = useState(() => new Set<string>());
  const scroll = useRef<ScrollView>(null), scrolled = useRef(false);
  const audioLanguage = audio.find(track => track.index === audioIndex)?.language;
  const items = useMemo(() => subtitleItems(subtitles, { preferences, audioLanguage, selected: subtitleIndex, query, unfolded }), [subtitles, preferences, audioLanguage, subtitleIndex, query, unfolded]);
  const toggle = (language: string) => setUnfolded(open => { const next = new Set(open); if (!next.delete(language)) next.add(language); return next; });
  // Opening the panel brings the current subtitle into view, once.
  const reveal = (y: number) => { if (scrolled.current) return; scrolled.current = true; if (y > 240) scroll.current?.scrollTo({ y: y - 160, animated: false }); };
  // One stable element per row, keyed by what it shows (a track's stream index), so a selection, the filter or unfolding
  // never remounts the row that has focus on Android TV. Labels are wrapped once, where they are added, to stick.
  const sticky: number[] = [], children: React.ReactNode[] = [];
  const head = (key: string, label: string) => { sticky.push(children.length); children.push(<View key={key} style={s.sticky}><Label>{label}</Label></View>); };
  head('audio-label', 'Audio');
  audio.forEach((track, i) => children.push(<MenuRow key={`audio-${track.index}`} label={trackName(track.language, i + 1, languageName)} title={audioTitle(track)} meta={audioMeta(track)}
    selected={audioIndex === track.index} onPress={() => onAudio(track.index)} />));
  if (!audio.length) children.push(<Text key="no-audio" style={s.note}>No audio tracks.</Text>);
  head('subtitles-label', 'Subtitles');
  if (subtitleFilterShown(subtitles)) children.push(<View key="filter" style={s.filter}>
    <Icon name="search" size={15} color={colors.dim} />
    <FocusInput value={query} onChangeText={setQuery} placeholder={filterPlaceholder(subtitles)} placeholderTextColor={colors.dim} accessibilityLabel="Filter subtitles"
      autoCorrect={false} autoCapitalize="none" returnKeyType="search" style={s.filterInput} />
  </View>);
  children.push(<MenuRow key="off" label="Off" selected={subtitleIndex === null} onPress={() => onSubtitle(null)} />);
  for (const item of items) {
    if (item.kind === 'section') head(item.key, item.label);
    else if (item.kind === 'empty') children.push(<Text key={item.key} style={s.note}>{item.text}</Text>);
    else if (item.kind === 'more') children.push(<MenuRow key={item.key} quiet label={item.label} accessibilityLabel={item.label} onPress={() => toggle(item.language)} />);
    else children.push(<View key={item.key} onLayout={subtitleIndex === item.index ? ({ nativeEvent }) => reveal(nativeEvent.layout.y) : undefined}>
      <MenuRow label={item.name} title={item.title} meta={item.meta} disabled={!item.usable} selected={subtitleIndex === item.index} onPress={() => onSubtitle(item.index)} />
    </View>);
  }
  if (!subtitles.length) children.push(<Text key="no-subtitles" style={s.note}>No subtitles in this file.</Text>);
  children.push(<View key="foot" style={s.foot}>
    <MenuRow label="Timing & style" meta={timing} next onPress={onTiming} />
    {onLoadFile && <MenuRow label="Load subtitle file…" onPress={onLoadFile} />}
    {onFind && <MenuRow label="Find subtitles…" onPress={onFind} />}
  </View>);
  return <ScrollView ref={scroll} style={{ flexGrow: 0, flexShrink: 1 }} stickyHeaderIndices={sticky} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
    {children}
  </ScrollView>;
}

const s = themed(() => StyleSheet.create({
  sticky: { backgroundColor: chrome.panel },
  note: { paddingHorizontal: 12, paddingVertical: 8, color: colors.muted, fontFamily: fonts.regular, fontSize: 12.5, lineHeight: 19 },
  filter: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 40, marginHorizontal: 6, marginTop: 2, marginBottom: 6, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, borderColor: chrome.line, backgroundColor: chrome.fill },
  filterInput: { flex: 1, minWidth: 0, height: '100%', padding: 0, color: colors.text, fontFamily: fonts.regular, fontSize: 13.5 },
  foot: { marginTop: 8, paddingTop: 4, borderTopWidth: 1, borderTopColor: chrome.line },
}));
