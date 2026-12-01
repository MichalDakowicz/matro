import { registerRootComponent } from 'expo';
import { AppRegistry, Platform } from 'react-native';
import App from './src/App';
import { resumeWaitingForWifi } from './src/lib/offline';

if (Platform.OS === 'android') {
  // The queue is already running. The service owns this task and finishes it when the queue drains.
  AppRegistry.registerHeadlessTask('MatroOfflineDownloads', () => () => new Promise<void>(() => {}));
  // WorkManager runs this when unmetered Wi-Fi returns while the app is backgrounded or killed.
  AppRegistry.registerHeadlessTask('MatroWifiResume', () => () => resumeWaitingForWifi());
}

registerRootComponent(App);
