import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Slider from '@react-native-community/slider';
import { Chip, Icon, Pill, styles as t } from './Matro';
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
/** Story, Acting, Ending, Enjoyment: ten half-point taps; tapping the score you gave clears it. */
function Ticks({ label, field, k, r }: { label: string; field: Exclude<Field, 'overall'>; k: TitleKey; r: Ratings }) {
  const value = r.get(k)[field];
  return <View style={s.row}>
    <View style={s.head}><Text style={s.label}>{label}</Text><Text style={s.out}>{shown(value)}</Text></View>
    <View style={s.ticks} accessibilityRole="radiogroup" accessibilityLabel={label}>{Array.from({ length: 10 }, (_, i) => {
      const point = (i + 1) / 2;
      return <Pressable key={point} accessibilityRole="button" accessibilityLabel={`${label} ${point.toFixed(1)} of 5`} accessibilityState={{ selected: value === point }} hitSlop={{ top: 6, bottom: 6 }} onPress={() => r.change(k, field, toggleTick(value, point))} style={s.tickHit}><View style={[s.tick, value >= point && s.tickOn]} /></Pressable>;
    })}</View>
  </View>;
}
const Categories = ({ k, r }: { k: TitleKey; r: Ratings }) => <>{CATEGORIES.map(([field, label]) => <Ticks key={field} label={label} field={field} k={k} r={r} />)}</>;
const AverageButton = ({ label, value, onPress, notify, empty }: { label: string; value: number | null; onPress: (v: number) => void; notify: (text: string) => void; empty: string }) =>
  <Pill compact label={label} onPress={() => value === null ? notify(empty) : onPress(value)} />;

/** "Your rating" on the title page: one line (your overall, tap to open) and the drawer with every scale. A film rates the title; a show rates the title overall and each season overall plus the four categories. */
export function MnemoRating({ k, show, seasons, initialSeason, r, notify }: { k: TitleKey; show: boolean; seasons: number[]; initialSeason?: number; r: Ratings; notify: (text: string) => void }) {
  const [open, setOpen] = useState(false), list = show ? (seasons.length ? seasons : [1]) : [];
  const [season, setSeason] = useState(initialSeason !== undefined && list.includes(initialSeason) ? initialSeason : list[0]);
  const overall = r.get(k).overall, seasonKey = `${k}:s${season}` as TitleKey;
  if (isAndroidTv) return overall > 0 ? <View style={s.panel}><Text style={t.mono}>Your rating</Text><Text style={s.summary}>{shown(overall)}</Text></View> : null; // D-pad: sliders and half-point taps do not suit a remote, so TV shows the score only
  return <View style={s.panel}>
    <Pressable accessibilityRole="button" accessibilityLabel="Your rating" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={s.toggle}>
      <Text style={[t.text, { flex: 1 }]}>Your rating</Text><Text style={s.summary}>{shown(overall)}</Text><Icon name="chevron" size={16} color={colors.dim} />
    </Pressable>
    {open && <View style={{ marginTop: 6 }}>
      {show ? <>
        <OverallRow label="Overall" k={k} r={r} extra={<AverageButton label="Average of seasons" value={average(list.map(n => r.get(`${k}:s${n}`).overall))} empty="Rate a season first." notify={notify} onPress={v => r.change(k, 'overall', v)} />} />
        <Text style={[t.dim, { marginTop: 14 }]}>Rate by season</Text>
        <View style={s.seasons}>{list.map(n => <Chip key={n} small label={`Season ${n}${r.get(`${k}:s${n}`).overall > 0 ? ` · ${r.get(`${k}:s${n}`).overall.toFixed(1)}` : ''}`} selected={season === n} onPress={() => { setSeason(n); void r.refresh(`${k}:s${n}` as TitleKey); }} />)}</View>
        <OverallRow label={`Season ${season} overall`} k={seasonKey} r={r} extra={<AverageButton label="Average" value={average(CATEGORIES.map(([field]) => r.get(seasonKey)[field]))} empty="Rate a category first." notify={notify} onPress={v => r.change(seasonKey, 'overall', v)} />} />
        <Categories k={seasonKey} r={r} />
      </> : <>
        <OverallRow label="Overall" k={k} r={r} extra={<AverageButton label="Average" value={average(CATEGORIES.map(([field]) => r.get(k)[field]))} empty="Rate a category first." notify={notify} onPress={v => r.change(k, 'overall', v)} />} />
        <Categories k={k} r={r} />
      </>}
    </View>}
  </View>;
}

const s = themed(() => StyleSheet.create({
  panel: { marginTop: 22, paddingLeft: 12, borderLeftWidth: 1, borderColor: colors.hairlineStrong }, toggle: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10 },
  summary: { color: colors.text, fontFamily: fonts.mono, fontSize: 13 }, row: { marginTop: 14 }, head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
  label: { color: colors.muted, fontFamily: fonts.medium, fontSize: 13 }, tools: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }, out: { color: colors.dim, fontFamily: fonts.mono, fontSize: 12 },
  slider: { height: 44, marginHorizontal: -8 }, ticks: { flexDirection: 'row', gap: 4, marginTop: 4 }, tickHit: { flex: 1, height: 44, justifyContent: 'center' },
  tick: { height: 10, borderRadius: radius.pill, backgroundColor: colors.chip }, tickOn: { backgroundColor: colors.primary }, seasons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
}));
