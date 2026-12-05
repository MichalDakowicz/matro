import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert, AppState, Linking, Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import * as Notifications from 'expo-notifications';
import { requestAlertKind } from './movie-request-alerts';
import { plainNotice } from '../../../../packages/core/client/playback-status.js';

const channelId = 'offline-downloads';
const batteryPromptKey = 'matro:offline:battery-prompt';
type KeepAlive = {
  show(title: string, text: string, percent: number): boolean;
  hide(): void;
  addListener?(event: 'onServiceTimeout', listener: () => void): { remove(): void };
  isIgnoringBatteryOptimizations?(): boolean;
};
const keepAlive = Platform.OS === 'android' ? requireOptionalNativeModule<KeepAlive>('MatroKeepAlive') : null;
type Row = { title: string; text: string; percent: number };
const rows = new Map<string, Row>();
const holds = new Set<symbol>();
const timeoutListeners = new Set<() => void>();
let shown = '', timedOut = false;
let permission: Promise<boolean> | undefined;
let checkingBattery = false, offeredBatterySettings = false;

Notifications.setNotificationHandler({
  handleNotification: async notification => {
    const request = notification.request.content.data?.kind === requestAlertKind;
    return { shouldShowBanner: request, shouldShowList: true, shouldPlaySound: request, shouldSetBadge: false };
  },
});
function allowed() {
  permission ??= (async () => {
    if (Platform.OS === 'android') await Notifications.setNotificationChannelAsync(channelId, {
      name: 'Offline downloads', importance: Notifications.AndroidImportance.LOW, showBadge: false,
    });
    const current = await Notifications.getPermissionsAsync();
    if (!current.granted && current.canAskAgain && AppState.currentState !== 'active') {
      permission = undefined;
      return false;
    }
    const granted = current.granted || (current.canAskAgain && (await Notifications.requestPermissionsAsync()).granted);
    // Earlier builds posted sticky per-title notifications that outlived their downloads.
    if (granted) {
      const stale = (await Notifications.getPresentedNotificationsAsync()).filter(n => n.request.identifier.startsWith('matro-offline-matro:'));
      await Promise.all(stale.map(n => Notifications.dismissNotificationAsync(n.request.identifier)));
    }
    return granted;
  })().catch(() => false);
  return permission;
}
async function offerBatterySettings() {
  if (!keepAlive?.isIgnoringBatteryOptimizations || AppState.currentState !== 'active' || !rows.size || checkingBattery || offeredBatterySettings) return;
  checkingBattery = true;
  try {
    if (keepAlive.isIgnoringBatteryOptimizations() || await AsyncStorage.getItem(batteryPromptKey)) {
      offeredBatterySettings = true;
      return;
    }
    if (AppState.currentState !== 'active' || !rows.size) return;
    offeredBatterySettings = true;
    void AsyncStorage.setItem(batteryPromptKey, '1').catch(() => {});
    Alert.alert('Keep offline downloads running', 'Android battery optimization can pause downloads when the screen is off. In Battery optimization, choose Matro and allow it to run without optimization. This can use more battery.', [
      { text: 'Keep optimized', style: 'cancel' },
      { text: 'Open settings', onPress: () => void Linking.sendIntent('android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS')
        .catch(() => Linking.openSettings()).catch(() => {}) },
    ]);
  } finally {
    checkingBattery = false;
  }
}
function render(force = false) {
  if (!rows.size && !holds.size) { shown = ''; keepAlive?.hide(); return; }
  if (timedOut) return;
  const list = [...rows.values()], [first] = list;
  const [title, text, percent] = !first ? ['Saving offline', 'Waiting for the next download attempt…', -1]
    : list.length === 1 ? [`Saving ${first.title}`, first.text, first.percent]
    : [`Saving ${list.length} titles`, list.map(row => row.title).join(', '), list.every(row => row.percent >= 0) ? Math.round(list.reduce((sum, row) => sum + row.percent, 0) / list.length) : -1];
  const next = JSON.stringify([title, text, percent]);
  if (!force && next === shown) return;
  // Android can reject a start after Home is pressed or stop a service during a long batch.
  shown = keepAlive?.show(title, text, percent) ? next : '';
}
keepAlive?.addListener?.('onServiceTimeout', () => {
  timedOut = AppState.currentState !== 'active';
  shown = '';
  holds.clear();
  timeoutListeners.forEach(listener => listener());
});
if (keepAlive) AppState.addEventListener('change', state => {
  if (state !== 'active') return;
  timedOut = false;
  if (!rows.size && !holds.size) return;
  render(true);
  if (rows.size) void allowed().then(offerBatterySettings).catch(() => {});
});
const result = (identifier: string, title: string, body: string) => void allowed().then(async ok => {
  if (ok) await Notifications.scheduleNotificationAsync({ identifier, content: { title, body }, trigger: Platform.OS === 'android' ? { channelId } : null });
}).catch(() => {});

// A queue of downloads holds the service open so it survives the gap between one title and the next.
export function holdService() {
  const hold = Symbol();
  holds.add(hold);
  render();
  return () => { if (holds.delete(hold)) render(); };
}

export function watchServiceTimeout(listener: () => void) { timeoutListeners.add(listener); }

export function offlineNotice(key: string, title: string) {
  let dismissed = false;
  const update = (text: string, percent: number) => {
    if (dismissed) return;
    rows.set(key, { title, text, percent });
    render();
    void allowed().then(offerBatterySettings).catch(() => {});
  };
  const clear = () => {
    dismissed = true;
    if (rows.delete(key)) render();
  };
  return {
    // `fraction` is the server's transcode progress (0-1), or null when it is not known.
    preparing(fraction: number | null) { update(fraction === null ? 'Preparing on the server…' : `Preparing on the server · ${Math.round(fraction * 100)}%`, fraction === null ? -1 : Math.round(fraction * 100)); },
    progress(have: number, total: number) { update(total ? `${Math.min(99, Math.floor(have / total * 100))}%` : 'Starting…', total ? Math.min(99, Math.floor(have / total * 100)) : -1); },
    done() { clear(); result('matro-offline-result-' + key, `${title} is ready offline`, 'Saved on this device.'); },
    failed(reason: string) { clear(); result('matro-offline-result-' + key, `Could not finish saving ${title}`, reason); },
    dismiss: clear,
  };
}
