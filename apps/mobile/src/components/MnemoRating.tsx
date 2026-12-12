import { useState } from 'react';
import { LayoutAnimation, Pressable, StyleSheet, Text, View } from 'react-native';
import Slider from '@react-native-community/slider';
import { Chip, Icon, Pill, styles as t } from './Matro';
import { useReduceMotion } from './Motion';
import { colors, fonts, radius, themed } from '../theme';
import { average, CATEGORIES, roundOverall, toggleTick, type Field } from '../lib/mnemo';
import type { TitleKey } from '../lib/server';
import type { useRatings } from '../lib/useRatings';
import { isAndroidTv } from './TvFocus';

const shown = (value: number) => value > 0 ? `${value.toFixed(1)} / 5` : 'Not rated';
type Ratings = ReturnType<typeof useRatings>;

/** Overall: Mnemo's precise slider, 0 to 5 in 0.1 steps. Dragging saves after a pause, letting go saves at once. */
function OverallRow({ label, k, r, extra }: { label: string; k: TitleKey; r: Ratings; extra?: React.ReactNode }) {
  const value = r.get(k).overall;
  return <View style={s.row}>
    <View style={s.head}><Text style={s.label}>{label}</Text><View style={s.tools}>{extra}{value > 0 && <Pill compact label="Clear" accessibilityLabel={`Clear ${label.toLowerCase()}`} onPress={() => r.change(k, 'overall', 0)} />}<Text style={s.out}>{shown(value)}</Text></View></View>
    <Slider accessibilityLabel={`${label}, out of 5`} accessibilityValue={{ min: 0, max: 5, now: value, text: shown(value) }} style={s.slider} minimumValue={0} maximumValue={5} step={0.1} value={value}
      minimumTrackTintColor={colors.primary} maximumTrackTintColor={colors.track} thumbTintColor={colors.primary}
      onValueChange={v => { const next = roundOverall(v); if (next !== value) r.change(k, 'overall', next, 450); }} onSlidingComplete={v => r.change(k, 'overall', roundOverall(v))} />
  </View>;
}
/** Story, Acting, Ending, Enjoyment: a 44 dp stepper, minus / score / plus in 0.5 steps over a five-segment bar. Tapping the score you gave clears it; TalkBack steps with increment/decrement. */
function Ticks({ label, field, k, r }: { label: string; field: Exclude<Field, 'overall'>; k: TitleKey; r: Ratings }) {
  const value = r.get(k)[field];
  const step = (d: number) => { const next = Math.min(5, Math.max(0, Math.round((value + d) * 2) / 2)); if (next !== value) r.change(k, field, next); };
  return <View style={s.row} accessible accessibilityRole="adjustable" accessibilityLabel={label} accessibilityValue={{ min: 0, max: 5, now: value, text: shown(value) }}
    accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]} onAccessibilityAction={e => step(e.nativeEvent.actionName === 'increment' ? 0.5 : -0.5)}>
    <View style={s.head}><Text style={s.label}>{label}</Text><Text style={s.out}>{shown(value)}</Text></View>
    <View style={s.stepper}>
      <Pressable accessible={false} disabled={value <= 0} onPress={() => step(-0.5)} style={[s.stepBtn, value <= 0 && s.stepOff]}><Text style={s.stepGlyph}>−</Text></Pressable>
      <Pressable accessible={false} disabled={value <= 0} onPress={() => r.change(k, field, toggleTick(value, value))} style={s.bar}>{[0, 1, 2, 3, 4].map(i => <View key={i} style={s.seg}><View style={[s.fill, { width: `${Math.min(1, Math.max(0, value - i)) * 100}%` }]} /></View>)}</Pressable>
      <Pressable accessible={false} disabled={value >= 5} onPress={() => step(0.5)} style={[s.stepBtn, value >= 5 && s.stepOff]}><Text style={s.stepGlyph}>+</Text></Pressable>
    </View>
  </View>;
}
const Categories = ({ k, r }: { k: TitleKey; r: Ratings }) => <>{CATEGORIES.map(([field, label]) => <Ticks key={field} label={label} field={field} k={k} r={r} />)}</>;
const AverageButton = ({ label, value, onPress, notify, empty }: { label: string; value: number | null; onPress: (v: number) => void; notify: (text: string) => void; empty: string }) =>
  <Pill compact label={label} onPress={() => value === null ? notify(empty) : onPress(value)} />;

/** TMDB's score, as the first part of the ratings line. */
export const TmdbScore = ({ score, votes }: { score: number; votes?: number }) =>
  <View style={s.tmdb} accessible accessibilityLabel={`TMDB ${score.toFixed(1)} out of 10${votes ? `, ${votes.toLocaleString()} votes` : ''}`}><Text style={t.mono}>TMDB</Text><Text style={s.summary}>{score.toFixed(1)}</Text><Text style={t.dim}>/ 10</Text></View>;

/** One ratings line, TMDB's score then yours (tap to open in place), and below it the drawer with every scale. A film rates the title; a show rates the title overall and each season overall plus the four categories. */
export function MnemoRating({ k, show, seasons, rated = [], initialSeason, r, notify, tmdb }: { k: TitleKey; show: boolean; seasons: number[]; rated?: number[]; initialSeason?: number; r: Ratings; notify: (text: string) => void; tmdb?: { score: number; votes?: number } }) {
  const reduce = useReduceMotion();
  const [open, setOpen] = useState(false), list = show ? (seasons.length ? seasons : [1]) : [];
  const [season, setSeason] = useState(initialSeason !== undefined && list.includes(initialSeason) ? initialSeason : list[0]);
  const overall = r.get(k).overall, seasonKey = `${k}:s${season}` as TitleKey;
  if (isAndroidTv) return !tmdb && overall <= 0 ? null : <View style={[s.panel, s.line]}>{tmdb && <TmdbScore {...tmdb} />}{overall > 0 && <View style={s.tmdb}><Text style={t.mono}>Mnemo</Text><Text style={s.summary}>{shown(overall)}</Text></View>}</View>; // D-pad: sliders and half-point taps do not suit a remote, so TV shows the scores only
  const toggle = () => { if (!reduce) LayoutAnimation.configureNext(LayoutAnimation.create(400, LayoutAnimation.Types.easeInEaseOut, LayoutAnimation.Properties.opacity)); setOpen(!open); };
  return <View style={s.panel}>
    <View style={s.line}>
      {tmdb && <TmdbScore {...tmdb} />}
      <Pressable accessibilityRole="button" accessibilityLabel={`Your rating, ${shown(overall)}`} accessibilityState={{ expanded: open }} onPress={toggle} style={s.toggle}>
        <Text style={t.mono}>Mnemo</Text><Text style={s.summary}>{shown(overall)}</Text><Icon name="chevron" size={16} color={colors.dim} />
      </Pressable>
    </View>
    {open && <View style={{ marginTop: 6 }}>
      {show ? <>
        <OverallRow label="Overall" k={k} r={r} extra={<AverageButton label="Average of seasons" value={average([...new Set([...list, ...rated])].map(n => r.get(`${k}:s${n}`).overall))} empty="Rate a season first." notify={notify} onPress={v => r.change(k, 'overall', v)} />} />
        <Text style={[t.dim, { marginTop: 14 }]}>Rate by season</Text>
        <View style={s.seasons}>{list.map(n => <Chip key={n} small label={`Season ${n}${r.get(`${k}:s${n}`).overall > 0 ? ` · ${r.get(`${k}:s${n}`).overall.toFixed(1)}` : ''}`} selected={season === n} onPress={() => { setSeason(n); void r.refresh(`${k}:s${n}` as TitleKey); }} />)}</View>
        <OverallRow label={`Season ${season} overall`} k={seasonKey} r={r} extra={<AverageButton label="Average of categories" value={average(CATEGORIES.map(([field]) => r.get(seasonKey)[field]))} empty="Rate a category first." notify={notify} onPress={v => r.change(seasonKey, 'overall', v)} />} />
        <Categories k={seasonKey} r={r} />
      </> : <>
        <OverallRow label="Overall" k={k} r={r} extra={<AverageButton label="Average of categories" value={average(CATEGORIES.map(([field]) => r.get(k)[field]))} empty="Rate a category first." notify={notify} onPress={v => r.change(k, 'overall', v)} />} />
        <Categories k={k} r={r} />
      </>}
    </View>}
  </View>;
}

const s = themed(() => StyleSheet.create({
  panel: { marginTop: 22 }, line: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 26 }, tmdb: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 }, toggle: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10 },
  summary: { color: colors.text, fontFamily: fonts.mono, fontSize: 13 }, row: { marginTop: 14 }, head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
  label: { color: colors.muted, fontFamily: fonts.medium, fontSize: 13 }, tools: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }, out: { color: colors.dim, fontFamily: fonts.mono, fontSize: 12 },
  slider: { height: 44, marginHorizontal: -8 }, stepper: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4 },
  stepBtn: { width: 44, height: 44, borderRadius: radius.pill, backgroundColor: colors.chip, alignItems: 'center', justifyContent: 'center' }, stepOff: { opacity: 0.4 }, stepGlyph: { color: colors.text, fontFamily: fonts.mono, fontSize: 20 },
  bar: { flex: 1, height: 44, flexDirection: 'row', alignItems: 'center', gap: 4 }, seg: { flex: 1, height: 10, borderRadius: radius.pill, backgroundColor: colors.chip, overflow: 'hidden' }, fill: { height: 10, backgroundColor: colors.primary }, seasons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
}));
