import { useEffect } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import type { Metadata, MnemoStatus, Rating, TitleKey } from '../lib/server';
import { imdbUrl, mnemoTitleUrls, ratedSeasons, safeWebUrl, seasonList, titleKeyFor, tmdbUrl } from '../lib/mnemo';
import { useRatings } from '../lib/useRatings';
import { themed } from '../theme';
import { Pill } from './Matro';
import { MnemoRating } from './MnemoRating';

export type RateProps = { accountId: number; status?: MnemoStatus; ratings?: Record<string, Rating>; onRating: (key: TitleKey, rating: Rating | null) => void; onStatus: (status: MnemoStatus) => void; notify: (text: string) => void };
const noop = () => {};

/** IMDb and TMDB links from the title's metadata, the Mnemo button (linked accounts only) and "Your rating". Ratings work without a link; everything here is absent for a title with no TMDB id. */
export function TitleLinks({ base, meta, show, seasons, initialSeason, rate, notify }: { base: string; meta: Metadata; show: boolean; seasons: number[]; initialSeason?: number; rate?: RateProps; notify: (text: string) => void }) {
  const key = titleKeyFor(meta, show), linked = !!rate?.status?.linked && !!key;
  const ratings = useRatings({ base, accountId: rate?.accountId ?? 0, initial: rate?.ratings, linked, onChange: rate?.onRating ?? noop, onStatus: rate?.onStatus ?? noop, notify: rate?.notify ?? notify });
  // The season list as Mnemo has it: TMDB's count, owned seasons and any season with a synced rating.
  const rated = key && show ? ratedSeasons(key, rate?.ratings) : [], all = show ? seasonList((meta as { seasonCount?: unknown }).seasonCount, seasons, rated) : seasons;
  const { refresh } = ratings, first = initialSeason ?? all[0];
  useEffect(() => {
    if (!key || !linked) return;
    void refresh(key);
    if (show && first !== undefined) void refresh(`${key}:s${first}` as TitleKey);
  }, [key, linked, show, first, refresh]);
  if (!key) return null;
  const overall = ratings.get(key).overall, imdb = imdbUrl(meta.imdbId), tmdb = tmdbUrl(key);
  const open = (url: string | null) => { const safe = safeWebUrl(url); if (safe) void Promise.resolve().then(() => Linking.openURL(safe)).catch(() => notify('Couldn’t open that link.')); else notify('Couldn’t open that link.'); };
  const mnemo = () => {
    if (!rate?.status) return;
    const urls = mnemoTitleUrls(rate.status.webUrl, key);
    // The app when it is installed (the link has no handler otherwise), the web page when not and the server gave a usable address.
    const web = () => urls.web ? Linking.openURL(urls.web) : Promise.reject(new Error('No Mnemo address.'));
    void Promise.resolve().then(() => urls.app ? Linking.openURL(urls.app) : web()).catch(web).catch(() => notify('Couldn’t open Mnemo.'));
  };
  return <>
    <View style={s.links}>
      {imdb ? <Pill compact label="IMDb" accessibilityLabel="Open on IMDb" onPress={() => open(imdb)} /> : null}
      <Pill compact label="TMDB" accessibilityLabel="Open on TMDB" onPress={() => open(tmdb)} />
      {linked && <Pill compact label={overall > 0 ? `Mnemo · ${overall.toFixed(1)}` : 'Mnemo'} accessibilityLabel={overall > 0 ? `Open in Mnemo. You rated it ${overall.toFixed(1)}` : 'Open in Mnemo'} onPress={mnemo} />}
    </View>
    {rate && <MnemoRating k={key} show={show} seasons={all} rated={rated} initialSeason={initialSeason} r={ratings} notify={rate.notify} />}
  </>;
}
const s = themed(() => StyleSheet.create({ links: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 14 } }));
