// The taps the phone browser asks about first (apps/web/web/touch.js), with the same wording.
import { Alert } from 'react-native';

const ask = (title: string, action: string) => new Promise<boolean>(resolve => Alert.alert(title, undefined,
  [{ text: 'Cancel', style: 'cancel', onPress: () => resolve(false) }, { text: action, style: 'destructive', onPress: () => resolve(true) }],
  { cancelable: true, onDismiss: () => resolve(false) }));

/** Un-marking discards "watched". */
export const confirmUnwatched = () => ask('Mark unwatched?', 'Mark unwatched');
/** Starting over discards the resume point. */
export const confirmStartOver = () => ask('Start from the beginning?', 'Start over');
