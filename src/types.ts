export type EdgeType = 'press' | 'release';

export interface LatencySample {
  id: number;
  edge: EdgeType;
  latUs: number;
  pollUs: number;
  timestamp: number;
  t0Ticks?: number;
  t1Ticks?: number;
}

export interface RawHidPacket {
  id: number;
  t1Ticks: number;
  dtUs: number;
  intf: number;
  ep: number;
  len: number;
  hex: string;
  timestamp: number;
}

export interface KeyLockInfo {
  state: number;
  isBoot: boolean;
  keyId: number;
  bitMask: number;
}

export interface DeviceStatus {
  mode: number;
  armed: boolean;
  conn: boolean;
  hs: boolean;
  hz: number;
  dtUs: number;
  miss: number;
  dbg?: string;
  keyLock?: KeyLockInfo;
  debounceMs?: number;
  timeoutMs?: number;
}

export interface StatsSummary {
  count: number;
  lastUs: number;
  minUs: number;
  maxUs: number;
  meanUs: number;
  medianUs: number;
  stddevUs: number;
  p95Us: number;
  p99Us: number;
}

export interface SavedSnapshot {
  id: string;
  label: string;
  edge: EdgeType;
  hz: number;
  hs: boolean;
  press: StatsSummary;
  release: StatsSummary;
}

export const MODES = [
  'Key Press',
  'Key Release',
  'Mouse Press',
  'Mouse Release',
  'Mouse Move',
  'Poll Rate Monitor',
  'Auto Solenoid',
  'Self-Test',
] as const;
