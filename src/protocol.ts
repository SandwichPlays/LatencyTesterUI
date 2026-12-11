import type { LatencySample } from './types';

export function finiteUnsigned(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function optionalTicks(value: unknown): number | undefined {
  const n = finiteUnsigned(value);
  return n !== undefined && Number.isInteger(n) && n <= 0xffffffff ? n : undefined;
}

export function readSerialSample(msg: Record<string, unknown>): Omit<LatencySample, 'id' | 'timestamp'> | undefined {
  if (msg.edge !== 'press' && msg.edge !== 'release') return;
  const latUs = finiteUnsigned(msg.lat_us);
  const pollUs = finiteUnsigned(msg.poll_us);
  if (latUs === undefined || pollUs === undefined) return;
  return { edge: msg.edge, latUs, pollUs, t0Ticks: optionalTicks(msg.t0), t1Ticks: optionalTicks(msg.t1) };
}

export function readHidType(view: DataView): number | undefined {
  if (view.byteLength === 0) return;
  const type = view.getUint8(0);
  const minimum = type === 1 ? 15 : type === 2 ? 10 : type === 3 ? 12 : Infinity;
  return view.byteLength >= minimum ? type : undefined;
}
