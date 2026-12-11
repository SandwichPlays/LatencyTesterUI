/* Standard USB DFU 1.1 WebUSB Flasher for Lattoll CH32V307 Bootloader (VID 0x1209, PID 0x8002) */

const DFU_VID = 0x1209;
const DFU_PID = 0x8002;
const DFU_XFER_SIZE = 64;

const DFU_DNLOAD = 1;
const DFU_GETSTATUS = 3;
const DFU_CLRSTATUS = 4;
const DFU_ABORT = 6;

interface USBDeviceLike {
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(configValue: number): Promise<void>;
  claimInterface(interfaceNumber: number): Promise<void>;
  controlTransferOut(
    setup: { requestType: 'class'; recipient: 'interface'; request: number; value: number; index: number },
    data?: BufferSource
  ): Promise<{ status: string }>;
  controlTransferIn(
    setup: { requestType: 'class'; recipient: 'interface'; request: number; value: number; index: number },
    length: number
  ): Promise<{ status: string; data?: DataView }>;
}

async function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function getStatus(dev: USBDeviceLike): Promise<{ status: number; pollTimeout: number; state: number }> {
  const res = await dev.controlTransferIn(
    { requestType: 'class', recipient: 'interface', request: DFU_GETSTATUS, value: 0, index: 0 },
    6
  );
  if (!res.data || res.data.byteLength < 6) {
    throw new Error('DFU_GETSTATUS failed');
  }
  const status = res.data.getUint8(0);
  const pollTimeout =
    res.data.getUint8(1) | (res.data.getUint8(2) << 8) | (res.data.getUint8(3) << 16);
  const state = res.data.getUint8(4);
  return { status, pollTimeout, state };
}

async function step<T>(label: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw new Error(`${label}: ${(err as Error).message}`);
  }
}

export async function flashFirmwareWebDFU(
  firmwareBytes: Uint8Array,
  onProgress: (pct: number, msg: string) => void
): Promise<void> {
  const nav = navigator as unknown as {
    usb?: { requestDevice(opts: { filters: Array<{ vendorId: number; productId: number }> }): Promise<USBDeviceLike> };
  };
  if (!nav.usb) {
    throw new Error('WebUSB is not supported in this browser. Use Chrome or Edge.');
  }

  onProgress(0, 'Select "Lattoll WebDFU Bootloader" in browser popup...');
  const dev = await nav.usb.requestDevice({
    filters: [{ vendorId: DFU_VID, productId: DFU_PID }],
  });

  await dev.open();
  try {
    await dev.selectConfiguration(1);
    await dev.claimInterface(0);

    /* Clear any prior DFU error or stale state */
    try {
      const st0 = await step('init-getStatus', () => getStatus(dev));
      if (st0.state === 10) {
        await step('clrStatus', () =>
          dev.controlTransferOut({
            requestType: 'class',
            recipient: 'interface',
            request: DFU_CLRSTATUS,
            value: 0,
            index: 0,
          })
        );
      } else if (st0.state !== 2) {
        await step('abort', () =>
          dev.controlTransferOut({
            requestType: 'class',
            recipient: 'interface',
            request: DFU_ABORT,
            value: 0,
            index: 0,
          })
        );
      }
    } catch {
      await step('clrStatus', () =>
        dev.controlTransferOut({
          requestType: 'class',
          recipient: 'interface',
          request: DFU_CLRSTATUS,
          value: 0,
          index: 0,
        })
      );
    }

    const totalBlocks = Math.ceil(firmwareBytes.length / DFU_XFER_SIZE);
    for (let blk = 0; blk < totalBlocks; blk++) {
      const start = blk * DFU_XFER_SIZE;
      const chunk = firmwareBytes.slice(start, Math.min(start + DFU_XFER_SIZE, firmwareBytes.length));

      await step(`dnload blk ${blk}`, () =>
        dev.controlTransferOut(
          {
            requestType: 'class',
            recipient: 'interface',
            request: DFU_DNLOAD,
            value: blk,
            index: 0,
          },
          chunk
        )
      );

      /* First GETSTATUS puts bootloader into dfuDNBUSY and starts Flash erase/program */
      let st = await step(`getStatus blk ${blk}`, () => getStatus(dev));
      while (st.state === 4) {
        /* 4KB Flash page erase every 64 blocks (~40-60ms), program only (~1-2ms) */
        await sleep(blk % 64 === 0 ? 85 : 10);
        st = await step(`getStatus blk ${blk}`, () => getStatus(dev));
      }
      if (st.status !== 0) {
        throw new Error(`DFU write failed at block ${blk} (status=${st.status})`);
      }

      const pct = Math.round(((blk + 1) / totalBlocks) * 95);
      onProgress(pct, `Flashing block ${blk + 1}/${totalBlocks}...`);
    }

    /* Zero-length DNLOAD triggers manifestation & reboot */
    onProgress(98, 'Finalizing & rebooting...');
    await step('manifest', () =>
      dev.controlTransferOut({
        requestType: 'class',
        recipient: 'interface',
        request: DFU_DNLOAD,
        value: totalBlocks,
        index: 0,
      })
    );
    try {
      await getStatus(dev);
    } catch {
      /* Device resets immediately after manifestation */
    }
    onProgress(100, 'Flashed! Device rebooted into app.');
  } finally {
    try {
      await dev.close();
    } catch {
      /* ignore */
    }
  }
}
