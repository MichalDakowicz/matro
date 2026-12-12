import { createContext, useContext } from 'react';
import { Pill } from './Matro';

/** Where Back goes from a page opened from another one: the parent's name and the way there. Null on the dock's own pages. */
export type BackTarget = { label: string; onBack: () => void } | null;
export const BackContext = createContext<BackTarget>(null);

/** The "‹ Parent" pill at the head of a pushed page. It sits in the page's own scroll content, so it scrolls away with the heading. */
export function BackRow() {
  const back = useContext(BackContext);
  if (!back) return null;
  return <Pill compact label={`‹ ${back.label}`} accessibilityLabel={`Back to ${back.label}`} onPress={back.onBack} style={{ alignSelf: 'flex-start', marginBottom: 14 }} />;
}
