import { ScrollView, View } from 'react-native';
import { SUBTITLE_KINDS, type SubtitleKind } from '../lib/admin';
import { LANGUAGES } from '../lib/languages';
import { Field } from '../ui';
import { Chip, SectionLabel, styles as t } from './Matro';

export function SubtitleFields({ name, setName, language, setLanguage, kind, setKind }: {
  name: string; setName: (value: string) => void;
  language: string; setLanguage: (value: string) => void;
  kind: SubtitleKind; setKind: (value: SubtitleKind) => void;
}) {
  return <>
    <SectionLabel>Name shown to everyone</SectionLabel>
    <Field accessibilityLabel="Subtitle name" value={name} onChangeText={setName} maxLength={60} placeholder="e.g. English (fan-timed)" />
    <SectionLabel>Language</SectionLabel>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -22 }} contentContainerStyle={{ gap: 8, paddingHorizontal: 22 }}>{LANGUAGES.map(([code, label]) => <Chip key={code} small label={label} selected={language === code} onPress={() => setLanguage(code)} />)}</ScrollView>
    <SectionLabel>Type</SectionLabel>
    <View style={[t.row, { flexWrap: 'wrap' }]}>{SUBTITLE_KINDS.map(([value, label]) => <Chip key={value} small label={label} selected={kind === value} onPress={() => setKind(value)} />)}</View>
  </>;
}
