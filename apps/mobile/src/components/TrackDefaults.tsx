import { ScrollView, Text, View } from 'react-native';
import { LANGUAGES, trackDefaults } from '../../../../packages/core/client/track-preferences.js';
import { languageName } from '../../../../packages/core/client/library';
import type { TrackDefaults } from '../lib/server';
import { Pill, styles as t } from './Matro';

const modes = [['off', 'Off'], ['forced', 'Forced only'], ['always', 'Always']] as const;
/** Where a title nothing was chosen for starts. Choices made for a show in the player still win. */
export function TrackDefaultsRows({ value, onChange, disabled }: { disabled: boolean; value: ReturnType<typeof trackDefaults>; onChange: (value: TrackDefaults) => void }) {
  const languages = (selected: string, pick: (code: string) => void, blank: string) => <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
    {[['', blank], ...LANGUAGES.map(code => [code, languageName(code)])].map(([code, label]) => <Pill key={code} compact disabled={disabled} primary={selected === code} selected={selected === code} label={label} onPress={() => pick(code)} />)}
  </ScrollView>;
  return <View style={{ gap: 8 }}>
    <Text style={t.muted}>Audio</Text>
    {languages(value.audio, audio => onChange({ ...value, audio }), 'Original audio')}
    <Text style={t.muted}>Subtitles</Text>
    <View style={[t.row, { gap: 8 }]}>{modes.map(([mode, label]) => <Pill key={mode} compact disabled={disabled} primary={value.subtitles === mode} selected={value.subtitles === mode} label={label} onPress={() => onChange({ ...value, subtitles: mode })} />)}</View>
    {value.subtitles === 'always' && languages(value.subtitleLanguage, subtitleLanguage => onChange({ ...value, subtitleLanguage }), 'Choose…')}
  </View>;
}
