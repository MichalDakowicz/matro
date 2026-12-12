// Which audio and subtitle track a title opens with. A choice made for that show or film always wins; the account's
// defaults (preferences.trackDefaults) only decide titles nothing has been chosen for yet. Shared by every player.
import { canonicalSubtitleIndex } from './subtitle-index.js';
import { NEAR_END_CHOICES } from './watch-progress.js';

export const SUBTITLE_MODES = ['off', 'forced', 'always'];
export const LANGUAGES = 'en ja pl de fr es it pt ru uk cs sk hu ro nl sv no da fi el tr he ar zh ko hi th vi id bg hr sr sl lt lv et ca fa'.split(' ');
const TABLE = 'en eng,ja jpn,pl pol,de ger deu,fr fre fra,es spa,it ita,pt por,ru rus,uk ukr,cs cze ces,sk slo slk,hu hun,ro rum ron,nl dut nld,sv swe,no nor nob nno,da dan,fi fin,el gre ell,tr tur,he heb,ar ara,zh chi zho,ko kor,hi hin,th tha,vi vie,id ind,bg bul,hr hrv,sr srp,sl slv,lt lit,lv lav,et est,ca cat,fa per fas'.split(',');
const TO2 = new Map(TABLE.flatMap(row => { const [two, ...threes] = row.split(' '); return [[two, two], ...threes.map(three => [three, two])]; }));
// ffprobe reports 3-letter codes; the server and the settings use 2-letter ones.
export function normalizeLanguage(code) {
  const base = String(code || '').trim().toLowerCase().split(/[-_]/)[0];
  return !/^[a-z]{2,3}$/.test(base) || ['und', 'unk', 'mis', 'zxx'].includes(base) ? 'und' : TO2.get(base) || base;
}
export function trackDefaults(preferences) {
  const value = preferences?.trackDefaults || {}, language = code => { const normal = normalizeLanguage(code); return normal === 'und' ? '' : normal; };
  return { audio: language(value.audio), subtitles: SUBTITLE_MODES.includes(value.subtitles) ? value.subtitles : 'off', subtitleLanguage: language(value.subtitleLanguage) };
}
export function matchTrack(tracks, choice) {
  if (!choice) return null;
  const score = t => Number(t.title === choice.title) * 4 + Number(t.channels === choice.channels) * 2 + Number(t.codec === choice.codec);
  return tracks.filter(t => t.language === choice.language).sort((a, b) => score(b) - score(a))[0] || null;
}
const isForced = t => !!t.forced || /\bforced\b/i.test(t.title || '');
const isSdh = t => !!t.sdh || /\b(sdh|hi|captions?)\b/i.test(t.title || '');
const inLanguage = (tracks, language) => language ? tracks.filter(t => normalizeLanguage(t.language) === language) : [];
// The preferred audio language, the default or the first track. `defaults` is the result of trackDefaults().
export function pickAudio(tracks, defaults) {
  const wanted = inLanguage(tracks, defaults.audio);
  return (wanted.find(t => t.default) || wanted[0] || tracks.find(t => t.default) || tracks[0])?.index ?? null;
}
// off: nothing. forced: only forced tracks, in the audio's language (or the subtitle language). always: a full track in
// the subtitle language, preferring plain over SDH, then forced.
export function pickSubtitle(tracks, audioTrack, defaults) {
  const usable = tracks.filter(t => t.text || t.bitmap);
  if (defaults.subtitles === 'forced') {
    const forced = usable.filter(isForced);
    return (inLanguage(forced, normalizeLanguage(audioTrack?.language))[0] || inLanguage(forced, defaults.subtitleLanguage)[0])?.index ?? null;
  }
  if (defaults.subtitles !== 'always') return null;
  const wanted = inLanguage(usable, defaults.subtitleLanguage);
  return (wanted.find(t => !isForced(t) && !isSdh(t)) || wanted.find(t => !isForced(t)) || wanted[0])?.index ?? null;
}
// Whether a saved copy (its audio tracks and text subtitles) holds the tracks this title opens with, so it can play
// instead of the stream. saved and full: { audio, subtitles }. Shared by the Android and web players. `canSwitch`: the
// player can pick among several saved audio tracks; otherwise only the first one plays.
export function savedServes(saved, full, choice, preferences, canSwitch = true) {
  if (choice?.audioDelay) return false; // A saved copy plays the file as it is, so only the stream can shift the sound.
  const { audio, subtitle } = initialTracks(full, choice, preferences);
  const kept = canSwitch ? saved.audio : saved.audio.slice(0, 1);
  return (audio === null ? kept.length === 0 : kept.some(track => track.index === audio)) && (subtitle === null || saved.subtitles.some(t => canonicalSubtitleIndex(t) === subtitle));
}
// A save starts with the tracks the player would open: that audio, and the subtitle burned in only when it is a bitmap.
export function offlineStart(details, choice, preferences) {
  const { audio, subtitle } = initialTracks(details, choice, preferences);
  return { audio, burn: details.subtitles.some(t => t.index === subtitle && t.bitmap) ? subtitle : null };
}
// The per-title choice to remember when a save leaves that start, so streaming opens with the same tracks.
export function offlineTrackPatch(details, start, picked) {
  const pick = track => track ? { language: track.language, title: track.title, codec: track.codec, channels: track.channels } : null;
  const patch = {};
  if ((picked.audio ?? null) !== start.audio) patch.audio = pick(details.audio.find(t => t.index === picked.audio));
  if ((picked.burn ?? null) !== start.burn) Object.assign(patch, picked.burn == null ? { off: true } : { subtitle: pick(details.subtitles.find(t => t.index === picked.burn)), off: false });
  return Object.keys(patch).length ? patch : null;
}
// details: { audio, subtitles }. choice: this title's saved choice (undefined if none).
export function initialTracks({ audio, subtitles }, choice, preferences) {
  const defaults = trackDefaults(preferences);
  const chosen = choice?.audio !== undefined
    ? matchTrack(audio, choice.audio)?.index ?? pickAudio(audio, { audio: '' })
    : pickAudio(audio, defaults);
  const subtitle = choice?.off ? null
    : choice?.subtitle !== undefined ? matchTrack(subtitles.filter(t => t.text || t.bitmap), choice.subtitle)?.index ?? null
      : pickSubtitle(subtitles, audio.find(t => t.index === chosen), defaults);
  return { audio: chosen, subtitle };
}
// A preferences patch over the saved preferences: per-title track choices merge key by key, `tracks: null` clears them.
// The server applies patches with this; a client talking to an older server, which replaces preferences whole, sends the merged result.
export function mergePreferences(previous, patch) {
  const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
  const { tracks, subtitles, editions, nearEndMinutes, ...fields } = patch;
  const preferences = { ...previous, ...fields };
  if (Object.hasOwn(patch, 'nearEndMinutes') && NEAR_END_CHOICES.includes(nearEndMinutes)) {
    preferences.nearEndMinutes = nearEndMinutes;
  }
  if (tracks === null) delete preferences.tracks;
  else if (isObject(tracks)) {
    preferences.tracks = { ...previous.tracks, ...Object.fromEntries(Object.entries(tracks).filter(([, choice]) => isObject(choice))
      .map(([key, choice]) => [key, { ...previous.tracks?.[key], ...choice }])) };
  }
  // Which edition of a title plays: one item ID per edition group.
  if (isObject(editions)) preferences.editions = { ...previous.editions, ...Object.fromEntries(Object.entries(editions).filter(([, id]) => typeof id === 'string')) };
  if (isObject(subtitles)) preferences.subtitles = { ...previous.subtitles, ...subtitles };
  return preferences;
}
