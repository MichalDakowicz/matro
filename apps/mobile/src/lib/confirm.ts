// The taps the phone browser asks about first (apps/web/web/touch.js), with the same wording.
import { Alert } from 'react-native';

// One dialog at a time: a second tap while one is open is answered "no" instead of stacking another.
let asking = false;
const ask = (title: string, action: string) => new Promise<boolean>(resolve => {
  if (asking) return resolve(false);
  asking = true;
  const answer = (yes: boolean) => { asking = false; resolve(yes); };
  Alert.alert(title, undefined, [{ text: 'Cancel', style: 'cancel', onPress: () => answer(false) }, { text: action, style: 'destructive', onPress: () => answer(true) }],
    { cancelable: true, onDismiss: () => answer(false) });
});

/** Un-marking discards "watched". */
export const confirmUnwatched = () => ask('Mark unwatched?', 'Mark unwatched');
/** Starting over discards the resume point. */
export const confirmStartOver = () => ask('Start from the beginning?', 'Start over');
