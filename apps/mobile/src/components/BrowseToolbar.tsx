import { useState } from 'react';
import { ScrollView } from 'react-native';
import { sortOptions, type Sort } from '../lib/browse';
import { Chip, Pill, Row, Sheet } from './Matro';

/** The row under the status chips: sort, genre and, for movies, the short-film toggle. */
export function BrowseToolbar({ sort, onSort, genre, genres, onGenre, short, onShort }: { sort: Sort; onSort: (sort: Sort) => void; genre: string; genres: string[]; onGenre: (genre: string) => void; short: boolean; onShort?: () => void }) {
  const [open, setOpen] = useState<'sort' | 'genre' | null>(null), close = () => setOpen(null);
  return <>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -18, marginTop: 10 }} contentContainerStyle={{ paddingHorizontal: 18, gap: 8, alignItems: 'center' }}>
      <Pill compact label={`Sort: ${sortOptions.find(([value]) => value === sort)![1]}`} onPress={() => setOpen('sort')} />
      {genres.length > 0 && <Pill compact label={`Genre: ${genre || 'All'}`} onPress={() => setOpen('genre')} />}
      {onShort && <Chip small label="Under 40 minutes" selected={short} onPress={onShort} />}
    </ScrollView>
    <Sheet visible={open === 'sort'} onClose={close} title="Sort">
      {sortOptions.map(([value, label]) => <Row key={value} label={label} selected={sort === value} onPress={() => { onSort(value); close(); }} />)}
    </Sheet>
    <Sheet visible={open === 'genre'} onClose={close} title="Genre">
      {['', ...genres].map(name => <Row key={name} label={name || 'All'} selected={genre === name} onPress={() => { onGenre(name); close(); }} />)}
    </Sheet>
  </>;
}
