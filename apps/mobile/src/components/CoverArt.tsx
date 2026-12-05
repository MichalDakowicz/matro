import { memo, useState } from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Svg, { Circle, Defs, Ellipse, LinearGradient, RadialGradient, Rect, Stop } from 'react-native-svg';
import { coverArt, coverText, minCoverScale, type Layer } from '../lib/cover-art';
import { fonts, overArt, themed } from '../theme';

function paint(layer: Layer, i: number, width: number, height: number) {
  const id = `g${i}`, fill = `url(#${id})`;
  if (layer.type === 'linear') {
    const a = layer.angle * Math.PI / 180, dx = Math.sin(a), dy = -Math.cos(a), half = (Math.abs(width * dx) + Math.abs(height * dy)) / 2;
    return [<Defs key={'d' + i}><LinearGradient id={id} gradientUnits="userSpaceOnUse" x1={width / 2 - dx * half} y1={height / 2 - dy * half} x2={width / 2 + dx * half} y2={height / 2 + dy * half}>{layer.stops.map(stop => <Stop key={stop.at} offset={stop.at} stopColor={stop.color} stopOpacity={stop.opacity ?? 1} />)}</LinearGradient></Defs>,
      <Rect key={i} width={width} height={height} fill={fill} />];
  }
  if (layer.type === 'ellipse') return [<Defs key={'d' + i}><RadialGradient id={id}><Stop offset={0} stopColor={layer.color} stopOpacity={layer.opacity} /><Stop offset={layer.until} stopColor={layer.color} stopOpacity={0} /></RadialGradient></Defs>,
    <Ellipse key={i} cx={layer.x * width} cy={layer.y * height} rx={layer.rx * width} ry={layer.ry * height} fill={fill} />];
  if (layer.type === 'sun') return <Circle key={i} cx={layer.x * width} cy={layer.y * height} r={layer.r * Math.hypot(Math.max(layer.x, 1 - layer.x) * width, Math.max(layer.y, 1 - layer.y) * height)} fill={layer.color} fillOpacity={layer.opacity} />;
  if (layer.type === 'bands') return layer.colors.map((color, band) => <Rect key={`${i}:${band}`} y={band * height / 3} width={width} height={height / 3} fill={color} />);
  return Array.from({ length: Math.ceil(width / layer.every) }, (_, n) => <Rect key={`${i}:${n}`} x={(n + 1) * layer.every - layer.width} width={layer.width} height={height} fill={layer.color} fillOpacity={layer.opacity} />);
}

/** The generated cover behind a title with no artwork; `title` prints it the way the browser app does for that variant. */
export const CoverArt = memo(function CoverArt({ artKey, title, variant: forced }: { artKey: string; title?: string; variant?: 0 }) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const { variant, layers } = coverArt(artKey, forced), { fontScale } = useWindowDimensions();
  const type = variant === 0 ? s.plain : variant === 3 ? s.caps : s.spaced, inset = size.width < 60 ? 3 : 12;
  const fit = coverText(title ?? '', (size.width - inset * 2) / fontScale, type.fontSize, type.letterSpacing, variant !== 0);
  return <View style={StyleSheet.absoluteFill} onLayout={event => { const { width, height } = event.nativeEvent.layout; if (width !== size.width || height !== size.height) setSize({ width, height }); }}>
    {size.width > 0 && <Svg width={size.width} height={size.height}>{layers.map((layer, i) => paint(layer, i, size.width, size.height))}</Svg>}
    {title && size.width > 0 ? <View pointerEvents="none" style={[s.box, { left: inset, right: inset }, variant === 2 && s.middle]}><Text numberOfLines={4} adjustsFontSizeToFit minimumFontScale={Math.min(1, minCoverScale / fit.scale)} textBreakStrategy="simple" android_hyphenationFrequency="none"
      style={[s.title, type, (variant === 1 || variant === 2) && s.centred, { fontSize: type.fontSize * fit.scale, lineHeight: type.lineHeight * fit.scale, letterSpacing: type.letterSpacing * fit.scale }]}>{fit.text}</Text></View> : null}
  </View>;
});

const s = themed(() => StyleSheet.create({
  box: { position: 'absolute', top: 12, bottom: 16, justifyContent: 'flex-end' },
  middle: { top: '50%', marginTop: -10, bottom: undefined, justifyContent: 'flex-start' },
  title: { color: overArt.white, textShadowColor: overArt.titleShadow, textShadowOffset: { width: 0, height: 2 }, textShadowRadius: 14 },
  plain: { fontFamily: fonts.bold, fontSize: 20, lineHeight: 21.6, letterSpacing: -.8 },
  spaced: { fontFamily: fonts.medium, fontSize: 12, lineHeight: 18, letterSpacing: 3.1, textTransform: 'uppercase' },
  centred: { textAlign: 'center' },
  caps: { fontFamily: fonts.semibold, fontSize: 22, lineHeight: 24, letterSpacing: .4, textTransform: 'uppercase' },
}));
