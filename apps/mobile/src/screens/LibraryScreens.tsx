import type { ReactNode } from 'react';
import { RefreshControl, ScrollView, Text, View } from 'react-native';
import { isAndroidTv } from '../components/TvFocus';
import type { Item, Library } from '../lib/server';
import { titleShelves } from '../../../../packages/core/client/title-shelves.js';
import { titleKey } from '../../../../packages/core/client/library';
import { colors } from '../theme';
import { Chip, Pill, styles as t } from '../components/Matro';
import { FeaturedShelf, PosterCard, Shelf, type ArtProps } from '../components/LibraryParts';
import { FeaturedReel } from '../components/FeaturedReel';
import { ContinueRow } from '../components/ContinueRow';
import { content, type Layout } from './layout';
import { emptyState, welcomeBody } from '../lib/browse';

const kindNames = { show: ['Shows', 'show'], movie: ['Movies', 'title'] } as const;

/** Library / Movies / Shows / Folders: the artboard's chips, one level above the dock. */
export function LibraryChips({ tab, admin, onPick }: { tab: string; admin: boolean; onPick: (tab: string) => void }) {
  const chips = [['home', 'All'], ['movie', 'Movies'], ['show', 'Shows'], ...(admin ? [['folders', 'Folders']] : [])];
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -18 }} contentContainerStyle={{ paddingHorizontal: 18, gap: 8 }}>
    {chips.map(([id, label]) => <Chip key={id} label={label} selected={tab === id} onPress={() => onPick(id)} />)}
  </ScrollView>;
}

type HomeProps = ArtProps & { data: Library; groups: Item[][]; featured: Item[][]; continues: Item[]; layout: Layout; chips: ReactNode; refreshing: boolean; onRefresh: () => void;
  onPlay: (item: Item) => void; onOpen: (items: Item[]) => void; onRemoveContinue: (item: Item) => void; onSeeAll: (tab: string) => void; onAddFolder: () => void; onWhatToWatch?: () => void };
/** Home: reel first so Play is on screen, then Continue watching, What to watch, lists and one short shelf per kind. */
export function HomeView({ data, groups, featured, continues, layout, chips, refreshing, onRefresh, onPlay, onOpen, onRemoveContinue, onSeeAll, onAddFolder, onWhatToWatch, ...art }: HomeProps) {
  const shelves = (['show', 'movie'] as const).map(kind => ({ kind, all: groups.filter(items => items[0].kind === kind) })).filter(shelf => shelf.all.length);
  return <ScrollView contentContainerStyle={content(layout)} showsVerticalScrollIndicator={false} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.text} progressViewOffset={layout.top + 70} />}>
    <View style={{ marginBottom: 20 }}>{chips}</View>
    {!data.items.length && art.offline ? <View style={{ minHeight: 420, justifyContent: 'center', gap: 6 }}><Text accessibilityRole="header" style={t.subTitle}>{emptyState(0, false, true).heading}</Text><Text style={t.muted}>{emptyState(0, false, true).body}</Text></View>
    : !data.items.length ? <View style={{ minHeight: 420, justifyContent: 'center', gap: 18 }}><Text style={t.dim}>Matro · your library</Text><Text style={[t.display, { fontSize: 38, lineHeight: 40 }]}>Your collection.{'\n'}Your kind of player.</Text><Text style={t.muted}>{welcomeBody(data.user.role === 'admin')}</Text>{data.user.role === 'admin' && <Pill label="Add folder" icon="folder" onPress={onAddFolder} primary />}</View> : <>
      {isAndroidTv ? <FeaturedShelf {...art} data={data} groups={featured} onDetail={item => onOpen(groups.find(items => titleKey(items[0]) === titleKey(item)) || [item])} /> : <FeaturedReel key={`${art.base}:${featured.length}`} {...art} data={data} groups={featured} onPlay={onPlay} onDetail={item => onOpen(groups.find(items => titleKey(items[0]) === titleKey(item)) || [item])} />}
      <ContinueRow {...art} data={data} items={continues} onPlay={onPlay} onRemove={onRemoveContinue} />
      {onWhatToWatch && <Pill label="What to watch" icon="movies" onPress={onWhatToWatch} style={{ alignSelf: 'flex-start', marginBottom: 22 }} />}
      {titleShelves(groups, data.lists, titleKey).map(shelf => <Shelf key={shelf.id} title={shelf.name} count={shelf.groups.length} noun="titles" onSeeAll={() => onSeeAll('list:' + shelf.id)}>
        {shelf.groups.slice(0, 8).map(items => <PosterCard key={titleKey(items[0])} {...art} data={data} items={items} width={128} onPress={() => onOpen(items)} />)}
      </Shelf>)}
      {shelves.map(({ kind, all }) => <Shelf key={kind} title={kindNames[kind][0]} count={all.length} noun={kindNames[kind][0].toLowerCase()} onSeeAll={() => onSeeAll(kind)}>
        {all.slice(0, 8).map(items => <PosterCard key={titleKey(items[0])} {...art} data={data} items={items} width={128} onPress={() => onOpen(items)} />)}
      </Shelf>)}
    </>}
  </ScrollView>;
}
