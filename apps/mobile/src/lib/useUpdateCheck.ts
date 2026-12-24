import { useEffect, useRef, useState } from 'react';
import { Alert, Linking } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { findUpdate } from '../../../../packages/core/desktop/update-check.cjs';
import app from '../../../../package.json';
import { checkOptedIn, updateChecksEnabled } from './update-opt-in';

const key = 'matro.checkForUpdates';
const read = () => AsyncStorage.getItem(key);

export function useUpdatePreference() {
  const [enabled, showEnabled] = useState(false), [busy, setBusy] = useState(true);
  const write = useRef(false);
  useEffect(() => {
    let active = true;
    void read().then(value => { if (active) showEnabled(updateChecksEnabled(value)); }, () => {}).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, []);
  return {
    enabled, busy,
    setEnabled: (value: boolean) => {
      if (write.current) return;
      write.current = true;
      setBusy(true);
      void AsyncStorage.setItem(key, value ? 'on' : 'off').then(() => showEnabled(value), () => {
        Alert.alert('Could not save the update setting.');
      }).finally(() => { write.current = false; setBusy(false); });
    },
  };
}

export function useUpdateCheck() {
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    void checkOptedIn(read, () => findUpdate(app.version, fetch, controller.signal)).then(update => {
      if (!update || controller.signal.aborted) return;
      Alert.alert('Matro update', `Matro ${update.version} is available. Open the GitHub release page to download the APK.`, [
        { text: 'Later', style: 'cancel' },
        { text: 'Open release page', onPress: () => void Linking.openURL(update.url).catch(() => {}) },
      ], { cancelable: true });
    }).finally(() => clearTimeout(timeout));
    return () => { clearTimeout(timeout); controller.abort(); };
  }, []);
}
