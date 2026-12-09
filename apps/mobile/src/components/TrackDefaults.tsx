import { Text, View } from 'react-native';
import { LANGUAGES, trackDefaults } from '../../../../packages/core/client/track-preferences.js';
import { languageName } from '../../../../packages/core/client/library';
import type { TrackDefaults } from '../lib/server';
import { styles as t } from './Matro';
import { Segmented } from './ThemeRow';

const modes = [['off', 'Off'], ['forced', 'Forced only'], ['always', 'Always']] as const;
/** Where a title nothing was chosen for starts. Choices made for a show in the player still win. */
export function TrackDefaultsRows({ value, onChange, disabled }: { disabled: boolean; value: ReturnType<typeof trackDefaults>; onChange: (value: TrackDefaults) => void }) {
  const languages = (label: string, selected: string, pick: (code: string) => void, blank: string) => <Segmented scroll label={label} disabled={disabled} value={selected} onChange={pick} options={[['', blank], ...LANGUAGES.map((code): [string, string] => [code, languageName(code)])]} />;
  return <View style={{ gap: 10 }}>
    <Text style={t.dim}>Audio</Text>
    {languages('Audio', value.audio, audio => onChange({ ...value, audio }), 'Original audio')}
    <Text style={[t.dim, { marginTop: 4 }]}>Subtitles</Text>
    <Segmented label="Subtitles" disabled={disabled} value={value.subtitles} onChange={subtitles => onChange({ ...value, subtitles })} options={modes.map(([mode, label]): [typeof mode, string] => [mode, label])} />
    {value.subtitles === 'always' && languages('Subtitle language', value.subtitleLanguage, subtitleLanguage => onChange({ ...value, subtitleLanguage }), 'Choose…')}
  </View>;
}
