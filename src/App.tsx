import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Cpu,
  Download,
  Pause,
  Play,
  Plug,
  Plus,
  RotateCcw,
  Unplug,
  Upload,
  Zap,
} from 'lucide-react';
import { HistogramChart, TimelineChart } from './components/Charts';
import { computeStats, formatMs, formatUs } from './stats';
import { DeviceStatus, EdgeType, KeyLockInfo, LatencySample, MODES, RawHidPacket, SavedSnapshot, StatsSummary } from './types';
import { flashFirmwareWebDFU } from './webdfu';
import { readHidType, readSerialSample, finiteUnsigned } from './protocol';

interface SerialPortLike {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable: ReadableStream<Uint8Array<ArrayBuffer>> | null;
  writable: WritableStream<Uint8Array> | null;
}

interface HIDDeviceLike {
  opened: boolean;
  open(): Promise<void>;
  close(): Promise<void>;
  sendReport(reportId: number, data: BufferSource): Promise<void>;
  addEventListener(type: 'inputreport', listener: HidListener): void;
  removeEventListener(type: 'inputreport', listener: HidListener): void;
}

type HidListener = (event: { data: DataView }) => void;

const WEBHID_VID = 0x1209;
const WEBHID_PID = 0x8001;

const HID_SPECIAL_KEYS: Record<number, string> = {
  0x28: 'Enter',
  0x29: 'Esc',
  0x2a: 'Backspace',
  0x2b: 'Tab',
  0x2c: 'Space',
  0x4f: 'Right',
  0x50: 'Left',
  0x51: 'Down',
  0x52: 'Up',
  0xe0: 'LCtrl',
  0xe1: 'LShift',
  0xe2: 'LAlt',
  0xe3: 'LWin',
  0xe4: 'RCtrl',
  0xe5: 'RShift',
  0xe6: 'RAlt',
  0xe7: 'RWin',
};

function formatKeyLock(kl?: KeyLockInfo): string {
  if (!kl || kl.state !== 2) return '';
  if (!kl.isBoot) {
    return `B${kl.keyId}:0x${kl.bitMask.toString(16).toUpperCase()}`;
  }
  const id = kl.keyId;
  if (id >= 0x04 && id <= 0x1d) return String.fromCharCode(65 + (id - 0x04));
  if (id >= 0x1e && id <= 0x26) return String(id - 0x1d);
  if (id === 0x27) return '0';
  if (id >= 0x3a && id <= 0x45) return `F${id - 0x39}`;
  return HID_SPECIAL_KEYS[id] ?? `0x${id.toString(16).toUpperCase()}`;
}

const DEFAULT_STATUS: DeviceStatus = {
  mode: 0,
  armed: true,
  conn: false,
  hs: false,
  hz: 0,
  dtUs: 0,
  miss: 0,
};

const StatPanel: React.FC<{ title: string; accentClass: string; stats: StatsSummary }> = ({
  title,
  accentClass,
  stats,
}) => {
  const us = (value: number) => formatUs(stats.count ? value : undefined);
  return (
  <div className="card">
    <div className="card-title">
      <span className={accentClass}>{title}</span>
      <span>{stats.count} samples</span>
    </div>
    <div className="stat-grid">
      <div className="stat-box">
        <div className="stat-label">Last</div>
        <div className={`stat-value ${accentClass}`}>{us(stats.lastUs)}</div>
        <div className="stat-sub">{formatMs(stats.count ? stats.lastUs : undefined)}</div>
      </div>
      <div className="stat-box">
        <div className="stat-label">Mean / Median</div>
        <div className="stat-value">{us(stats.meanUs)}</div>
        <div className="stat-sub">Med {us(stats.medianUs)}</div>
      </div>
      <div className="stat-box">
        <div className="stat-label">Min / Max</div>
        <div className="stat-value">{us(stats.minUs)}</div>
        <div className="stat-sub">Max {us(stats.maxUs)}</div>
      </div>
      <div className="stat-box">
        <div className="stat-label">P99 / StdDev</div>
        <div className="stat-value">{us(stats.p99Us)}</div>
        <div className="stat-sub">σ {us(stats.stddevUs)}</div>
      </div>
    </div>
  </div>
  );
};

export function App() {
  const [linkType, setLinkType] = useState<'none' | 'serial' | 'webhid'>('none');
  const [changingLink, setChangingLink] = useState(false);
  const [linkError, setLinkError] = useState('');
  const [simulating, setSimulating] = useState(false);
  const [status, setStatus] = useState<DeviceStatus>(DEFAULT_STATUS);
  const [samples, setSamples] = useState<LatencySample[]>([]);
  const [rawPackets, setRawPackets] = useState<RawHidPacket[]>([]);
  const [rawTab, setRawTab] = useState<'hid' | 'samples'>('hid');
  const [rawPaused, setRawPaused] = useState(false);
  const [snapshots, setSnapshots] = useState<SavedSnapshot[]>([]);
  const [snapLabel, setSnapLabel] = useState('Device A');
  const [dfuMsg, setDfuMsg] = useState<string>('');
  const [pendingDfuFile, setPendingDfuFile] = useState<{ name: string; bytes: Uint8Array } | null>(null);

  const portRef = useRef<SerialPortLike | null>(null);
  const readerRef = useRef<ReadableStreamDefaultReader<string> | null>(null);
  const serialPipeRef = useRef<Promise<void> | null>(null);
  const hidListenerRef = useRef<HidListener | null>(null);
  const changingLinkRef = useRef(false);
  const hidRef = useRef<HIDDeviceLike | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const nextIdRef = useRef(1);
  const nextRawIdRef = useRef(1);
  const rawPausedRef = useRef(false);
  rawPausedRef.current = rawPaused;

  const connected = linkType !== 'none';
  const activeEdge: EdgeType = status.mode === 1 || status.mode === 3 ? 'release' : 'press';
  const activeSamples = samples.filter((s) => s.edge === activeEdge);
  const pressStats = computeStats(samples, 'press');
  const releaseStats = computeStats(samples, 'release');
  const activeStats = activeEdge === 'release' ? releaseStats : pressStats;

  const sendMode = async (m: number) => {
    if (simulating) {
      setStatus((prev) => ({ ...prev, mode: m }));
      return;
    }
    if (linkType === 'serial' && portRef.current?.writable) {
      const w = portRef.current.writable.getWriter();
      try {
        await w.write(new TextEncoder().encode(`M${m}\n`));
      } finally {
        w.releaseLock();
      }
    } else if (linkType === 'webhid' && hidRef.current?.opened) {
      const pkt = new Uint8Array(64);
      pkt[0] = 0x10;
      pkt[1] = m;
      await hidRef.current.sendReport(0, pkt);
    }
  };

  const sendArmed = async (arm: boolean) => {
    if (simulating) {
      setStatus((prev) => ({ ...prev, armed: arm }));
      return;
    }
    if (linkType === 'serial' && portRef.current?.writable) {
      const w = portRef.current.writable.getWriter();
      try {
        await w.write(new TextEncoder().encode(`A${arm ? 1 : 0}\n`));
      } finally {
        w.releaseLock();
      }
    } else if (linkType === 'webhid' && hidRef.current?.opened) {
      const pkt = new Uint8Array(64);
      pkt[0] = 0x11;
      pkt[1] = arm ? 1 : 0;
      await hidRef.current.sendReport(0, pkt);
    }
  };

  const sendReset = async () => {
    setSamples([]);
    setRawPackets([]);
    if (linkType === 'serial' && portRef.current?.writable) {
      const w = portRef.current.writable.getWriter();
      try {
        await w.write(new TextEncoder().encode('R\n'));
      } finally {
        w.releaseLock();
      }
    } else if (linkType === 'webhid' && hidRef.current?.opened) {
      const pkt = new Uint8Array(64);
      pkt[0] = 0x12;
      await hidRef.current.sendReport(0, pkt);
    }
  };

  const sendKeyLock = async (learn: boolean) => {
    if (linkType === 'serial' && portRef.current?.writable) {
      const w = portRef.current.writable.getWriter();
      try {
        await w.write(new TextEncoder().encode(`K${learn ? 1 : 0}\n`));
      } finally {
        w.releaseLock();
      }
    } else if (linkType === 'webhid' && hidRef.current?.opened) {
      const pkt = new Uint8Array(64);
      pkt[0] = 0x13;
      pkt[1] = learn ? 1 : 0;
      await hidRef.current.sendReport(0, pkt);
    }
  };

  const sendDebounce = async (ms: number) => {
    setStatus((prev) => ({ ...prev, debounceMs: ms }));
    if (linkType === 'serial' && portRef.current?.writable) {
      const w = portRef.current.writable.getWriter();
      try {
        await w.write(new TextEncoder().encode(`B${ms}\n`));
      } finally {
        w.releaseLock();
      }
    } else if (linkType === 'webhid' && hidRef.current?.opened) {
      const pkt = new Uint8Array(64);
      pkt[0] = 0x14;
      pkt[1] = ms & 0xff;
      pkt[2] = (ms >> 8) & 0xff;
      await hidRef.current.sendReport(0, pkt);
    }
  };

  const sendTimeout = async (ms: number) => {
    setStatus((prev) => ({ ...prev, timeoutMs: ms }));
    if (linkType === 'serial' && portRef.current?.writable) {
      const w = portRef.current.writable.getWriter();
      try {
        await w.write(new TextEncoder().encode(`T${ms}\n`));
      } finally {
        w.releaseLock();
      }
    } else if (linkType === 'webhid' && hidRef.current?.opened) {
      const pkt = new Uint8Array(64);
      pkt[0] = 0x15;
      pkt[1] = ms & 0xff;
      pkt[2] = (ms >> 8) & 0xff;
      await hidRef.current.sendReport(0, pkt);
    }
  };

  const sendEnterDfu = async () => {
    if (linkType === 'serial' && portRef.current?.writable) {
      const w = portRef.current.writable.getWriter();
      try {
        await w.write(new TextEncoder().encode('D\n'));
      } finally {
        w.releaseLock();
      }
      await disconnect();
      setDfuMsg('Board rebooted into WebDFU! Now click "Flash .bin (DFU)".');
    } else if (linkType === 'webhid' && hidRef.current?.opened) {
      const pkt = new Uint8Array(64);
      pkt[0] = 0xdf;
      await hidRef.current.sendReport(0, pkt);
      await disconnect();
      setDfuMsg('Board rebooted into WebDFU! Now click "Flash .bin (DFU)".');
    }
  };

  const handleJsonLine = (line: string) => {
    try {
      const msg = JSON.parse(line);
      if (msg.type === 'sample') {
        const sample = readSerialSample(msg);
        if (!sample) return;
        const s: LatencySample = { ...sample, id: nextIdRef.current++, timestamp: Date.now() };
        setSamples((prev) => [...prev.slice(-999), s]);
      } else if (msg.type === 'hid') {
        if (!rawPausedRef.current) {
          const pkt: RawHidPacket = {
            id: nextRawIdRef.current++,
            t1Ticks: finiteUnsigned(msg.t1) ?? 0,
            dtUs: finiteUnsigned(msg.dt_us) ?? 0,
            intf: finiteUnsigned(msg.intf) ?? 0,
            ep: finiteUnsigned(msg.ep) ?? 0,
            len: finiteUnsigned(msg.len) ?? 0,
            hex: String(msg.hex ?? ''),
            timestamp: Date.now(),
          };
          setRawPackets((prev) => [...prev.slice(-99), pkt]);
        }
      } else if (msg.type === 'status') {
        const klState = msg.kl !== undefined ? finiteUnsigned(msg.kl) : undefined;
        const keyLock =
          klState !== undefined
            ? {
                state: klState,
                isBoot: Boolean(msg.kb),
                keyId: finiteUnsigned(msg.kk) ?? 0,
                bitMask: finiteUnsigned(msg.km) ?? 0,
              }
            : undefined;
        setStatus({
          mode: finiteUnsigned(msg.mode) ?? 0,
          armed: Boolean(msg.armed),
          conn: Boolean(msg.conn),
          hs: Boolean(msg.hs),
          hz: finiteUnsigned(msg.hz) ?? 0,
          dtUs: finiteUnsigned(msg.dt_us) ?? 0,
          miss: finiteUnsigned(msg.miss) ?? 0,
          keyLock,
          debounceMs: msg.db !== undefined ? finiteUnsigned(msg.db) : undefined,
          timeoutMs: msg.to !== undefined ? finiteUnsigned(msg.to) : undefined,
        });
      }
    } catch {
      /* ignore */
    }
  };

  const handleHidReport = (dv: DataView) => {
    const type = readHidType(dv);
    if (type === 0x01) {
      let dbg = '';
      if (dv.byteLength >= 20) {
        const mis = dv.getUint8(15);
        const spd = dv.getUint8(16);
        const fg = dv.getUint8(17);
        const hctrl = dv.getUint8(18);
        const ctrl = dv.getUint8(19);
        dbg = `ATT=${(mis & 2) ? 1 : 0} MIS=0x${mis.toString(16)} SPD=${spd & 3} FG=0x${fg.toString(16)} HC=0x${hctrl.toString(16)} C=0x${ctrl.toString(16)}`;
      }
      const keyLock =
        dv.byteLength >= 24
          ? {
              state: dv.getUint8(20),
              isBoot: dv.getUint8(21) !== 0,
              keyId: dv.getUint8(22),
              bitMask: dv.getUint8(23),
            }
          : undefined;
      setStatus({
        mode: dv.getUint8(1),
        armed: dv.getUint8(2) !== 0,
        conn: dv.getUint8(3) !== 0,
        hs: dv.getUint8(4) !== 0,
        hz: dv.getUint16(5, true),
        dtUs: dv.getUint32(7, true) / 100,
        miss: dv.getUint32(11, true),
        dbg,
        keyLock,
        debounceMs: dv.byteLength >= 28 ? dv.getUint16(24, true) : undefined,
        timeoutMs: dv.byteLength >= 28 ? dv.getUint16(26, true) : undefined,
      });
    } else if (type === 0x02) {
      const edge = dv.getUint8(1) === 1 ? 'release' : 'press';
      const latUs = dv.getUint32(2, true) / 100;
      const pollUs = dv.getUint32(6, true);
      const t0Ticks = dv.byteLength >= 18 ? dv.getUint32(10, true) : undefined;
      const t1Ticks = dv.byteLength >= 18 ? dv.getUint32(14, true) : undefined;
      setSamples((prev) => [
        ...prev.slice(-999),
        { id: nextIdRef.current++, edge, latUs, pollUs, timestamp: Date.now(), t0Ticks, t1Ticks },
      ]);
    } else if (type === 0x03 && dv.byteLength >= 12) {
      if (!rawPausedRef.current) {
        const intf = dv.getUint8(1);
        const ep = dv.getUint8(2);
        const len = dv.getUint8(3);
        const t1Ticks = dv.getUint32(4, true);
        const dtUs = dv.getUint32(8, true);
        const n = Math.min(len, 16, dv.byteLength - 12);
        const bytes: string[] = [];
        for (let i = 0; i < n; i++) {
          bytes.push(dv.getUint8(12 + i).toString(16).toUpperCase().padStart(2, '0'));
        }
        setRawPackets((prev) => [
          ...prev.slice(-99),
          {
            id: nextRawIdRef.current++,
            t1Ticks,
            dtUs,
            intf,
            ep,
            len,
            hex: bytes.join(' '),
            timestamp: Date.now(),
          },
        ]);
      }
    }
  };

  const beginLinkChange = () => {
    if (changingLinkRef.current) return false;
    changingLinkRef.current = true;
    setChangingLink(true);
    setLinkError('');
    return true;
  };

  const endLinkChange = () => {
    changingLinkRef.current = false;
    setChangingLink(false);
  };

  const connectWebHID = async () => {
    const nav = navigator as unknown as {
      hid?: {
        requestDevice(opts: { filters: Array<{ vendorId: number; productId: number }> }): Promise<HIDDeviceLike[]>;
      };
    };
    if (!nav.hid) {
      setLinkError('WebHID is unavailable. Use Chrome or Edge on localhost or HTTPS.');
      return;
    }
    if (!beginLinkChange()) return;
    try {
      const [dev] = await nav.hid.requestDevice({ filters: [{ vendorId: WEBHID_VID, productId: WEBHID_PID }] });
      if (!dev) return;
      if (!dev.opened) await dev.open();
      const listener: HidListener = (e) => {
        if (hidRef.current === dev) handleHidReport(e.data);
      };
      hidRef.current = dev;
      hidListenerRef.current = listener;
      setSimulating(false);
      setStatus(DEFAULT_STATUS);
      setLinkType('webhid');
      setDfuMsg('');
      dev.addEventListener('inputreport', listener);
    } catch (err) {
      setLinkError(`WebHID: ${String(err)}`);
    } finally {
      endLinkChange();
    }
  };

  const readSerial = async (port: SerialPortLike, reader: ReadableStreamDefaultReader<string>) => {
    try {
      let buffer = '';
      while (portRef.current === port && readerRef.current === reader) {
        const { value, done } = await reader.read();
        if (done || readerRef.current !== reader) break;
        const lines = (buffer + value).split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) if (line.trim()) handleJsonLine(line.trim());
        if (buffer.length > 4096) buffer = '';
      }
    } catch (err) {
      if (readerRef.current === reader) setLinkError(`Serial: ${String(err)}`);
    } finally {
      reader.releaseLock();
      if (portRef.current === port && readerRef.current === reader) await disconnect(false);
    }
  };

  const connectSerial = async () => {
    const nav = navigator as unknown as { serial?: { requestPort(): Promise<SerialPortLike> } };
    if (!nav.serial) {
      setLinkError('Web Serial is unavailable. Use Chrome or Edge on localhost or HTTPS.');
      return;
    }
    if (!beginLinkChange()) return;
    let port: SerialPortLike | undefined;
    let opened = false;
    try {
      port = await nav.serial.requestPort();
      await port.open({ baudRate: 921600 });
      opened = true;
      if (!port.readable) throw new Error('No readable stream');
      const decoder = new TextDecoderStream();
      const reader = decoder.readable.getReader();
      serialPipeRef.current = port.readable.pipeTo(decoder.writable).catch(() => {});
      portRef.current = port;
      readerRef.current = reader;
      setSimulating(false);
      setStatus(DEFAULT_STATUS);
      setLinkType('serial');
      setDfuMsg('');
      void readSerial(port, reader);
    } catch (err) {
      if (opened) await port?.close().catch(() => {});
      if (!(err instanceof DOMException && err.name === 'NotFoundError')) setLinkError(`Serial: ${String(err)}`);
    } finally {
      endLinkChange();
    }
  };

  const disconnect = async (cancelReader = true) => {
    if (changingLinkRef.current) return;
    changingLinkRef.current = true;
    setChangingLink(true);
    const { current: port } = portRef;
    const { current: reader } = readerRef;
    const { current: pipe } = serialPipeRef;
    const { current: dev } = hidRef;
    const { current: listener } = hidListenerRef;
    portRef.current = readerRef.current = serialPipeRef.current = hidRef.current = hidListenerRef.current = null;
    try {
      if (dev && listener) dev.removeEventListener('inputreport', listener);
      if (cancelReader) await reader?.cancel().catch(() => {});
      await pipe;
      if (port) await port.close();
      if (dev?.opened) await dev.close();
    } catch (err) {
      setLinkError(`Disconnect: ${String(err)}`);
    } finally {
      setLinkType('none');
      setStatus(DEFAULT_STATUS);
      endLinkChange();
    }
  };

  const handleDfuFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    setPendingDfuFile({ name: file.name, bytes });
    setDfuMsg(`Loaded ${file.name} (${bytes.length} bytes). Click "Start WebDFU Flash" to flash.`);
  };

  const startPendingDfuFlash = async () => {
    if (!pendingDfuFile) return;
    try {
      await flashFirmwareWebDFU(pendingDfuFile.bytes, (pct, msg) => setDfuMsg(`[${pct}%] ${msg}`));
      setPendingDfuFile(null);
    } catch (err) {
      setDfuMsg(`DFU Error: ${(err as Error).message}`);
    }
  };

  useEffect(() => {
    if (!simulating || !status.armed) return;
    const timer = setInterval(() => {
      const base = (activeEdge === 'release' ? 340 : 280) + Math.random() * 125;
      const t0Ticks = (Date.now() * 144000) >>> 0;
      const deltaTicks = Math.round(base * 144);
      const t1Ticks = (t0Ticks + deltaTicks) >>> 0;
      setSamples((prev) => [
        ...prev.slice(-999),
        { id: nextIdRef.current++, edge: activeEdge, latUs: base, pollUs: 125, timestamp: Date.now(), t0Ticks, t1Ticks },
      ]);
      if (!rawPausedRef.current) {
        const hex = activeEdge === 'release' ? '00 00 00 00 00 00 00 00' : '00 00 1D 00 00 00 00 00';
        setRawPackets((prev) => [
          ...prev.slice(-99),
          { id: nextRawIdRef.current++, t1Ticks, dtUs: 125, intf: 0, ep: 0x81, len: 8, hex, timestamp: Date.now() },
        ]);
      }
    }, 350);
    return () => clearInterval(timer);
  }, [simulating, status.armed, activeEdge]);

  const exportCsv = () => {
    const header = 'id,edge,latency_us,poll_interval_us,t0_ticks,t1_ticks,delta_ticks,timestamp_ms\n';
    const rows = samples
      .map((s) => {
        const dt =
          s.t0Ticks !== undefined && s.t1Ticks !== undefined ? (s.t1Ticks - s.t0Ticks) >>> 0 : '';
        return `${s.id},${s.edge},${s.latUs.toFixed(2)},${s.pollUs},${s.t0Ticks ?? ''},${s.t1Ticks ?? ''},${dt},${s.timestamp}`;
      })
      .join('\n');
    const blob = new Blob([header + rows], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `lattoll_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const saveSnapshot = () => {
    setSnapshots((prev) => [
      ...prev,
      {
        id: `${Date.now()}`,
        label: snapLabel.trim() || `Device ${prev.length + 1}`,
        edge: activeEdge,
        hz: status.hz,
        hs: status.hs,
        press: pressStats,
        release: releaseStats,
      },
    ]);
    setSnapLabel(`Device ${String.fromCharCode(66 + snapshots.length)}`);
  };

  const renameSnapshot = (id: string, label: string) => {
    setSnapshots((prev) => prev.map((snap) => (snap.id === id ? { ...snap, label } : snap)));
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <Zap size={20} color="#22d3ee" />
          <h1>Lattoll 8kHz Analyzer</h1>
          <span className={`badge ${connected || simulating ? 'ok' : ''}`}>
            {linkType === 'webhid'
              ? 'WebHID (P7)'
              : linkType === 'serial'
              ? 'Serial (WCH-Link)'
              : simulating
              ? 'Demo 8kHz Sim'
              : 'Disconnected'}
          </span>
          <span className={`badge ${status.hs ? 'hs' : ''}`}>
            {status.conn
              ? `${status.hs ? 'HS 8K' : 'FS 1K'} · ${status.hz} Hz (Δ${status.dtUs.toFixed(1)} µs)`
              : 'No DUT'}
          </span>
          {status.dbg && <span className="badge">{status.dbg}</span>}
        </div>

        <div className="actions control-group" role="group" aria-label="Connection and firmware">
          {!connected ? (
            <>
              <button className="btn primary" disabled={changingLink} onClick={connectWebHID}>
                <Cpu size={15} /> Connect WebHID (P7)
              </button>
              <button className="btn" disabled={changingLink} onClick={connectSerial}>
                <Plug size={15} /> Serial (COM)
              </button>
              <button className="btn" disabled={changingLink} onClick={() => {
                setStatus(simulating ? DEFAULT_STATUS : { ...DEFAULT_STATUS, conn: true, hs: true, hz: 7998, dtUs: 125.03 });
                setSimulating(!simulating);
              }}>
                <Activity size={15} /> {simulating ? 'Stop Sim' : 'Demo Sim'}
              </button>
            </>
          ) : (
            <>
              <button className="btn danger" disabled={changingLink} onClick={() => disconnect()}>
                <Unplug size={15} /> Disconnect
              </button>
              <button className="btn" onClick={sendEnterDfu} title="Reboot board into WebDFU bootloader">
                <Upload size={15} /> Enter DFU
              </button>
            </>
          )}

          <input
            ref={fileInputRef}
            type="file"
            accept=".bin"
            style={{ display: 'none' }}
            onChange={handleDfuFileChange}
          />
          <button className="btn" onClick={() => fileInputRef.current?.click()}>
            <Upload size={15} /> Flash .bin (WebDFU)
          </button>

        </div>
        <div className="actions control-group" role="group" aria-label="Capture controls">
          <select
            className="select"
            aria-label="Capture mode"
            value={status.mode}
            disabled={!connected && !simulating}
            onChange={(e) => sendMode(Number(e.target.value))}
          >
            {MODES.map((m, i) => (
              <option key={m} value={i}>
                {m}
              </option>
            ))}
          </select>

          <button
            className={`btn ${status.keyLock?.state === 1 ? 'primary' : ''}`}
            disabled={!connected}
            onClick={() => sendKeyLock(true)}
            title="Press one key on the test keyboard to lock testing to that key only"
          >
            {status.keyLock?.state === 1
              ? 'Press target key...'
              : status.keyLock?.state === 2
              ? `Key: ${formatKeyLock(status.keyLock)}`
              : 'Bind Key'}
          </button>
          {status.keyLock && status.keyLock.state !== 0 && (
            <button
              className="btn"
              disabled={!connected}
              onClick={() => sendKeyLock(false)}
              title="Clear key filter and listen to any key"
            >
              Any Key
            </button>
          )}

          <button className="btn" disabled={changingLink || (!connected && !simulating)} onClick={() => sendArmed(!status.armed)}>
            {status.armed ? <Pause size={15} /> : <Play size={15} />}
            {status.armed ? 'Pause' : 'Arm'}
          </button>

          <select
            className="select"
            aria-label="Debounce window"
            value={status.debounceMs ?? 20}
            disabled={!connected}
            onChange={(e) => sendDebounce(Number(e.target.value))}
            title="Probe blanking debounce window (ms)"
          >
            {[0, 10, 20, 50, 100, 150, 250].map((v) => (
              <option key={v} value={v}>
                DB: {v}ms
              </option>
            ))}
          </select>

          <select
            className="select"
            aria-label="Pairing timeout"
            value={status.timeoutMs ?? 100}
            disabled={!connected}
            onChange={(e) => sendTimeout(Number(e.target.value))}
            title="Max T0-to-T1 pairing timeout window (ms)"
          >
            {[25, 50, 100, 200, 500].map((v) => (
              <option key={v} value={v}>
                TO: {v}ms
              </option>
            ))}
          </select>

          <button className="btn" onClick={sendReset}>
            <RotateCcw size={15} /> Reset
          </button>

          <button className="btn" disabled={samples.length === 0} onClick={exportCsv}>
            <Download size={15} /> CSV
          </button>
        </div>
      </header>

      {linkError && <p className="card error" role="alert">{linkError}</p>}

      {(dfuMsg || pendingDfuFile) && (
        <div
          className="card"
          style={{
            padding: '10px 16px',
            color: '#22d3ee',
            fontSize: '0.88rem',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
          }}
        >
          <span role="status">{dfuMsg}</span>
          {pendingDfuFile && (
            <button className="btn primary" onClick={startPendingDfuFlash}>
              <Upload size={15} /> Start WebDFU Flash ({pendingDfuFile.name})
            </button>
          )}
        </div>
      )}

      <StatPanel
        title={activeEdge === 'release' ? 'Release Latency (Break / Rapid Trigger)' : 'Press Latency (Make)'}
        accentClass={activeEdge === 'release' ? 'orange' : 'cyan'}
        stats={activeStats}
      />

      <div className="card">
        <div className="card-title">
          <span className={activeEdge === 'release' ? 'orange' : 'cyan'}>
            {activeEdge === 'release' ? 'Release Latency Timeline' : 'Press Latency Timeline'}
          </span>
          <span>Missed Microframes: {status.miss}</span>
        </div>
        {activeSamples.length ? <TimelineChart samples={activeSamples} edge={activeEdge} /> : (
          <p className="empty">{!connected && !simulating ? "Connect your tester or start Demo Sim to see measurements." : `No ${activeEdge} samples yet.`}</p>
        )}
      </div>

      <div className="card">
        <div className="card-title">
          <span>125 µs Microframe Distribution ({activeEdge === 'release' ? 'Release' : 'Press'})</span>
          <span>{activeSamples.length} samples</span>
        </div>
        {activeSamples.length ? <HistogramChart samples={activeSamples} edge={activeEdge} /> : <p className="empty">Distribution appears after the first sample.</p>}
      </div>

      <div className="card">
        <div className="card-title">
          <span>A/B Device Comparison</span>
          <div className="actions">
            <input
              className="input"
              aria-label="Snapshot label"
              value={snapLabel}
              onChange={(e) => setSnapLabel(e.target.value)}
              placeholder="Label (e.g. Wooting 80HE 8k)"
            />
            <button className="btn" disabled={activeSamples.length === 0} onClick={saveSnapshot}>
              <Plus size={15} /> Save Snapshot
            </button>
          </div>
        </div>

        {snapshots.length === 0 ? (
          <div style={{ color: '#8b98b0', fontSize: '0.85rem' }}>
            Run 50–100 samples on Device A, click "Save Snapshot", then swap to Device B to compare mean, Std Dev & P99 differences.
          </div>
        ) : (
          <div className="table-scroll" role="region" aria-label="Snapshot comparison" tabIndex={0}>
          <table className="cmp-table">
            <thead>
              <tr>
                <th>Device</th>
                <th>Mode</th>
                <th>Link</th>
                <th>Mean</th>
                <th>Std Dev</th>
                <th>P99</th>
                <th>Min</th>
                <th>Δ vs First</th>
              </tr>
            </thead>
            <tbody>
              {snapshots.map((snap, idx) => {
                const st = snap.edge === 'release' ? snap.release : snap.press;
                const base = snapshots[0].edge === 'release' ? snapshots[0].release : snapshots[0].press;
                const delta = idx === 0 ? 0 : st.meanUs - base.meanUs;
                const isRel = snap.edge === 'release';
                return (
                  <tr key={snap.id}>
                    <td>
                      <input
                        className="input cmp-name-input"
                        value={snap.label}
                        onChange={(e) => renameSnapshot(snap.id, e.target.value)}
                        aria-label={`Rename ${snap.label}`}
                      />
                    </td>
                    <td className={isRel ? 'orange' : 'cyan'}>{isRel ? 'Release' : 'Press'}</td>
                    <td>
                      {snap.hs ? 'HS' : 'FS'} {snap.hz} Hz
                    </td>
                    <td className={isRel ? 'orange' : 'cyan'}>{formatUs(st.meanUs)}</td>
                    <td>{formatUs(st.stddevUs)}</td>
                    <td>{formatUs(st.p99Us)}</td>
                    <td>{formatUs(st.minUs)}</td>
                    <td>{idx === 0 ? 'Baseline' : `${delta >= 0 ? '+' : ''}${delta.toFixed(1)} µs`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-title">
          <span>Raw HID &amp; Timestamps (144 MHz ticks)</span>
          <div className="actions">
            <button
              aria-pressed={rawTab === 'hid'}
              className={`btn ${rawTab === 'hid' ? 'primary' : ''}`}
              onClick={() => setRawTab('hid')}
            >
              Raw HID Packets ({rawPackets.length})
            </button>
            <button
              aria-pressed={rawTab === 'samples'}
              className={`btn ${rawTab === 'samples' ? 'primary' : ''}`}
              onClick={() => setRawTab('samples')}
            >
              Sample Timestamps ({activeSamples.length})
            </button>
            <button className="btn" disabled={rawTab !== "hid"} onClick={() => setRawPaused((p) => !p)}>
              {rawPaused ? 'Resume Log' : 'Pause Log'}
            </button>
            <button className="btn" disabled={rawTab !== "hid" || !rawPackets.length} onClick={() => setRawPackets([])}>
              Clear
            </button>
          </div>
        </div>

        <div className="raw-scroll table-scroll" role="region" aria-label="Raw measurements" tabIndex={0}>
          {rawTab === 'hid' ? (
            rawPackets.length === 0 ? (
              <div style={{ color: '#8b98b0', fontSize: '0.85rem' }}>
                No raw HID packets captured yet. Connect a device and press keys to see raw reports and T1 timestamps.
              </div>
            ) : (
              <table className="cmp-table mono">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>IF / EP</th>
                    <th>Len</th>
                    <th>T1 (ticks @144MHz)</th>
                    <th>Δt (µs)</th>
                    <th>Raw Hex Bytes</th>
                  </tr>
                </thead>
                <tbody>
                  {[...rawPackets].reverse().map((p) => (
                    <tr key={p.id}>
                      <td>{p.id}</td>
                      <td>
                        IF{p.intf} · 0x{p.ep.toString(16).toUpperCase().padStart(2, '0')}
                      </td>
                      <td>{p.len}</td>
                      <td>{p.t1Ticks}</td>
                      <td>{p.dtUs}</td>
                      <td className="cyan">{p.hex}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          ) : activeSamples.length === 0 ? (
            <div style={{ color: '#8b98b0', fontSize: '0.85rem' }}>
              No latency samples yet.
            </div>
          ) : (
            <table className="cmp-table mono">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Edge</th>
                  <th>T0 (ticks)</th>
                  <th>T1 (ticks)</th>
                  <th>Δ ticks</th>
                  <th>Latency (µs)</th>
                  <th>Poll (µs)</th>
                </tr>
              </thead>
              <tbody>
                {[...activeSamples]
                  .slice(-100)
                  .reverse()
                  .map((s) => {
                    const dt =
                      s.t0Ticks !== undefined && s.t1Ticks !== undefined
                        ? (s.t1Ticks - s.t0Ticks) >>> 0
                        : null;
                    return (
                      <tr key={s.id}>
                        <td>{s.id}</td>
                        <td className={s.edge === 'release' ? 'orange' : 'cyan'}>{s.edge}</td>
                        <td>{s.t0Ticks ?? '—'}</td>
                        <td>{s.t1Ticks ?? '—'}</td>
                        <td>{dt ?? '—'}</td>
                        <td>{s.latUs.toFixed(2)}</td>
                        <td>{s.pollUs}</td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

export default App;
