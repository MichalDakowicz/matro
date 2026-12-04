import { Text, View } from 'react-native';
import { KEEP_CHOICES, CAP_CHOICES, type Batch, type SmartRule, type SmartSettings } from '../../../../packages/core/client/smart-plan.js';
import { SAVED_COPY, smartSummary } from '../../../../packages/core/client/offline-copy.js';
import { Pill, styles as t } from './Matro';
import { SwitchRow } from '../player/sheetParts';

const choice = { height: 44, paddingHorizontal: 16, minWidth: 56 } as const;

/** On a show's page: how many unwatched episodes Matro keeps saved, and whether it clears them once watched. */
export function SmartKeep({ rule, onChange }: { rule?: SmartRule; onChange: (rule: SmartRule | null) => void }) {
  return <View style={{ marginBottom: 14, gap: 10 }}>
    <Text accessibilityRole="header" style={t.sectionTitle}>{SAVED_COPY.smartTitle}</Text>
    <Text style={t.dim}>{SAVED_COPY.smartBody}</Text>
    <Text style={t.muted}>{SAVED_COPY.smartKeep}</Text>
    <View style={[t.row, { flexWrap: 'wrap', gap: 8 }]}>
      <Pill label="Off" accessibilityLabel="Keep next episodes off" selected={!rule} style={choice} primary={!rule} onPress={() => onChange(null)} />
      {KEEP_CHOICES.map(keep => <Pill key={keep} label={String(keep)} accessibilityLabel={`Keep ${keep} unwatched ${keep === 1 ? 'episode' : 'episodes'} saved`} selected={rule?.keep === keep} style={choice} primary={rule?.keep === keep} onPress={() => onChange({ keep, removeWatched: rule?.removeWatched ?? false })} />)}
    </View>
    {rule && <SwitchRow label={SAVED_COPY.smartRemoveWatched} value={rule.removeWatched} onChange={removeWatched => onChange({ ...rule, removeWatched })} />}
  </View>;
}

/** On the Saved screen: the storage cap, the shows being kept ready, and controls for whole batches. */
export function SmartSaves({ settings, names, batches, resumableBatches, offline, onCap, onStop, onPause, onResume, onCancel }: {
  settings: SmartSettings; names: Record<string, string>; batches: Batch[]; resumableBatches: ReadonlySet<string>; offline: boolean;
  onCap: (bytes: number | null) => void; onStop: (key: string) => void; onPause: (id: string) => void; onResume: (id: string) => void; onCancel: (id: string) => void;
}) {
  const rules = Object.entries(settings.rules);
  if (!rules.length && !batches.length) return null;
  return <View style={{ gap: 22 }}>
    {!!batches.length && <View style={{ gap: 14 }}>
      <Text accessibilityRole="header" style={t.sectionTitle}>{SAVED_COPY.batches}</Text>
      {batches.map(batch => <View key={batch.id} style={{ gap: 8 }}>
        <Text style={t.text}>{batch.label}</Text>
        <Text style={t.dim}>{[batch.waiting && `${batch.waiting} saving or waiting`, batch.paused && `${batch.paused} paused`].filter(Boolean).join(' · ')}</Text>
        <View style={[t.row, { flexWrap: 'wrap', gap: 8 }]}>
          {batch.waiting > 0 && <Pill label={SAVED_COPY.pauseBatch} accessibilityLabel={`Pause batch: ${batch.label}`} style={choice} onPress={() => onPause(batch.id)} />}
          {batch.paused > 0 && <Pill label={SAVED_COPY.resumeBatch} accessibilityLabel={`Resume batch: ${batch.label}`} style={choice} disabled={offline || !resumableBatches.has(batch.id)} onPress={() => onResume(batch.id)} />}
          <Pill label={SAVED_COPY.cancelBatch} accessibilityLabel={`Cancel batch: ${batch.label}`} style={choice} onPress={() => onCancel(batch.id)} />
        </View>
      </View>)}
    </View>}
    {!!rules.length && <View style={{ gap: 12 }}>
      <Text accessibilityRole="header" style={t.sectionTitle}>{SAVED_COPY.keptReady}</Text>
      {rules.map(([key, rule]) => <View key={key} style={[t.row, { justifyContent: 'space-between' }]}>
        <View style={{ flex: 1 }}><Text style={t.text} numberOfLines={1}>{names[key] || 'Show'}</Text><Text style={t.dim}>{smartSummary(rule)}</Text></View>
        <Pill label="Stop" accessibilityLabel={`Stop keeping episodes of ${names[key] || 'this show'} ready`} style={choice} onPress={() => onStop(key)} />
      </View>)}
      <Text accessibilityRole="header" style={t.sectionTitle}>{SAVED_COPY.capHeading}</Text>
      <Text style={t.dim}>{SAVED_COPY.capBody}</Text>
      <View style={[t.row, { flexWrap: 'wrap', gap: 8 }]}>{CAP_CHOICES.map(([label, bytes]) => <Pill key={label} label={label} accessibilityLabel={`Storage cap: ${label}`} selected={settings.capBytes === bytes} style={choice} primary={settings.capBytes === bytes} onPress={() => onCap(bytes)} />)}</View>
    </View>}
  </View>;
}
