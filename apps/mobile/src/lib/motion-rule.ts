// The browser app's motion preference (app.js motionReduced). Kept free of React Native imports so node tests can read it.
export type MotionChoice = 'system' | 'on' | 'off';
export const asMotionChoice = (value: unknown): MotionChoice => value === 'on' || value === 'off' ? value : 'system';
/** "Off" always reduces, "On" never does, "System" follows the phone's remove-animations setting. */
export const motionReduced = (choice: MotionChoice, systemReduced: boolean) => choice === 'off' || (choice !== 'on' && systemReduced);
