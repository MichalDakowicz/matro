import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { normalizeLanguage } from '../../../../packages/core/client/track-preferences.js';
import { styles as t } from '../components/Matro';
import { LANGUAGES, languageName } from '../lib/languages';
import { findSubtitles, saveFoundSubtitle, type FoundSubtitle } from '../lib/admin';
import { colors } from '../theme';
import { Chip, ChipRow, Section } from './sheetParts';
import { failure } from '../lib/network-errors';

export function SubtitleSearch({ base, id, accountId, currentLanguage, onSaved, onBack }: {
  base: string; id: string; accountId: number; currentLanguage?: string; onSaved: (id: number) => Promise<void>; onBack: () => void;
}) {
  const preferred = normalizeLanguage(currentLanguage);
  const [language, setLanguage] = useState(preferred === 'und' ? 'en' : preferred);
  const [results, setResults] = useState<FoundSubtitle[] | null>(null);
  const [pending, setPending] = useState<'search' | 'save' | null>(null), [error, setError] = useState('');
  const languages = LANGUAGES.some(([code]) => code === language) ? LANGUAGES : [[language, languageName(language)], ...LANGUAGES];
  const run = async (mode: 'search' | 'save', action: () => Promise<void>) => {
    if (pending) return;
    setError(''); setPending(mode);
    try { await action(); }
    catch (error) { setError(failure(error, 'Could not reach OpenSubtitles.')); }
    finally { setPending(null); }
  };
  return <ScrollView showsVerticalScrollIndicator={false}>
    <Chip label="Back to subtitles" onPress={onBack} disabled={pending === 'save'} />
    <Section title="Language"><ChipRow>{languages.map(([code, label]) => <Chip key={code} label={label} selected={language === code} disabled={!!pending}
      onPress={() => { setLanguage(code); setResults(null); setError(''); }} />)}</ChipRow></Section>
    <Chip label="Search OpenSubtitles" disabled={!!pending} onPress={() => void run('search', async () => {
      setResults(null);
      setResults(await findSubtitles(base, id, accountId, language));
    })} />
    {pending ? <Text accessibilityLiveRegion="polite" style={t.muted}>{pending === 'search' ? 'Searching OpenSubtitles…' : 'Saving subtitles…'}</Text> : null}
    {error ? <Text accessibilityRole="alert" style={[t.muted, { color: colors.warn }]}>{error}</Text> : null}
    {results?.length === 0 ? <Text style={t.dim}>No subtitles found.</Text> : null}
    {results?.map(result => <View key={result.token} style={{ gap: 6, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.hairline }}>
      <Text style={t.text}>{result.name}</Text>
      <Text style={t.dim}>{languageName(result.language)}{result.kind === 'forced' ? ' · Forced only' : result.kind === 'sdh' ? ' · SDH / captions' : ''}</Text>
      <Chip label="Use subtitle" accessibilityLabel={`Use ${result.name}`} disabled={!!pending} onPress={() => void run('save', async () => {
        await onSaved(await saveFoundSubtitle(base, id, accountId, result.token));
      })} />
    </View>)}
  </ScrollView>;
}
