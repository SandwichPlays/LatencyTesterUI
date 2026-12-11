import React from 'react';
import { EdgeType, LatencySample } from '../types';

interface ChartsProps {
  samples: LatencySample[];
  edge: EdgeType;
}

export const TimelineChart: React.FC<ChartsProps> = ({ samples, edge }) => {
  const recent = samples.slice(-120);
  const w = 1120;
  const h = 300;
  const pad = { l: 52, r: 16, t: 16, b: 28 };
  const color = edge === 'press' ? '#22d3ee' : '#fb923c';

  const maxVal = recent.length
    ? Math.max(500, ...recent.map((s) => s.latUs)) * 1.1
    : 1000;

  const plotW = w - pad.l - pad.r;
  const plotH = h - pad.t - pad.b;

  const points = recent.map((s, idx) => {
    const x = pad.l + (recent.length > 1 ? (idx / (recent.length - 1)) * plotW : plotW / 2);
    const y = pad.t + plotH * (1 - Math.min(s.latUs, maxVal) / maxVal);
    return { s, x, y };
  });

  const polyPoints = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

  return (
    <svg role="img" aria-label={`${edge} latency timeline, last ${recent.length} samples in microseconds`} viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 'auto', display: 'block' }}>
      {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
        const y = pad.t + plotH * (1 - frac);
        const val = Math.round(maxVal * frac);
        return (
          <g key={frac}>
            <line x1={pad.l} y1={y} x2={w - pad.r} y2={y} stroke="#1e2736" strokeWidth="1" />
            <text x={pad.l - 8} y={y + 4} textAnchor="end" fontSize="11" fill="#8b98b0">
              {val}
            </text>
          </g>
        );
      })}

      {points.length > 1 && (
        <polyline fill="none" stroke={color} strokeWidth="1.5" opacity="0.35" points={polyPoints} />
      )}

      {points.map(({ s, x, y }) => (
        <circle key={s.id} cx={x} cy={y} r="4" fill={color} opacity="0.92">
          <title>{`#${s.id} ${s.edge}: ${s.latUs.toFixed(2)} µs`}</title>
        </circle>
      ))}

      <text x={pad.l} y={h - 6} fontSize="11" fill="#8b98b0">
        Last {recent.length} {edge} samples (µs)
      </text>
    </svg>
  );
};

export const HistogramChart: React.FC<ChartsProps> = ({ samples, edge }) => {
  const w = 1120;
  const h = 220;
  const pad = { l: 44, r: 16, t: 14, b: 26 };
  const bucketSizeUs = 125; /* 1 USBHS 8kHz microframe */
  const numBuckets = 16;    /* 0 .. 2000 us */
  const color = edge === 'press' ? '#22d3ee' : '#fb923c';

  const bins = new Array<number>(numBuckets).fill(0);
  for (const s of samples) {
    const idx = Math.min(numBuckets - 1, Math.floor(s.latUs / bucketSizeUs));
    bins[idx]++;
  }

  const maxBin = Math.max(1, ...bins);
  const plotW = w - pad.l - pad.r;
  const plotH = h - pad.t - pad.b;
  const groupW = plotW / numBuckets;
  const barW = Math.max(8, groupW * 0.72);

  return (
    <svg role="img" aria-label={`${edge} latency distribution, ${samples.length} samples in 125 microsecond bins`} viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 'auto', display: 'block' }}>
      {[0, 0.5, 1].map((frac) => {
        const y = pad.t + plotH * (1 - frac);
        return (
          <g key={frac}>
            <line x1={pad.l} y1={y} x2={w - pad.r} y2={y} stroke="#1e2736" strokeWidth="1" />
            <text x={pad.l - 8} y={y + 4} textAnchor="end" fontSize="11" fill="#8b98b0">
              {Math.round(maxBin * frac)}
            </text>
          </g>
        );
      })}

      {bins.map((count, i) => {
        const xBase = pad.l + i * groupW + (groupW - barW) / 2;
        const barH = (count / maxBin) * plotH;
        return (
          <g key={i}>
            <rect x={xBase} y={pad.t + plotH - barH} width={barW} height={barH} fill={color} rx="2" opacity="0.9">
              <title>{`${i * bucketSizeUs}–${(i + 1) * bucketSizeUs} µs: ${count} samples`}</title>
            </rect>
            <text x={xBase + barW / 2} y={h - 6} textAnchor="middle" fontSize="10" fill="#8b98b0">
              {i * bucketSizeUs}
            </text>
          </g>
        );
      })}
    </svg>
  );
};
