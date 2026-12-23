import { useEffect, useRef, useState } from 'react';
import { Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { episodeCode } from '../../../../packages/core/client/library';
import { trackDefaults } from '../../../../packages/core/client/track-preferences.js';
import { Pill, styles as t } from '../components/Matro';
import { OpenSubtitlesAccount } from '../components/OpenSubtitlesAccount';
import { FocusPressable as Pressable } from '../components/TvFocus';
import { findSubtitles, saveFoundSubtitle } from '../lib/admin';
import { subtitleAccount } from '../lib/account-host';
import { exclusive } from '../lib/exclusive';
import { nothingFound, OFFLINE_SEARCH, resultMeta, searchProblem, startLanguage, type AddedTrack, type FoundSubtitle, type Searched, type SearchProblem } from '../lib/find-subtitles';
import { LANGUAGES, languageName } from '../lib/languages';
import type { Item, MatroUser, Preferences } from '../lib/server';
import { keepOnPhone } from '../lib/subtitle-uploads';
import { colors, fonts, themed } from '../theme';
import { Field } from '../ui';
import { Chip } from './sheetParts';

type Props = {
  base: string; item: Item; name: string; user: MatroUser; preferences: Preferences; offline?: boolean;
  /** Uses the added subtitle and says what happened. `open` is false when the sheet was closed meanwhile. */
  onAdded: (track: AddedTrack, open: boolean) => Promise<string> | string;
  /** Says what the closed sheet no longer can. */ toast: (text: string) => void; onAddFile: () => void;
};

function Quiet({ label, onPress, role = 'button' }: { label: string; onPress: () => void; role?: 'button' | 'link' }) {
  return <Pressable accessibilityRole={role} onPress={onPress} style={({ pressed }) => [s.quiet, pressed && { opacity: .68 }]}><Text style={t.muted}>{label}</Text></Pressable>;
}

/** Find subtitles for one film or episode: the body of the sheet on the title page and in the player. */
export function SubtitleSearch({ base, item, name, user, preferences, offline, onAdded, toast, onAddFile }: Props) {
  const [preset] = useState(() => startLanguage(trackDefaults(preferences).subtitleLanguage, Intl.DateTimeFormat().resolvedOptions().locale));
  // Every change to the query is a new search; the answer to an older one is dropped.
  const [query, setQuery] = useState({ language: preset, title: '' });
  const [found, setFound] = useState<{ results: FoundSubtitle[]; searched?: Searched } | null>(null), [problem, setProblem] = useState<SearchProblem | null>(null);
  const [adding, setAdding] = useState(''), [added, setAdded] = useState<string[]>([]), [note, setNote] = useState('');
  const [typed, setTyped] = useState(''), [typing, setTyping] = useState(false), [account, setAccount] = useState<'closed' | 'open'>('closed'), [signedIn, setSignedIn] = useState(false);
  const once = useRef(exclusive()).current, owner = user.role === 'admin', open = useRef(true);
  useEffect(() => { open.current = true; return () => { open.current = false; }; }, []);
  useEffect(() => {
    if (offline) return;
    let stale = false;
    setFound(null); setProblem(null); setNote(''); setAccount('closed');
    findSubtitles(base, item.id, user.id, query.language, query.title).then(
      answer => {
        if (stale) return;
        setFound(answer);
        if (!answer.results.length && answer.searched) { setTyping(true); setTyped(text => text || answer.searched!.title); }
      },
      error => { if (!stale) setProblem(searchProblem(error, owner)); });
    return () => { stale = true; };
  }, [base, item.id, user.id, owner, offline, query]);
  // The sign-in is only offered to a head account that has none yet.
  useEffect(() => {
    if (!problem?.signIn) return;
    let stale = false;
    subtitleAccount(base, user.id).then(status => { if (!stale) setSignedIn(!!status.account && !status.account.refused); }, () => {});
    return () => { stale = true; };
  }, [base, user.id, problem]);
  const add = (result: FoundSubtitle) => void once(async () => {
    setAdding(result.token); setProblem(null); setNote('');
    try {
      const track = await saveFoundSubtitle(base, item.id, user.id, result.token);
      const kept = await keepOnPhone(base, user, item.id, track);
      setAdded(list => [...list, result.token]);
      const said = await onAdded(track, open.current);
      const text = kept ? said : 'Added, but the copy saved on this phone did not get it.';
      if (open.current) setNote(text); else if (!kept) toast(text);
    } catch (error) {
      const failed = searchProblem(error, owner);
      if (open.current) setProblem(failed); else toast(`Couldn’t add the subtitles. ${failed.text}`);
    }
    finally { setAdding(''); }
  });
  const search = () => { if (typed.trim()) setQuery({ ...query, title: typed.trim() }); };
  const languages = [...LANGUAGES].sort(([a], [b]) => Number(b === preset) - Number(a === preset));
  if (!languages.some(([code]) => code === preset)) languages.unshift([preset, languageName(preset)]);
  const offerSignIn = problem?.signIn && !signedIn;
  return <View style={{ gap: 12 }}>
    <Text accessibilityRole="header" numberOfLines={2} style={t.muted}>{item.kind === 'show' ? `${name} · ${episodeCode(item)}` : name}</Text>
    {offline ? <Text accessibilityRole="alert" style={t.muted}>{OFFLINE_SEARCH}</Text> : <>
      <Text style={t.dim}>Subtitle language</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8 }}>
        {languages.map(([code, label]) => <Chip key={code} label={label} selected={query.language === code} disabled={!!adding} onPress={() => setQuery({ ...query, language: code })} />)}
      </ScrollView>
      <View style={s.list}>
        {adding ? <Text accessibilityLiveRegion="polite" style={t.muted}>Adding…</Text> : null}
        {!found && !problem ? <Text accessibilityLiveRegion="polite" style={t.muted}>Searching OpenSubtitles…</Text> : null}
        {problem ? <Text accessibilityRole="alert" style={[t.muted, { color: colors.warn }]}>{problem.text}</Text> : null}
        {problem?.retry ? <Quiet label="Try again" onPress={() => setQuery({ ...query })} /> : null}
        {problem?.settings ? <Quiet label="Open settings" onPress={() => setAccount('open')} /> : null}
        {offerSignIn ? <Quiet label="Sign in to OpenSubtitles for more downloads" onPress={() => setAccount('open')} /> : null}
        {account === 'open' ? <OpenSubtitlesAccount base={base} accountId={user.id} onSignedIn={() => setQuery({ ...query })} /> : null}
        {note ? <Text accessibilityLiveRegion="polite" style={t.muted}>{note}</Text> : null}
        {found && !found.results.length ? <Text accessibilityLiveRegion="polite" style={t.muted}>{nothingFound(found.searched)}</Text> : null}
        {found?.results.map(result => {
          const state = adding === result.token ? 'Adding' : added.includes(result.token) ? 'Added' : 'Add';
          const meta = resultMeta(result);
          return <Pressable key={result.token} accessibilityRole="button" accessibilityLabel={[state, result.name, meta].join(', ')}
            accessibilityState={{ disabled: !!adding || state === 'Added', busy: state === 'Adding' }}
            // The row being added stays enabled so a TV remote keeps its focus; a second press is dropped.
            disabled={state === 'Added' || (!!adding && state !== 'Adding')} onPress={() => add(result)}
            style={({ pressed }) => [s.row, pressed && { opacity: .68 }, !!adding && state !== 'Adding' && { opacity: .4 }]}>
            <View style={{ flex: 1, gap: 2 }}><Text numberOfLines={2} style={t.text}>{result.name}</Text><Text style={t.dim}>{meta}</Text></View>
            <Text accessibilityLiveRegion="polite" style={s.state}>{state}</Text>
          </Pressable>;
        })}
      </View>
      {problem?.off ? null : typing ? <View style={{ gap: 8 }}>
        <Field accessibilityLabel="Title to search for" placeholder="Title to search for" value={typed} onChangeText={setTyped} maxLength={200} returnKeyType="search" onSubmitEditing={search} />
        <Pill label="Search" disabled={!!adding || !typed.trim()} onPress={search} style={{ alignSelf: 'flex-start' }} />
      </View>
        // An older server ignores a typed title.
        : found?.searched || problem?.retry ? <Quiet label="Search another title" onPress={() => setTyping(true)} /> : null}
    </>}
    <Quiet label="Add a file instead" onPress={onAddFile} />
    <Quiet role="link" label="Subtitles provided by OpenSubtitles.com" onPress={() => void Linking.openURL('https://www.opensubtitles.com').catch(() => setNote('Couldn’t open that link.'))} />
  </View>;
}

const s = themed(() => StyleSheet.create({
  list: { minHeight: 168, gap: 4 },
  row: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.hairline },
  state: { color: colors.muted, fontFamily: fonts.medium, fontSize: 12 },
  quiet: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
}));
