// Request and report Data as-is
// Handle errors and reconnections
import {
	ED_V5_FRAME_SIZE,
	ED_V5_FRAME_TAIL,
	ED_V5_SLICE_FRAME_SIZE,
	ED_V5_SLICE_HEADER,
	ED_V5_SLICE_TAIL,
	isValidEDV5SlicePacket,
	readEDFrameCounter,
	readEDV5FrameCounter,
	readEDV5SliceFrameCounter,
} from '../js/MemoryFrame.js';

const EVERDRIVE_N8_PRO_GEN2 = { usbVendorId: 0x38df, usbProductId: 0x0017 };
const EVERDRIVE_N8_PRO_GEN1 = { usbVendorId: 0x0483, usbProductId: 0x5740 };
const EVERDRIVE_N8_PRO_FILTERS = [EVERDRIVE_N8_PRO_GEN2, EVERDRIVE_N8_PRO_GEN1];
const GYMP2_USB = { usbVendorId: 0x1a86, usbProductId: 0x7523 };
export const SPP_SERVICE_CLASS_ID = '00001101-0000-1000-8000-00805f9b34fb';

export const SERIAL_DEVICE_PROFILES = {
	everdrive: {
		id: 'everdrive',
		device: 'EverDrive N8 PRO',
		mode: 'everdrive',
		label: 'EverDrive N8 Pro - Direct USB Capture',
		filter: EVERDRIVE_N8_PRO_GEN2,
		filters: EVERDRIVE_N8_PRO_FILTERS,
		matchPort: info =>
			EVERDRIVE_N8_PRO_FILTERS.some(
				f =>
					info.usbVendorId === f.usbVendorId &&
					info.usbProductId === f.usbProductId
			),
		baudRate: 115200,
		bufferSize: 8192,
		releaseControlSignals: false,
		openRetries: 1,
		verifyTimeoutMs: 500,
		verifyAttempts: 10,
		sendSyncFlush: true,
		probeEverDriveGen2: true,
		probeGymP2Info: false,
		supportsConsoleCommands: true,
		probeOrder: ['v5_slice', 'v1'],
	},
	gymp2_usb: {
		id: 'gymp2_usb',
		device: 'GymP2 (USB)',
		mode: 'gymp2_usb',
		label: 'GymP2 - Direct USB Capture',
		filter: GYMP2_USB,
		matchPort: info =>
			info.usbVendorId === GYMP2_USB.usbVendorId &&
			info.usbProductId === GYMP2_USB.usbProductId,
		baudRate: 460800,
		bufferSize: 8192,
		releaseControlSignals: true,
		openRetries: 1,
		verifyTimeoutMs: 400,
		verifyAttempts: 20,
		probeGymP2Info: true,
		// Port 2 is currently 1-way (NES -> dongle); enable once GymP2 supports 2-way comm
		supportsConsoleCommands: false,
		probeOrder: ['v5_slice', 'v5', 'v1'],
	},
	gymp2_bt: {
		id: 'gymp2_bt',
		device: 'GymP2 (Bluetooth)',
		mode: 'gymp2_bt',
		label: 'GymP2 - Bluetooth Capture',
		filter: { bluetoothServiceClassId: SPP_SERVICE_CLASS_ID },
		matchPort: info => {
			const id = info.bluetoothServiceClassId;
			return (
				id === 0x1101 ||
				(typeof id === 'string' && id.toLowerCase() === SPP_SERVICE_CLASS_ID)
			);
		},
		baudRate: 115200,
		bufferSize: 8192,
		releaseControlSignals: false,
		openRetries: 3,
		verifyTimeoutMs: 500,
		verifyAttempts: 16,
		probeGymP2Info: true,
		// Port 2 is currently 1-way (NES -> dongle); enable once GymP2 supports 2-way comm
		supportsConsoleCommands: false,
		probeOrder: ['v5_slice', 'v5', 'v1'],
	},
};

export function isSerialDeviceId(deviceId) {
	return Boolean(deviceId && Object.hasOwn(SERIAL_DEVICE_PROFILES, deviceId));
}

export const EVERDRIVE_CMD = {
	SEND_STATS: 0x42,
	SEND_V5_SLICE: 0x43,
	SEND_V5: 0x44,
	SET_SEED: 0x50,
	SET_PLAYER_TAG: 0x51,
	SEND_INPUT: 0x52,
};

const EVERDRIVE_CMD_GET_STATUS = 0x10;
const EVERDRIVE_CMD_MEM_WR = 0x1a;
const EVERDRIVE_CMD_GET_STATUS2 = 0x40;
const EVERDRIVE_CMD_SEND_STATS = EVERDRIVE_CMD.SEND_STATS;
const EVERDRIVE_CMD_SEND_V5_SLICE = EVERDRIVE_CMD.SEND_V5_SLICE;
const EVERDRIVE_CMD_SEND_V5 = EVERDRIVE_CMD.SEND_V5;
const EVERDRIVE_ADDR_FIFO = 0x1810000;
export const EVERDRIVE_STATUS2_KEY = 0x5a;
export const EVERDRIVE_PROTOCOL_ID_N8 = 0x06;
export const EVERDRIVE_DEV_ID_N8_PRO = 0x17;
const GYMP2_CMD_INFO = 0xf3;
const GAME_FRAME_SIZE = 237;
const GAME_V5_FRAME_SIZE = ED_V5_FRAME_SIZE;
export const EVERDRIVE_STATUS_KEY = [0xa5];
const GAME_FRAME_TAIL = [0xaa, 0xaa];
const GAME_V5_FRAME_TAIL = ED_V5_FRAME_TAIL;
export const SYNC_FLUSH_BYTES = new Uint8Array(66);

const MENU_CMD_TEST = new Uint8Array([0x2a, 0x74]); // "*t"
const MENU_TEST_ACK = 0x6b; // 'k'

const MAX_BUFFERED_BYTES = 8192;
const FRAME_TIMEOUT_MS = 1000;
const INFO_TIMEOUT_MS = 300;
const V5_PROBE_TIMEOUT_MS = 200;
const DRAIN_IDLE_MS = 30;
const DRAIN_MAX_MS = 150;
const RETRY_DELAY_MS = 250;
const OPEN_RETRY_DELAY_MS = 500;

const COMMAND_COOLDOWNS_MS = {
	seed: 300,
	tag: 200,
	input: 100,
};

const COALESCE_COMMAND_TYPES = new Set(['seed', 'tag']);

/**
 * Map a player tag character ('1'..'9', 'A'..'Z', '-') or raw byte (0..255)
 * to the TetrisGYM CHR tile ID for $20F3 rendering ('0'..'9' -> 0x00..0x09, 'A'..'Z' -> 0x0A..0x23, '-' -> 0x24).
 */
export function charToNesTile(tag) {
	if (tag == null || tag === '') {
		return 0x00;
	}
	if (typeof tag === 'number') {
		return Number.isInteger(tag) && tag >= 0 && tag <= 255 ? tag & 0xff : 0x00;
	}
	if (typeof tag !== 'string') {
		return 0x00;
	}
	const trimmed = tag.trim().toUpperCase();
	if (!trimmed) {
		return 0x00;
	}
	const ch = trimmed[0];
	const code = ch.charCodeAt(0);
	if (code >= 48 && code <= 57) {
		return code - 48; // '0'..'9' -> 0x00..0x09
	}
	if (code >= 65 && code <= 90) {
		return code - 65 + 10; // 'A'..'Z' -> 0x0A..0x23
	}
	if (ch === '-') {
		return 0x24;
	}
	return 0x00;
}

export function getEDCommandHeader(command) {
	// prettier-ignore
	return [
		'+'.charCodeAt(0),
		'+'.charCodeAt(0) ^ 0xff,
		command,
		command ^ 0xff
	];
}

export const GET_STATUS_CMD = new Uint8Array(
	getEDCommandHeader(EVERDRIVE_CMD_GET_STATUS)
);

export const GET_STATUS2_CMD = new Uint8Array(
	getEDCommandHeader(EVERDRIVE_CMD_GET_STATUS2)
);

const GYMP2_INFO_CMD = new Uint8Array([
	...getEDCommandHeader(GYMP2_CMD_INFO),
	0x00,
]);

export function createFIFOCommand(bytes) {
	const payload = typeof bytes === 'number' ? [bytes] : Array.from(bytes);
	const len = payload.length;
	return new Uint8Array([
		...getEDCommandHeader(EVERDRIVE_CMD_MEM_WR),
		EVERDRIVE_ADDR_FIFO & 0xff,
		(EVERDRIVE_ADDR_FIFO >> 8) & 0xff,
		(EVERDRIVE_ADDR_FIFO >> 16) & 0xff,
		(EVERDRIVE_ADDR_FIFO >> 24) & 0xff,
		len & 0xff,
		(len >> 8) & 0xff,
		(len >> 16) & 0xff,
		(len >> 24) & 0xff,
		0,
		...payload,
	]);
}

// ref: https://github.com/zohassadar/EDN8-PRO/blob/nestrischamps/edlink-n8/edlink-n8/Edio.cs#L622
const SEND_STATS_CMD = createFIFOCommand(EVERDRIVE_CMD_SEND_STATS);
const SEND_V5_SLICE_CMD = createFIFOCommand(EVERDRIVE_CMD_SEND_V5_SLICE);
const SEND_V5_CMD = createFIFOCommand(EVERDRIVE_CMD_SEND_V5);
const MENU_TEST_CMD = createFIFOCommand(MENU_CMD_TEST);

export const PROTOCOL_SPECS = {
	v5_slice: {
		cmd: SEND_V5_SLICE_CMD,
		size: ED_V5_SLICE_FRAME_SIZE,
		header: ED_V5_SLICE_HEADER,
		tail: ED_V5_SLICE_TAIL,
		validate: isValidEDV5SlicePacket,
		readFrameCounter: readEDV5SliceFrameCounter,
	},
	v5: {
		cmd: SEND_V5_CMD,
		size: GAME_V5_FRAME_SIZE,
		tail: GAME_V5_FRAME_TAIL,
		readFrameCounter: readEDV5FrameCounter,
	},
	v1: {
		cmd: SEND_STATS_CMD,
		size: GAME_FRAME_SIZE,
		tail: GAME_FRAME_TAIL,
		readFrameCounter: readEDFrameCounter,
	},
};

function createTimeoutError(message = 'Serial read timeout') {
	const err = new Error(message);
	err.code = 'ETIMEDOUT';
	return err;
}

function sleep(ms) {
	return new Promise(resolve => setTimeout(resolve, ms));
}

function matchesTail(buf, offset, tail) {
	if (offset < 0 || offset + tail.length > buf.length) {
		return false;
	}
	for (let i = 0; i < tail.length; i++) {
		if (buf[offset + i] !== tail[i]) {
			return false;
		}
	}
	return true;
}

function findTail(buf, tail) {
	const limit = buf.length - tail.length;
	for (let i = 0; i <= limit; i++) {
		if (matchesTail(buf, i, tail)) {
			return i;
		}
	}
	return -1;
}

export async function getSerialPort(
	deviceId = 'everdrive',
	{
		allowPrompt = true,
		forcePrompt = false,
		serial = globalThis.navigator?.serial,
	} = {}
) {
	if (!serial) {
		throw new Error('Web Serial API is not available');
	}

	const profile =
		SERIAL_DEVICE_PROFILES[deviceId] ?? SERIAL_DEVICE_PROFILES.everdrive;

	if (!forcePrompt) {
		const ports = await serial.getPorts();

		if (ports.length) {
			const serialPort = ports.find(port => profile.matchPort(port.getInfo()));
			if (serialPort) return serialPort;
		}
	}

	if (!allowPrompt) {
		return null;
	}

	return serial.requestPort({
		filters: profile.filters ?? [profile.filter],
	});
}

export async function getEDSerialPort() {
	return getSerialPort('everdrive');
}

/**
 * Single-reader buffered byte stream wrapper for Web Serial.
 * Keeps a single background reader.read() loop so timeouts never leak or stack
 * concurrent reads, and supports delimiter-based resynchronization.
 */
export class SerialByteReader {
	#reader;
	#buf = new Uint8Array(0);
	#done = false;
	#closed = false;
	#error = null;
	#waiter = null;
	#pumpPromise;

	constructor(reader) {
		this.#reader = reader;
		this.#pumpPromise = this.#pump();
	}

	async #pump() {
		try {
			while (!this.#closed) {
				const { value, done } = await this.#reader.read();
				if (done) {
					this.#done = true;
					this.#notify();
					break;
				}
				if (value && value.byteLength > 0) {
					const combined = new Uint8Array(this.#buf.length + value.byteLength);
					combined.set(this.#buf);
					combined.set(value, this.#buf.length);
					this.#buf =
						combined.length > MAX_BUFFERED_BYTES
							? combined.slice(combined.length - MAX_BUFFERED_BYTES)
							: combined;
					this.#notify();
				}
			}
		} catch (err) {
			if (!this.#closed) {
				this.#error = err;
			}
			this.#done = true;
			this.#notify();
		}
	}

	#notify() {
		if (this.#waiter) {
			const resolve = this.#waiter;
			this.#waiter = null;
			resolve();
		}
	}

	async #waitForBytes(minLength, deadline) {
		while (this.#buf.length < minLength) {
			if (this.#error) {
				throw this.#error;
			}
			if (this.#closed) {
				throw new Error('Serial reader closed');
			}
			if (this.#done) {
				return;
			}

			const remaining = deadline - performance.now();
			if (remaining <= 0) {
				throw createTimeoutError();
			}

			let timerId;
			try {
				await new Promise((resolve, reject) => {
					this.#waiter = resolve;
					timerId = setTimeout(() => {
						if (this.#waiter === resolve) {
							this.#waiter = null;
						}
						reject(createTimeoutError());
					}, remaining);
				});
			} finally {
				clearTimeout(timerId);
				this.#waiter = null;
			}
		}
	}

	async drain(idleMs = DRAIN_IDLE_MS, maxMs = DRAIN_MAX_MS) {
		this.#buf = new Uint8Array(0);
		const maxDeadline = performance.now() + maxMs;

		while (performance.now() < maxDeadline) {
			if (this.#error) {
				throw this.#error;
			}
			if (this.#closed || this.#done) {
				break;
			}

			const stepDeadline = Math.min(maxDeadline, performance.now() + idleMs);
			try {
				await this.#waitForBytes(1, stepDeadline);
				// Discard stale bytes received during drain window and wait for silence
				this.#buf = new Uint8Array(0);
			} catch (err) {
				if (err.code === 'ETIMEDOUT') {
					break;
				}
				throw err;
			}
		}
	}

	async readBytes(count, timeoutMs = FRAME_TIMEOUT_MS) {
		if (count <= 0) {
			return new Uint8Array(0);
		}
		const deadline = performance.now() + timeoutMs;

		if (this.#buf.length < count) {
			await this.#waitForBytes(count, deadline);
			if (this.#buf.length < count) {
				throw new Error('Serial port closed while reading bytes');
			}
		}

		const chunk = this.#buf.slice(0, count);
		this.#buf = this.#buf.slice(count);
		return chunk;
	}

	async readPacket(expectedLength, tail, timeoutMs = FRAME_TIMEOUT_MS) {
		const deadline = performance.now() + timeoutMs;

		while (true) {
			if (this.#buf.length < expectedLength) {
				await this.#waitForBytes(expectedLength, deadline);
				if (this.#buf.length < expectedLength) {
					throw new Error('Serial port closed while reading packet');
				}
			}

			// In-sync fast path: prevents false splits if payload bytes happen to contain tail
			if (matchesTail(this.#buf, expectedLength - tail.length, tail)) {
				const packet = this.#buf.slice(0, expectedLength);
				this.#buf = this.#buf.slice(expectedLength);
				return packet;
			}

			// Desync recovery: scan for the next tail delimiter
			const idx = findTail(this.#buf, tail);
			if (idx !== -1) {
				const end = idx + tail.length;
				if (end >= expectedLength) {
					const packet = this.#buf.slice(end - expectedLength, end);
					this.#buf = this.#buf.slice(end);
					return packet;
				}
				// Discard truncated prefix before tail and continue looking
				this.#buf = this.#buf.slice(end);
				continue;
			}

			if (this.#done) {
				throw new Error('Serial port closed while reading packet');
			}

			const prevLen = this.#buf.length;
			await this.#waitForBytes(prevLen + 1, deadline);
			if (this.#buf.length <= prevLen && this.#done) {
				throw new Error('Serial port closed while reading packet');
			}
		}
	}

	async close() {
		if (this.#closed) return;
		this.#closed = true;
		this.#notify();
		try {
			await this.#reader.cancel();
		} catch {}
		try {
			this.#reader.releaseLock();
		} catch {}
		await this.#pumpPromise.catch(() => {});
	}
}

export default class EDClient extends EventTarget {
	#profile;
	#captureDetails = null;
	#previousFrameTime;
	#previousFrameCounter = null;
	#running = false;
	#customGetPort;
	#pendingPort = null;
	#verifyTimeoutMs;
	#verifyAttempts;
	#frameTimeoutMs;
	#infoTimeoutMs;
	#v5ProbeTimeoutMs;
	#configuredProtocol;
	#activeProtocol = 'v1';
	#needsProtocolProbe = false;
	#menuDetected = false;
	#drainIdleMs;
	#drainMaxMs;
	#retryDelayMs;
	#openRetryDelayMs;
	#serial;
	#loopPromise = null;
	#commandQueue = [];
	#lastSentAt = new Map();
	#lastCapabilitiesJson = null;

	constructor(frameRate, options = {}) {
		super();

		this.#profile =
			SERIAL_DEVICE_PROFILES[options.deviceId] ??
			SERIAL_DEVICE_PROFILES.everdrive;

		this.frameDuration = 1000 / frameRate;
		this.requestFrameFromEverDrive = this.requestFrameFromEverDrive.bind(this);

		this.#configuredProtocol = options.protocol ?? 'auto';
		this.#activeProtocol =
			this.#configuredProtocol in PROTOCOL_SPECS
				? this.#configuredProtocol
				: 'v1';

		this.#captureDetails = {
			device: this.#profile.device,
			mode: this.#profile.mode,
			frameRate: frameRate,
			frameMs: this.frameDuration,
			protocol: this.#activeProtocol,
		};

		this.#customGetPort = options.getPort ?? null;
		this.#verifyTimeoutMs =
			options.verifyTimeoutMs ?? this.#profile.verifyTimeoutMs;
		this.#verifyAttempts =
			options.verifyAttempts ?? this.#profile.verifyAttempts;
		this.#frameTimeoutMs = options.frameTimeoutMs ?? FRAME_TIMEOUT_MS;
		this.#infoTimeoutMs = options.infoTimeoutMs ?? INFO_TIMEOUT_MS;
		this.#v5ProbeTimeoutMs = options.v5ProbeTimeoutMs ?? V5_PROBE_TIMEOUT_MS;
		this.#drainIdleMs = options.drainIdleMs ?? DRAIN_IDLE_MS;
		this.#drainMaxMs = options.drainMaxMs ?? DRAIN_MAX_MS;
		this.#retryDelayMs = options.retryDelayMs ?? RETRY_DELAY_MS;
		this.#openRetryDelayMs = options.openRetryDelayMs ?? OPEN_RETRY_DELAY_MS;
		this.#serial =
			options.serial === undefined
				? globalThis.navigator?.serial
				: options.serial;

		if (options.autoStart ?? true) {
			this.init();
		}
		this.#lastCapabilitiesJson = JSON.stringify(this.getCapabilities());
	}

	get captureDetails() {
		return this.#captureDetails;
	}

	getCapabilities() {
		const isSlice = this.#activeProtocol === 'v5_slice';
		const supportsConsoleCommands = Boolean(
			this.#profile.supportsConsoleCommands
		);
		const connected = Boolean(this.everdrive);
		const commandReady =
			connected &&
			isSlice &&
			!this.#needsProtocolProbe &&
			!this.#menuDetected &&
			supportsConsoleCommands;

		return {
			capture_type: this.#profile.id,
			protocol: connected ? this.#activeProtocol : null,
			firmware_gen: this.#captureDetails?.firmwareGen ?? null,
			remote_calibration: false,
			can_set_seed: commandReady,
			can_set_player_tag: commandReady,
			can_send_input: commandReady,
		};
	}

	#emitCapabilitiesIfChanged() {
		const caps = this.getCapabilities();
		const json = JSON.stringify(caps);
		if (json === this.#lastCapabilitiesJson) return;
		this.#lastCapabilitiesJson = json;
		this.dispatchEvent(
			new CustomEvent('capabilities_changed', {
				detail: caps,
			})
		);
	}

	#rejectPendingCommands(err) {
		if (!this.#commandQueue.length) return;
		const pending = this.#commandQueue;
		this.#commandQueue = [];
		for (const entry of pending) {
			entry.reject(err);
		}
	}

	#enqueueCommand(type, payload) {
		return new Promise((resolve, reject) => {
			if (COALESCE_COMMAND_TYPES.has(type)) {
				const remaining = [];
				for (const existing of this.#commandQueue) {
					if (existing.type === type) {
						existing.resolve({ ok: true, coalesced: true });
					} else {
						remaining.push(existing);
					}
				}
				this.#commandQueue = remaining;
			}
			this.#commandQueue.push({ type, payload, resolve, reject });
		});
	}

	sendSeed(seedHex) {
		if (!this.getCapabilities().can_set_seed) {
			return Promise.reject(
				new Error('Seed command requires an active 2-way v5_slice connection')
			);
		}
		if (typeof seedHex !== 'string' || !/^[0-9a-fA-F]{6}$/.test(seedHex)) {
			return Promise.reject(
				new Error('Invalid seed hex: expected 6 hex characters')
			);
		}
		const payload = new Uint8Array([
			EVERDRIVE_CMD.SET_SEED,
			parseInt(seedHex.slice(0, 2), 16),
			parseInt(seedHex.slice(2, 4), 16),
			parseInt(seedHex.slice(4, 6), 16),
		]);
		return this.#enqueueCommand('seed', payload);
	}

	sendPlayerTag(tag) {
		if (!this.getCapabilities().can_set_player_tag) {
			return Promise.reject(
				new Error(
					'Player tag command requires an active 2-way v5_slice connection'
				)
			);
		}
		const tileByte = charToNesTile(tag);
		const payload = new Uint8Array([EVERDRIVE_CMD.SET_PLAYER_TAG, tileByte]);
		return this.#enqueueCommand('tag', payload);
	}

	sendInput(buttonMask) {
		if (!this.getCapabilities().can_send_input) {
			return Promise.reject(
				new Error(
					'Send input command requires an active 2-way v5_slice connection'
				)
			);
		}
		if (!Number.isInteger(buttonMask) || buttonMask < 0 || buttonMask > 255) {
			return Promise.reject(
				new Error('Invalid button mask: expected integer 0..255')
			);
		}
		const payload = new Uint8Array([
			EVERDRIVE_CMD.SEND_INPUT,
			buttonMask & 0xff,
		]);
		return this.#enqueueCommand('input', payload);
	}

	async #drainCommandQueue() {
		if (
			!this.everdrive ||
			!this.#running ||
			!this.#profile.supportsConsoleCommands ||
			this.#commandQueue.length === 0 ||
			this.#activeProtocol !== 'v5_slice' ||
			(this.#needsProtocolProbe && this.#configuredProtocol === 'auto')
		) {
			return;
		}

		const deferred = [];
		try {
			while (this.#commandQueue.length > 0) {
				if (
					!this.everdrive ||
					!this.#running ||
					this.#activeProtocol !== 'v5_slice'
				) {
					break;
				}
				const entry = this.#commandQueue.shift();
				const now = performance.now();
				const cooldown = COMMAND_COOLDOWNS_MS[entry.type] ?? 0;
				const lastSent = this.#lastSentAt.get(entry.type);
				if (lastSent !== undefined && now - lastSent < cooldown) {
					deferred.push(entry);
					continue;
				}
				try {
					await this.everdrive.writer.write(createFIFOCommand(entry.payload));
					this.#lastSentAt.set(entry.type, performance.now());
					entry.resolve({ ok: true });
				} catch (err) {
					entry.reject(err);
					throw err;
				}
			}
		} finally {
			if (deferred.length > 0) {
				if (
					!this.everdrive ||
					!this.#running ||
					this.#activeProtocol !== 'v5_slice'
				) {
					const err = new Error(
						!this.everdrive || !this.#running
							? 'Disconnected'
							: 'Console commands require v5_slice protocol'
					);
					for (const entry of deferred) {
						entry.reject(err);
					}
				} else {
					for (let i = deferred.length - 1; i >= 0; i--) {
						const entry = deferred[i];
						if (
							COALESCE_COMMAND_TYPES.has(entry.type) &&
							this.#commandQueue.some(q => q.type === entry.type)
						) {
							entry.resolve({ ok: true, coalesced: true });
						} else {
							this.#commandQueue.unshift(entry);
						}
					}
				}
			}
		}
	}

	async init() {
		try {
			await this.start();
		} catch (err) {
			console.error('EDClient error:', err);
		}
	}

	async start() {
		if (this.#running) return;
		this.#running = true;
		this.#loopPromise = this.#runLoop();
		await this.#loopPromise;
	}

	async #runLoop() {
		try {
			while (this.#running) {
				if (!this.everdrive) {
					this.everdrive = await this.getEverDrive();
					if (!this.everdrive || !this.#running) {
						this.#running = false;
						break;
					}
					this.startTime = performance.now();
					this.#emitCapabilitiesIfChanged();
				}

				try {
					await this.#drainCommandQueue();
					await this.requestFrameFromEverDrive();
				} catch (err) {
					if (!this.#running) break;

					console.error(`Error reading from everdrive: ${err.message || err}`);
					this.#previousFrameCounter = null;

					if (err.code === 'ETIMEDOUT' && this.everdrive) {
						this.dispatchEvent(new CustomEvent('reset'));
						if (this.#configuredProtocol === 'auto') {
							this.#needsProtocolProbe = true;
							this.#emitCapabilitiesIfChanged();
						}
						await this.everdrive.byteReader
							.drain(this.#drainIdleMs, this.#drainMaxMs)
							.catch(() => {});
					} else {
						await this.#cleanupConnection();
					}

					if (this.#running && this.#retryDelayMs > 0) {
						await sleep(this.#retryDelayMs);
					}
				}
			}
		} finally {
			await this.#cleanupConnection();
		}
	}

	async stop() {
		this.#running = false;
		this.#rejectPendingCommands(new Error('Disconnected'));
		await this.#cleanupConnection();
		if (this.#loopPromise) {
			await this.#loopPromise.catch(() => {});
			this.#loopPromise = null;
		}
	}

	async requestPortAndStart() {
		try {
			const port = await getSerialPort(this.#profile.id, {
				allowPrompt: true,
				forcePrompt: true,
				serial: this.#serial,
			});
			if (!port) return false;
			if (this.#running) {
				await this.stop();
			}
			this.#pendingPort = port;
			this.init();
			return true;
		} catch (err) {
			console.error(`Failed to acquire serial port: ${err.message || err}`);
			return false;
		}
	}

	async #cleanupConnection() {
		const conn = this.everdrive;
		if (!conn) return;
		this.everdrive = null;
		this.#menuDetected = false;
		this.#needsProtocolProbe = false;
		this.#activeProtocol =
			this.#configuredProtocol in PROTOCOL_SPECS
				? this.#configuredProtocol
				: 'v1';
		this.#lastSentAt.clear();
		this.#rejectPendingCommands(new Error('Disconnected'));
		this.#emitCapabilitiesIfChanged();

		if (this.#serial && conn.disconnectHandler) {
			this.#serial.removeEventListener('disconnect', conn.disconnectHandler);
		}
		await conn.byteReader.close();
		try {
			await conn.writer.close();
		} catch {}
		try {
			conn.writer.releaseLock();
		} catch {}
		try {
			await conn.port.close();
		} catch {}
		this.dispatchEvent(new CustomEvent('reset'));
	}

	async #acquirePort() {
		if (this.#pendingPort) {
			const port = this.#pendingPort;
			this.#pendingPort = null;
			return port;
		}

		if (this.#customGetPort) {
			return await this.#customGetPort();
		}

		const hasUserActivation = globalThis.navigator?.userActivation?.isActive;
		if (hasUserActivation === false) {
			const port = await getSerialPort(this.#profile.id, {
				allowPrompt: false,
				serial: this.#serial,
			});
			if (!port) {
				this.dispatchEvent(
					new CustomEvent('port_needed', {
						detail: { profile: this.#profile },
					})
				);
				return null;
			}
			return port;
		}

		return await getSerialPort(this.#profile.id, {
			allowPrompt: true,
			serial: this.#serial,
		});
	}

	async #openPort(port) {
		const maxAttempts = this.#profile.openRetries;
		for (let attempt = 1; attempt <= maxAttempts; attempt++) {
			try {
				await port.open({
					baudRate: this.#profile.baudRate,
					bufferSize: this.#profile.bufferSize,
				});
				return true;
			} catch (err) {
				if (err.name === 'InvalidStateError') {
					console.warn(err);
					return true;
				}
				if (attempt < maxAttempts) {
					console.warn(
						`Failed to open ${this.#profile.device} port (attempt ${attempt}/${maxAttempts}): ${err.message}`
					);
					if (this.#openRetryDelayMs > 0) {
						await sleep(this.#openRetryDelayMs);
					}
					continue;
				}
				console.error(
					`Failed to open ${this.#profile.device} serial port: ${err.message}`
				);
				return false;
			}
		}
		return false;
	}

	async probeGymP2Info(byteReader, writer) {
		try {
			await writer.write(GYMP2_INFO_CMD);
			const header = await byteReader.readBytes(6, this.#infoTimeoutMs);
			// Response tag is "GP2I" followed by uint16 little-endian payload length
			if (
				header[0] !== 0x47 ||
				header[1] !== 0x50 ||
				header[2] !== 0x32 ||
				header[3] !== 0x49
			) {
				await byteReader
					.drain(this.#drainIdleMs, this.#drainMaxMs)
					.catch(() => {});
				return null;
			}
			const len = header[4] | (header[5] << 8);
			if (len <= 0 || len > 256) {
				await byteReader
					.drain(this.#drainIdleMs, this.#drainMaxMs)
					.catch(() => {});
				return null;
			}
			const payload = await byteReader.readBytes(len, this.#infoTimeoutMs);
			return new TextDecoder().decode(payload).trim() || null;
		} catch {
			await byteReader
				.drain(this.#drainIdleMs, this.#drainMaxMs)
				.catch(() => {});
			return null;
		}
	}

	#setActiveProtocol(protocolName) {
		const changed = this.#activeProtocol !== protocolName;
		this.#activeProtocol = protocolName;
		this.#captureDetails = {
			...this.#captureDetails,
			protocol: this.#activeProtocol,
		};
		if (changed) {
			if (protocolName !== 'v5_slice') {
				this.#rejectPendingCommands(
					new Error('Console commands require v5_slice protocol')
				);
			}
			this.dispatchEvent(
				new CustomEvent('reset', {
					detail: { protocol: protocolName },
				})
			);
		}
		if (this.everdrive) {
			this.#emitCapabilitiesIfChanged();
		}
	}

	async probeEverDriveMenu(byteReader, writer) {
		await writer.write(MENU_TEST_CMD);
		try {
			const resp = await byteReader.readBytes(1, this.#v5ProbeTimeoutMs);
			if (resp[0] === MENU_TEST_ACK) {
				return true;
			}
			await byteReader
				.drain(this.#drainIdleMs, this.#drainMaxMs)
				.catch(() => {});
			return false;
		} catch (err) {
			if (err?.code === 'ETIMEDOUT') {
				await byteReader
					.drain(this.#drainIdleMs, this.#drainMaxMs)
					.catch(() => {});
				return false;
			}
			throw err;
		}
	}

	async #negotiateProtocol(byteReader, writer) {
		const probeOrder = this.#profile.probeOrder || ['v5_slice', 'v1'];
		for (const protocolName of probeOrder) {
			const frame = await this.probeV5Protocol(
				byteReader,
				writer,
				protocolName
			);
			if (frame) {
				this.#needsProtocolProbe = false;
				this.#menuDetected = false;
				this.#setActiveProtocol(protocolName);
				return frame;
			}
		}

		if (this.#profile.id === 'everdrive') {
			const inMenu = await this.probeEverDriveMenu(byteReader, writer);
			if (inMenu) {
				if (!this.#menuDetected) {
					this.#menuDetected = true;
					if (this.everdrive) this.#emitCapabilitiesIfChanged();
					this.dispatchEvent(
						new CustomEvent('menu_detected', {
							detail: { captureDetails: this.#captureDetails },
						})
					);
				}
			} else if (this.#menuDetected) {
				this.#menuDetected = false;
				if (this.everdrive) this.#emitCapabilitiesIfChanged();
				this.dispatchEvent(
					new CustomEvent('menu_left', {
						detail: { captureDetails: this.#captureDetails },
					})
				);
			}
		}

		this.#needsProtocolProbe = true;
		if (this.everdrive) this.#emitCapabilitiesIfChanged();
		return null;
	}

	async probeV5Protocol(byteReader, writer, protocolName = 'v5_slice') {
		const spec = PROTOCOL_SPECS[protocolName];
		await writer.write(spec.cmd);
		try {
			const packet = await byteReader.readPacket(
				spec.size,
				spec.tail,
				this.#v5ProbeTimeoutMs
			);
			const isValid = spec.validate
				? spec.validate(packet)
				: !spec.header || matchesTail(packet, 0, spec.header);
			if (!isValid) {
				await byteReader
					.drain(this.#drainIdleMs, this.#drainMaxMs)
					.catch(() => {});
				return null;
			}
			return packet;
		} catch (err) {
			if (err.code === 'ETIMEDOUT') {
				await byteReader
					.drain(this.#drainIdleMs, this.#drainMaxMs)
					.catch(() => {});
				return null;
			}
			throw err;
		}
	}

	async getEverDrive() {
		let port;
		try {
			port = await this.#acquirePort();
		} catch (err) {
			if (err.name === 'SecurityError') {
				this.dispatchEvent(
					new CustomEvent('port_needed', {
						detail: { profile: this.#profile },
					})
				);
			}
			console.error(
				`Failed to acquire ${this.#profile.device} serial port: ${err.message}`
			);
			return null;
		}

		if (!port) {
			console.error(`No ${this.#profile.device} found`);
			return null;
		}

		if (!(await this.#openPort(port))) {
			return null;
		}

		if (
			this.#profile.releaseControlSignals &&
			typeof port.setSignals === 'function'
		) {
			await port
				.setSignals({ dataTerminalReady: false, requestToSend: false })
				.catch(() => {});
		}

		if (!port.readable || !port.writable) {
			console.error(`${this.#profile.device} serial port streams unavailable`);
			try {
				await port.close();
			} catch {}
			return null;
		}

		const byteReader = new SerialByteReader(port.readable.getReader());
		const writer = port.writable.getWriter();

		try {
			if (this.#profile.sendSyncFlush) {
				await writer.write(SYNC_FLUSH_BYTES);
			}
			await byteReader.drain(this.#drainIdleMs, this.#drainMaxMs);
			if (await this.verifyEDPort(byteReader, writer)) {
				// Flush any extra status reply that arrived after boot/retry
				await byteReader
					.drain(this.#drainIdleMs, this.#drainMaxMs)
					.catch(() => {});

				if (this.#profile.probeEverDriveGen2) {
					const fwGen = await this.probeEverDriveGen2(byteReader, writer);
					this.#captureDetails = {
						...this.#captureDetails,
						firmwareGen: fwGen,
					};
				}

				if (this.#profile.probeGymP2Info) {
					const fwInfo = await this.probeGymP2Info(byteReader, writer);
					if (fwInfo) {
						this.#captureDetails = {
							...this.#captureDetails,
							firmware: fwInfo,
						};
						console.log(`GymP2 firmware: ${fwInfo}`);
					}
				}

				let initialFrame = null;
				if (this.#configuredProtocol === 'auto') {
					initialFrame = await this.#negotiateProtocol(byteReader, writer);
				} else {
					this.#setActiveProtocol(
						this.#configuredProtocol in PROTOCOL_SPECS
							? this.#configuredProtocol
							: 'v1'
					);
					this.#needsProtocolProbe = false;
				}

				let disconnectHandler = null;
				if (this.#serial) {
					disconnectHandler = event => {
						if (event.target === port) {
							console.warn(`${this.#profile.device} disconnected`);
							this.#previousFrameCounter = null;
							this.#cleanupConnection();
						}
					};
					this.#serial.addEventListener('disconnect', disconnectHandler);
				}

				return {
					port,
					byteReader,
					writer,
					disconnectHandler,
					initialFrame,
				};
			}
		} catch (err) {
			console.error(
				`Error verifying ${this.#profile.device} port: ${err.message}`
			);
		}

		await byteReader.close();
		try {
			writer.releaseLock();
		} catch {}
		try {
			await port.close();
		} catch {}
		return null;
	}

	async probeEverDriveGen2(byteReader, writer) {
		try {
			await writer.write(GET_STATUS2_CMD);
			const resp = await byteReader.readBytes(
				4,
				Math.min(this.#infoTimeoutMs, 100)
			);
			if (
				resp[0] === EVERDRIVE_STATUS2_KEY &&
				resp[1] === EVERDRIVE_PROTOCOL_ID_N8 &&
				resp[2] === EVERDRIVE_DEV_ID_N8_PRO
			) {
				return 'gen2';
			}
			await byteReader
				.drain(this.#drainIdleMs, this.#drainMaxMs)
				.catch(() => {});
		} catch {
			await byteReader
				.drain(this.#drainIdleMs, this.#drainMaxMs)
				.catch(() => {});
		}
		return 'gen1';
	}

	async verifyEDPort(byteReader, writer) {
		// Verify we have a real EverDrive / GymP2 dongle by sending GET_STATUS (0x10).
		// Response is [statusByte, 0xA5], where statusByte may be non-zero on EverDrive
		// (e.g. 0x05 FAT_NO_PATH after an SD card lookup).
		for (let attempt = this.#verifyAttempts; attempt--;) {
			if (!this.#running) return false;
			await writer.write(GET_STATUS_CMD);
			if (!this.#running) return false;
			try {
				const statusPacket = await byteReader.readPacket(
					2,
					EVERDRIVE_STATUS_KEY,
					this.#verifyTimeoutMs
				);
				console.log(
					`Everdrive verified! (status=0x${statusPacket[0].toString(16).padStart(2, '0')})`
				);
				return true;
			} catch (err) {
				console.error(`!Failed to read everdrive: ${err.message || err}`);
				if (!this.#running) return false;
				await byteReader
					.drain(this.#drainIdleMs, this.#drainMaxMs)
					.catch(() => {});
			}
		}

		console.error(`Max attempts ${this.#verifyAttempts} reached`);
		return false;
	}

	async requestFrameFromEverDrive() {
		performance.clearMarks();
		performance.clearMeasures();

		let frame = this.everdrive.initialFrame;
		let frameTime;

		if (frame) {
			this.everdrive.initialFrame = null;
			this.dataFrameBuffer = frame;
			frameTime = performance.now();
		} else if (
			this.#needsProtocolProbe &&
			this.#configuredProtocol === 'auto'
		) {
			frame = await this.#negotiateProtocol(
				this.everdrive.byteReader,
				this.everdrive.writer
			);
			if (!frame) {
				throw createTimeoutError();
			}
			this.dataFrameBuffer = frame;
			frameTime = performance.now();
		} else {
			const spec = PROTOCOL_SPECS[this.#activeProtocol] ?? PROTOCOL_SPECS.v1;
			performance.mark('edlink_comm_start');

			// 1. send request
			await this.everdrive.writer.write(spec.cmd);

			performance.mark('edlink_write_end');

			// 2. read response
			frame = await this.everdrive.byteReader.readPacket(
				spec.size,
				spec.tail,
				this.#frameTimeoutMs
			);
			const isValid = spec.validate
				? spec.validate(frame)
				: !spec.header || matchesTail(frame, 0, spec.header);
			if (!isValid) {
				await this.everdrive.byteReader
					.drain(this.#drainIdleMs, this.#drainMaxMs)
					.catch(() => {});
				throw createTimeoutError('Invalid packet');
			}
			this.dataFrameBuffer = frame;

			frameTime = performance.now();

			performance.mark('edlink_read_end');

			performance.measure(
				'edlink_write_cmd',
				'edlink_comm_start',
				'edlink_write_end'
			);
			performance.measure(
				'edlink_read_data',
				'edlink_write_end',
				'edlink_read_end'
			);
			performance.measure(
				'edlink_total',
				'edlink_comm_start',
				'edlink_read_end'
			);
		}

		const spec = PROTOCOL_SPECS[this.#activeProtocol] ?? PROTOCOL_SPECS.v1;
		const frameCounter = spec.readFrameCounter(frame);

		let skipped = 0;
		if (this.#previousFrameCounter !== null) {
			let diff = frameCounter - this.#previousFrameCounter;
			if (diff < 0) diff += 1 << 16;
			skipped = diff - 1;
		}

		this.#menuDetected = false;
		this.dispatchEvent(
			new CustomEvent('frame', {
				detail: {
					ts: frameTime,
					skipped,
					elapsed: frameTime - (this.#previousFrameTime || this.startTime || 0),
					captureDetails: this.#captureDetails,
					data: frame,
				},
			})
		);

		this.#previousFrameCounter = frameCounter;
		this.#previousFrameTime = frameTime;
	}
}
