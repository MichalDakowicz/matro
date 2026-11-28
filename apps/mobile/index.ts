import { registerRootComponent } from 'expo';
import { AppRegistry, Platform } from 'react-native';
import App from './src/App';

if (Platform.OS === 'android') {
  // The queue is already running. The service owns this task and finishes it when the queue drains.
  AppRegistry.registerHeadlessTask('MatroOfflineDownloads', () => () => new Promise<void>(() => {}));
}

registerRootComponent(App);
