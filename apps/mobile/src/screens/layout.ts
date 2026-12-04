import { dock, dockBottom } from '../theme';

export type Layout = { top: number; bottom: number };
export const content = (insets: Layout) => ({ paddingTop: insets.top + 76, paddingBottom: dockBottom(insets.bottom) + dock.height + 40, paddingHorizontal: 18 });
