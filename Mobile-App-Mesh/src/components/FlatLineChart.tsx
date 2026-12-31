import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Svg, { Line, Path, Polyline } from 'react-native-svg';
import { COLORS, MONO_TEXT, SIZES } from '../constants/theme';

interface FlatLineChartProps {
  series1: number[];
  series2?: number[];
  color1?: string;
  color2?: string;
  height?: number;
  fixedMin?: number;
  fixedMax?: number;
  unit?: string;
}

/**
 * Pure react-native-svg flat industrial chart.
 * Zero useEffect/setState loops (React 19 safe, replaces react-native-gifted-charts LineChart).
 */
export default function FlatLineChart({
  series1,
  series2,
  color1 = COLORS.primary,
  color2 = COLORS.warning,
  height = 140,
  fixedMin,
  fixedMax,
  unit = '',
}: FlatLineChartProps) {
  const s1 = series1.length >= 2 ? series1 : [series1[0] ?? 0, series1[0] ?? 0];
  const s2 = series2 && series2.length >= 2 ? series2 : undefined;

  const allVals = s2 ? [...s1, ...s2] : s1;
  const rawMin = fixedMin !== undefined ? fixedMin : Math.min(...allVals);
  const rawMax = fixedMax !== undefined ? fixedMax : Math.max(...allVals);
  const minVal = Number.isFinite(rawMin) ? rawMin : 0;
  const maxVal = Number.isFinite(rawMax) && rawMax > minVal ? rawMax : minVal + 10;
  const range = maxVal - minVal || 1;
  const midVal = minVal + range / 2;

  const vbW = 300;
  const vbH = 120;
  const padY = 8;
  const plotH = vbH - padY * 2;

  const buildPoints = (arr: number[]) =>
    arr
      .map((v, idx) => {
        const clamped = Number.isFinite(v) ? v : minVal;
        const x = (idx / Math.max(1, arr.length - 1)) * vbW;
        const y = padY + plotH - ((clamped - minVal) / range) * plotH;
        return `${x.toFixed(1)},${Math.max(padY, Math.min(vbH - padY, y)).toFixed(1)}`;
      })
      .join(' ');

  const pts1 = buildPoints(s1);
  const area1 = `M 0,${vbH - padY} L ${pts1.replace(/ /g, ' L ')} L ${vbW},${vbH - padY} Z`;
  const pts2 = s2 ? buildPoints(s2) : null;

  const fmtTick = (n: number) =>
    Math.abs(n) >= 100 ? n.toFixed(0) : Number.isInteger(n) ? String(n) : n.toFixed(1);

  return (
    <View style={[styles.well, { height }]}>
      <View style={styles.yAxis}>
        <Text style={[styles.tick, MONO_TEXT]}>{fmtTick(maxVal)}{unit}</Text>
        <Text style={[styles.tick, MONO_TEXT]}>{fmtTick(midVal)}{unit}</Text>
        <Text style={[styles.tick, MONO_TEXT]}>{fmtTick(minVal)}{unit}</Text>
      </View>

      <View style={styles.svgWrap}>
        <Svg width="100%" height="100%" viewBox={`0 0 ${vbW} ${vbH}`} preserveAspectRatio="none">
          {/* Horizontal grid lines */}
          {[0, 0.25, 0.5, 0.75, 1].map((f) => {
            const gy = padY + plotH * f;
            return (
              <Line
                key={f}
                x1={0}
                y1={gy}
                x2={vbW}
                y2={gy}
                stroke={COLORS.borderSubtle}
                strokeWidth={1}
                strokeDasharray="3,3"
              />
            );
          })}

          {/* Subtle area tint under series 1 */}
          <Path d={area1} fill={color1} fillOpacity={0.12} />

          {/* Series 1 line */}
          <Polyline
            points={pts1}
            fill="none"
            stroke={color1}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          {/* Optional Series 2 line */}
          {pts2 ? (
            <Polyline
              points={pts2}
              fill="none"
              stroke={color2}
              strokeWidth={1.8}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : null}
        </Svg>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  well: {
    flexDirection: 'row',
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    borderRadius: SIZES.wellRadius,
    paddingVertical: 8,
    paddingHorizontal: 8,
    gap: 6,
  },
  yAxis: {
    width: 42,
    justifyContent: 'space-between',
    alignItems: 'flex-end',
    paddingVertical: 2,
  },
  tick: {
    fontSize: 9.5,
    color: COLORS.textMuted,
  },
  svgWrap: {
    flex: 1,
  },
});
