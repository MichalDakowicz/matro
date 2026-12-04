import { colors } from '../theme';

/** One hairline-topped row, shared by the account page's lists. */
export const hairlineRow = { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 12, borderTopWidth: 1, borderTopColor: colors.hairline, flexWrap: 'wrap' } as const;
