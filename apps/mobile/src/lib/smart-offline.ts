import AsyncStorage from '@react-native-async-storage/async-storage';
import { recoveryScope } from './storage';
import { editSmart, offlineAccount, smartKey } from './offline-storage';
import { editQueue, isSaved, removeOffline, saveOfflineBatch, savedBytes, savedTitles } from './offline';
import { planSmart, NO_SMART, sameSmartRule, type SmartSettings } from '../../../../packages/core/client/smart-plan.js';
import type { Library, MatroUser } from './server';
import { groupLibrary, titleKey } from '../../../../packages/core/client/library';

const key = (base: string, user: MatroUser) => smartKey(offlineAccount(base, user));
export async function loadSmart(base: string, user: MatroUser): Promise<SmartSettings> {
  try {
    const saved = JSON.parse(await AsyncStorage.getItem(key(base, user)) || 'null');
    if (saved && typeof saved.rules === 'object') return { rules: saved.rules, capBytes: typeof saved.capBytes === 'number' ? saved.capBytes : null };
  } catch { /* A damaged setting is the same as no setting. */ }
  return NO_SMART;
}
export const saveSmart = (base: string, user: MatroUser, settings: SmartSettings) => editQueue(() => editSmart(AsyncStorage, offlineAccount(base, user), previous => {
  // As on the web, changing or stopping a show's rule brings its cancelled episodes back; the cap leaves them skipped.
  const unchanged = ([, batch]: [string, string]) => {
    const show = batch.slice('smart:'.length);
    return sameSmartRule(previous.rules?.[show], settings.rules[show]);
  };
  return { ...settings, skipped: Object.fromEntries(Object.entries(previous.skipped ?? {}).filter(unchanged)) };
}));

const running = new Map<string, Promise<{ capped: number }>>();
/** Applies the "keep the next episodes" rules to the library the server just sent. Safe to call often: it only adds what is missing and removes what is watched. */
export function reconcileSmart(base: string, data: Library, settings: SmartSettings, active: () => boolean) {
  const scope = recoveryScope(base, data.user);
  const pending = (running.get(scope) ?? Promise.resolve()).catch(() => {}).then(async () => {
    if (!active()) return { capped: 0 };
    const records = await savedTitles(base, data.user);
    // A capped save holds only what is on disk; its prepared size is the estimate for trying it again.
    const held = records.map(record => {
      const bytes = savedBytes(record);
      return { id: record.id, batch: record.batch, bytes: record.capped ? bytes : Math.max(record.size || 0, bytes), complete: isSaved(record), capped: record.capped };
    });
    const cappedSize = new Map(records.flatMap(record => record.capped ? [[record.id, record.size] as const] : []));
    const shows = Object.fromEntries(groupLibrary(data.items).filter(group => group[0].kind === 'show').map(group => [titleKey(group[0]), group]));
    const account = offlineAccount(base, data.user);
    const stored = await editSmart(AsyncStorage, account);
    const plan = planSmart({ shows, progress: data.progress, preferences: data.preferences, settings, held, skipped: new Set<string>(Object.keys(stored.skipped || {})), estimate: item => cappedSize.get(item.id) });
    const showById = new Map(data.items.map(item => [item.id, titleKey(item)]));
    // Queue edits and rule updates take turns, so this snapshot stays current through the mutation.
    const check = (removing: boolean) => async () => {
      const current = await editSmart(AsyncStorage, account);
      return (id: string) => {
        const show = showById.get(id);
        const rule = show === undefined ? undefined : current.rules?.[show];
        if (!active() || !rule || show === undefined || Object.hasOwn(current.skipped ?? {}, id)) return false;
        if (removing) return rule.removeWatched;
        return sameSmartRule(rule, settings.rules[show]) && (current.capBytes ?? null) === settings.capBytes;
      };
    };
    for (const id of plan.remove) {
      if (!active()) return { capped: 0 };
      await removeOffline(base, data.user, id, { smartOnly: true, checkSmart: check(true) });
    }
    for (const group of groupLibrary(plan.save)) {
      if (!active()) return { capped: 0 };
      const batch = { id: `smart:${titleKey(group[0])}`, label: `Keeping ${group[0].group} ready` };
      await saveOfflineBatch(base, data.user, group, item => item.title, { batch, retrying: cappedSize, checkSmart: check(false) });
    }
    return { capped: plan.capped };
  }).finally(() => { if (running.get(scope) === pending) running.delete(scope); });
  running.set(scope, pending);
  return pending;
}
