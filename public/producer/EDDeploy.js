import {
	EVERDRIVE_DEV_ID_N8_PRO,
	EVERDRIVE_PROTOCOL_ID_N8,
	EVERDRIVE_STATUS_KEY,
	EVERDRIVE_STATUS2_KEY,
	GET_STATUS_CMD,
	GET_STATUS2_CMD,
	PROTOCOL_SPECS,
	SERIAL_DEVICE_PROFILES,
	SYNC_FLUSH_BYTES,
	SerialByteReader,
	createFIFOCommand,
	getEDCommandHeader,
} from './EDClient.js';

export const ED2NTC_PATCH_URL = '/producer/ed2ntc261206.bps';
export const ED2NTC_ROM_FILENAME = 'TetrisGYM-v6-ed2ntc-261206.nes';
export const ED2NTC_SD_PATH = `usb-games/${ED2NTC_ROM_FILENAME}`;

const CMD_F_FOPN = 0xc9;
const CMD_F_FWR = 0xcc;
const CMD_F_FCLOSE = 0xce;
const CMD_F_DIR_MK = 0xd2;

const FA_WRITE = 0x02;
const FA_CREATE_ALWAYS = 0x08;
const OPEN_WRITE_MODE = FA_WRITE | FA_CREATE_ALWAYS;

const FAT_OK = 0x00;
const FAT_EXIST = 0x08;

const ACK_BLOCK_SIZE = 1024;
const TX_MAX_BLOCK_SIZE = 4096;

const MENU_CMD_TEST = new Uint8Array([0x2a, 0x74]); // "*t"
const MENU_CMD_INSTALL = new Uint8Array([0x2a, 0x6e]); // "*n"
const MENU_CMD_START = new Uint8Array([0x2a, 0x73]); // "*s"
const MENU_TEST_ACK = 0x6b; // 'k'

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_VERIFY_TIMEOUT_MS = 500;
const DEFAULT_VERIFY_ATTEMPTS = 5;
const DEFAULT_MENU_TIMEOUT_MS = 250;
const DEFAULT_INSTALL_TIMEOUT_MS = 15000;
const DEFAULT_PROBE_TIMEOUT_MS = 200;
const DEFAULT_DRAIN_IDLE_MS = 20;
const DEFAULT_DRAIN_MAX_MS = 80;

const textEncoder = new TextEncoder();

function encodeUint16LE(value) {
	return new Uint8Array([value & 0xff, (value >> 8) & 0xff]);
}

function encodeUint32LE(value) {
	return new Uint8Array([
		value & 0xff,
		(value >> 8) & 0xff,
		(value >> 16) & 0xff,
		(value >> 24) & 0xff,
	]);
}

export function encodeEdString(str) {
	const strBytes = textEncoder.encode(str);
	const out = new Uint8Array(2 + strBytes.length);
	out.set(encodeUint16LE(strBytes.length), 0);
	out.set(strBytes, 2);
	return out;
}

/**
 * Matches krikzz/edlink Link.TxData quirk: split 512-byte writes into two
 * 256-byte transfers so USB CDC bulk packets don't stall on exact 512B boundaries.
 */
export async function writeChunked(writer, data) {
	const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
	let offset = 0;
	while (offset < u8.length) {
		let block = Math.min(u8.length - offset, TX_MAX_BLOCK_SIZE);
		if (block === 512) {
			block = 256;
		}
		await writer.write(u8.subarray(offset, offset + block));
		offset += block;
	}
}

export async function readEdStatus(
	byteReader,
	writer,
	timeoutMs = DEFAULT_TIMEOUT_MS
) {
	await writer.write(GET_STATUS_CMD);
	const resp = await byteReader.readBytes(2, timeoutMs);
	if (resp[1] !== EVERDRIVE_STATUS_KEY[0]) {
		throw new Error(
			`Unexpected EverDrive status key: 0x${resp[1].toString(16).padStart(2, '0')}`
		);
	}
	return resp[0];
}

export async function verifyEverDrive(
	byteReader,
	writer,
	{
		attempts = DEFAULT_VERIFY_ATTEMPTS,
		verifyTimeoutMs = DEFAULT_VERIFY_TIMEOUT_MS,
		drainIdleMs = DEFAULT_DRAIN_IDLE_MS,
		drainMaxMs = DEFAULT_DRAIN_MAX_MS,
	} = {}
) {
	await writer.write(SYNC_FLUSH_BYTES);
	await byteReader.drain(drainIdleMs, drainMaxMs).catch(() => {});

	let verified = false;
	for (let i = 0; i < attempts; i++) {
		await writer.write(GET_STATUS_CMD);
		try {
			const resp = await byteReader.readPacket(
				2,
				EVERDRIVE_STATUS_KEY,
				verifyTimeoutMs
			);
			if (resp[1] === EVERDRIVE_STATUS_KEY[0]) {
				verified = true;
				break;
			}
		} catch (err) {
			if (err?.code !== 'ETIMEDOUT') {
				throw err;
			}
			await byteReader.drain(drainIdleMs, drainMaxMs).catch(() => {});
		}
	}

	if (!verified) {
		return { verified: false, firmwareGen: 'unknown' };
	}

	await byteReader.drain(drainIdleMs, drainMaxMs).catch(() => {});

	let firmwareGen = 'gen1';
	await writer.write(GET_STATUS2_CMD);
	try {
		const resp2 = await byteReader.readBytes(4, Math.min(verifyTimeoutMs, 100));
		if (
			resp2[0] === EVERDRIVE_STATUS2_KEY &&
			resp2[1] === EVERDRIVE_PROTOCOL_ID_N8 &&
			resp2[2] === EVERDRIVE_DEV_ID_N8_PRO
		) {
			firmwareGen = 'gen2';
		}
	} catch (err) {
		if (err?.code !== 'ETIMEDOUT') {
			throw err;
		}
		await byteReader.drain(drainIdleMs, drainMaxMs).catch(() => {});
	}

	return { verified: true, firmwareGen };
}

export async function testEverDriveMenu(
	byteReader,
	writer,
	{
		menuTimeoutMs = DEFAULT_MENU_TIMEOUT_MS,
		drainIdleMs = DEFAULT_DRAIN_IDLE_MS,
		drainMaxMs = DEFAULT_DRAIN_MAX_MS,
	} = {}
) {
	await writer.write(createFIFOCommand(MENU_CMD_TEST));
	try {
		const resp = await byteReader.readBytes(1, menuTimeoutMs);
		if (resp[0] === MENU_TEST_ACK) {
			return true;
		}
	} catch (err) {
		if (err?.code !== 'ETIMEDOUT') {
			throw err;
		}
	}

	await byteReader.drain(drainIdleMs, drainMaxMs).catch(() => {});
	return false;
}

export async function probeRunningRom(
	byteReader,
	writer,
	{
		probeTimeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
		drainIdleMs = DEFAULT_DRAIN_IDLE_MS,
		drainMaxMs = DEFAULT_DRAIN_MAX_MS,
	} = {}
) {
	for (const protocolName of ['v5_slice', 'v1']) {
		const spec = PROTOCOL_SPECS[protocolName];
		await writer.write(spec.cmd);
		try {
			const pkt = await byteReader.readPacket(
				spec.size,
				spec.tail,
				probeTimeoutMs
			);
			const valid = spec.validate
				? spec.validate(pkt)
				: pkt[pkt.length - 2] === spec.tail[0] &&
					pkt[pkt.length - 1] === spec.tail[1];
			if (valid) {
				return protocolName === 'v5_slice' ? 'running_v5_slice' : 'running_v1';
			}
		} catch (err) {
			if (err?.code !== 'ETIMEDOUT') {
				throw err;
			}
		}
		await byteReader.drain(drainIdleMs, drainMaxMs).catch(() => {});
	}
	return null;
}

export async function makeParentDirs(
	byteReader,
	writer,
	sdPath,
	timeoutMs = DEFAULT_TIMEOUT_MS
) {
	const normalized = sdPath.replace(/^\/+/, '');
	let idx = 0;
	while (true) {
		idx = normalized.indexOf('/', idx);
		if (idx < 0) break;
		const dir = normalized.slice(0, idx);
		if (dir) {
			const header = new Uint8Array(getEDCommandHeader(CMD_F_DIR_MK));
			const strBytes = encodeEdString(dir);
			const cmd = new Uint8Array(header.length + strBytes.length);
			cmd.set(header, 0);
			cmd.set(strBytes, header.length);
			await writer.write(cmd);

			const status = await readEdStatus(byteReader, writer, timeoutMs);
			if (status !== FAT_OK && status !== FAT_EXIST) {
				throw new Error(
					`Failed to create SD directory "${dir}" (FAT error 0x${status.toString(16).padStart(2, '0')})`
				);
			}
		}
		idx += 1;
	}
}

export async function uploadFileToSd(
	byteReader,
	writer,
	sdPath,
	romBytes,
	{ onProgress, timeoutMs = DEFAULT_TIMEOUT_MS } = {}
) {
	const u8 =
		romBytes instanceof Uint8Array ? romBytes : new Uint8Array(romBytes);
	const cleanPath = sdPath.replace(/^\/+/, '');

	await makeParentDirs(byteReader, writer, cleanPath, timeoutMs);

	// 1. CMD_F_FOPN (0xC9)
	const openHdr = new Uint8Array(getEDCommandHeader(CMD_F_FOPN));
	const pathStr = encodeEdString(cleanPath);
	const openCmd = new Uint8Array(openHdr.length + 1 + pathStr.length);
	openCmd.set(openHdr, 0);
	openCmd[openHdr.length] = OPEN_WRITE_MODE;
	openCmd.set(pathStr, openHdr.length + 1);
	await writer.write(openCmd);

	const openStatus = await readEdStatus(byteReader, writer, timeoutMs);
	if (openStatus !== FAT_OK) {
		throw new Error(
			`Failed to open SD file "${cleanPath}" (FAT error 0x${openStatus.toString(16).padStart(2, '0')})`
		);
	}

	const closeFile = async (closeTimeoutMs = timeoutMs) => {
		await writer.write(new Uint8Array(getEDCommandHeader(CMD_F_FCLOSE)));
		return await readEdStatus(byteReader, writer, closeTimeoutMs);
	};

	// 2. CMD_F_FWR (0xCC) with TxDataACK (1024-byte blocks)
	try {
		const wrHdr = new Uint8Array(getEDCommandHeader(CMD_F_FWR));
		const wrLen = encodeUint32LE(u8.length);
		const wrCmd = new Uint8Array(wrHdr.length + wrLen.length);
		wrCmd.set(wrHdr, 0);
		wrCmd.set(wrLen, wrHdr.length);
		await writer.write(wrCmd);

		let offset = 0;
		onProgress?.({ stage: 'uploading', written: 0, total: u8.length });

		while (offset < u8.length) {
			const ack = (await byteReader.readBytes(1, timeoutMs))[0];
			if (ack !== FAT_OK) {
				throw new Error(
					`EverDrive SD write ACK error: 0x${ack.toString(16).padStart(2, '0')}`
				);
			}

			const block = Math.min(u8.length - offset, ACK_BLOCK_SIZE);
			await writeChunked(writer, u8.subarray(offset, offset + block));
			offset += block;
			onProgress?.({ stage: 'uploading', written: offset, total: u8.length });
		}

		const writeStatus = await readEdStatus(byteReader, writer, timeoutMs);
		if (writeStatus !== FAT_OK) {
			throw new Error(
				`SD write failed (FAT error 0x${writeStatus.toString(16).padStart(2, '0')})`
			);
		}
	} catch (err) {
		await closeFile(Math.min(timeoutMs, 500)).catch(() => {});
		throw err;
	}

	// 3. CMD_F_FCLOSE (0xCE)
	const closeStatus = await closeFile();
	if (closeStatus !== FAT_OK) {
		throw new Error(
			`Failed to close SD file (FAT error 0x${closeStatus.toString(16).padStart(2, '0')})`
		);
	}
}

export async function installAndStartApp(
	byteReader,
	writer,
	sdPath,
	{ onProgress, installTimeoutMs = DEFAULT_INSTALL_TIMEOUT_MS } = {}
) {
	const cleanPath = sdPath.replace(/^\/+/, '');
	onProgress?.({ stage: 'installing' });

	await writer.write(createFIFOCommand(MENU_CMD_INSTALL));
	const pathBytes = textEncoder.encode(cleanPath);
	await writer.write(createFIFOCommand(encodeUint16LE(pathBytes.length)));
	await writer.write(createFIFOCommand(pathBytes));

	const status = (await byteReader.readBytes(1, installTimeoutMs))[0];
	if (status !== FAT_OK) {
		throw new Error(
			`EverDrive app install error: 0x${status.toString(16).padStart(2, '0')}`
		);
	}

	const mapIdxBytes = await byteReader.readBytes(2, installTimeoutMs);
	const mapIdx = mapIdxBytes[0] | (mapIdxBytes[1] << 8);

	onProgress?.({ stage: 'starting' });
	await writer.write(createFIFOCommand(MENU_CMD_START));

	return mapIdx;
}

export async function deployRomToEverDrive(port, romBytes, options = {}) {
	const sdPath = options.sdPath ?? ED2NTC_SD_PATH;
	const onProgress = options.onProgress;
	const profile = SERIAL_DEVICE_PROFILES.everdrive;

	try {
		await port.open({
			baudRate: profile.baudRate,
			bufferSize: profile.bufferSize,
		});
	} catch (err) {
		if (err.name !== 'InvalidStateError') {
			throw err;
		}
	}

	if (!port.readable || !port.writable) {
		try {
			await port.close();
		} catch {}
		throw new Error('EverDrive serial port streams unavailable');
	}

	if (port.readable.locked || port.writable.locked) {
		throw new Error('EverDrive serial port streams are currently locked');
	}

	let byteReader = null;
	let writer = null;

	try {
		byteReader = new SerialByteReader(port.readable.getReader());
		writer = port.writable.getWriter();

		const { verified, firmwareGen } = await verifyEverDrive(
			byteReader,
			writer,
			{
				attempts: options.attempts ?? DEFAULT_VERIFY_ATTEMPTS,
				verifyTimeoutMs: options.verifyTimeoutMs ?? DEFAULT_VERIFY_TIMEOUT_MS,
				drainIdleMs: options.drainIdleMs ?? DEFAULT_DRAIN_IDLE_MS,
				drainMaxMs: options.drainMaxMs ?? DEFAULT_DRAIN_MAX_MS,
			}
		);
		if (!verified) {
			return { status: 'not_everdrive' };
		}

		const inMenu = await testEverDriveMenu(byteReader, writer, {
			menuTimeoutMs: options.menuTimeoutMs ?? DEFAULT_MENU_TIMEOUT_MS,
			drainIdleMs: options.drainIdleMs ?? DEFAULT_DRAIN_IDLE_MS,
			drainMaxMs: options.drainMaxMs ?? DEFAULT_DRAIN_MAX_MS,
		});
		if (inMenu) {
			await uploadFileToSd(byteReader, writer, sdPath, romBytes, {
				onProgress,
				timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
			});
			const mapIdx = await installAndStartApp(byteReader, writer, sdPath, {
				onProgress,
				installTimeoutMs:
					options.installTimeoutMs ?? DEFAULT_INSTALL_TIMEOUT_MS,
			});
			return {
				status: 'launched',
				sdPath,
				mapIdx,
				firmwareGen,
			};
		}

		const runningState = await probeRunningRom(byteReader, writer, {
			probeTimeoutMs: options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS,
			drainIdleMs: options.drainIdleMs ?? DEFAULT_DRAIN_IDLE_MS,
			drainMaxMs: options.drainMaxMs ?? DEFAULT_DRAIN_MAX_MS,
		});
		if (runningState) {
			return {
				status: runningState,
				firmwareGen,
			};
		}

		return {
			status: 'not_in_menu',
			firmwareGen,
		};
	} finally {
		if (byteReader) {
			await byteReader.close();
		}
		try {
			writer?.releaseLock();
		} catch {}
		try {
			await port.close();
		} catch {}
	}
}
