import { describe, it, expect, jest } from '@jest/globals';
import EDClient, {
	EVERDRIVE_CMD,
	SerialByteReader,
	SERIAL_DEVICE_PROFILES,
	SPP_SERVICE_CLASS_ID,
	charToNesTile,
	createFIFOCommand,
	getSerialPort,
	isSerialDeviceId,
} from '../public/producer/EDClient.js';

const GAME_FRAME_SIZE = 237;
const GAME_V5_FRAME_SIZE = 75;
const GAME_V5_SLICE_FRAME_SIZE = 52;
const GAME_FRAME_TAIL = [0xaa, 0xaa];
const GAME_V5_FRAME_TAIL = [0x55, 0xaa];
const GAME_V5_SLICE_HEADER = [0xa5, 0x5a];
const GAME_V5_SLICE_TAIL = [0x5a, 0xa5];
const EVERDRIVE_TAIL = [0x00, 0xa5];

function makeFrame(frameCounter, fill = 0x11) {
	const buf = new Uint8Array(GAME_FRAME_SIZE).fill(fill);
	buf[18] = frameCounter & 0xff;
	buf[19] = (frameCounter >> 8) & 0xff;
	buf[GAME_FRAME_SIZE - 2] = GAME_FRAME_TAIL[0];
	buf[GAME_FRAME_SIZE - 1] = GAME_FRAME_TAIL[1];
	return buf;
}

function makeV5Packet(frameCounter, size, fill = 0x11) {
	const buf = new Uint8Array(size).fill(fill);
	buf[19] = frameCounter & 0xff;
	buf[20] = (frameCounter >> 8) & 0xff;
	buf[size - 2] = GAME_V5_FRAME_TAIL[0];
	buf[size - 1] = GAME_V5_FRAME_TAIL[1];
	return buf;
}

function makeV5Frame(frameCounter, fill = 0x11) {
	return makeV5Packet(frameCounter, GAME_V5_FRAME_SIZE, fill);
}

function makeV5SliceFrame(frameCounter, fill = 0x00) {
	const buf = new Uint8Array(GAME_V5_SLICE_FRAME_SIZE).fill(fill);
	buf[0] = GAME_V5_SLICE_HEADER[0];
	buf[1] = GAME_V5_SLICE_HEADER[1];
	buf[2] = frameCounter & 0xff;
	buf[3] = (frameCounter >> 8) & 0xff;
	buf[8] = 0; // STATE
	buf[GAME_V5_SLICE_FRAME_SIZE - 2] = GAME_V5_SLICE_TAIL[0];
	buf[GAME_V5_SLICE_FRAME_SIZE - 1] = GAME_V5_SLICE_TAIL[1];
	return buf;
}

function concatBytes(...arrays) {
	const total = arrays.reduce((sum, a) => sum + a.length, 0);
	const out = new Uint8Array(total);
	let offset = 0;
	for (const arr of arrays) {
		out.set(arr, offset);
		offset += arr.length;
	}
	return out;
}

function createPushStream() {
	let controller;
	const stream = new ReadableStream({
		start(c) {
			controller = c;
		},
	});
	return {
		stream,
		push: chunk => controller.enqueue(new Uint8Array(chunk)),
		close: () => controller.close(),
	};
}

function createMockPort({
	onWrite,
	info = {},
	openImpl,
	alreadyOpen = false,
} = {}) {
	let isOpen = false;
	let openCount = 0;
	let currentRx = null;
	const writes = [];

	function attachStreams() {
		openCount += 1;
		const rx = createPushStream();
		currentRx = rx;
		port.readable = rx.stream;
		port.writable = new WritableStream({
			write(chunk) {
				const copy = new Uint8Array(chunk);
				writes.push(copy);
				if (onWrite) {
					return onWrite(copy, rx, writes.length, openCount);
				}
			},
		});
	}

	const openMock = jest.fn(async options => {
		if (openImpl) {
			await openImpl(options);
			if (!isOpen) {
				isOpen = true;
				attachStreams();
			}
			return;
		}
		if (isOpen) {
			const err = new Error('The port is already open.');
			err.name = 'InvalidStateError';
			throw err;
		}
		isOpen = true;
		attachStreams();
	});

	const setSignalsMock = jest.fn(async () => {});

	const closeMock = jest.fn(async () => {
		if (currentRx) {
			try {
				currentRx.close();
			} catch {}
			currentRx = null;
		}
		isOpen = false;
		port.readable = null;
		port.writable = null;
	});

	const port = {
		getInfo: () => info,
		open: openMock,
		setSignals: setSignalsMock,
		close: closeMock,
		readable: null,
		writable: null,
	};

	if (alreadyOpen) {
		isOpen = true;
		attachStreams();
	}

	return { port, writes, openMock, setSignalsMock, closeMock };
}

describe('SerialByteReader', () => {
	it('reassembles a 237-byte frame split across arbitrary chunk sizes', async () => {
		const { stream, push, close } = createPushStream();
		const reader = new SerialByteReader(stream.getReader());
		const expected = makeFrame(42, 0x22);

		const readPromise = reader.readPacket(
			GAME_FRAME_SIZE,
			GAME_FRAME_TAIL,
			500
		);

		push(expected.slice(0, 1));
		push(expected.slice(1, 65));
		push(expected.slice(65));

		const actual = await readPromise;
		expect(actual).toEqual(expected);

		close();
		await reader.close();
	});

	it('handles coalesced frames in a single chunk without dropping the second frame', async () => {
		const { stream, push, close } = createPushStream();
		const reader = new SerialByteReader(stream.getReader());
		const frame1 = makeFrame(1, 0x10);
		const frame2 = makeFrame(2, 0x20);

		push(concatBytes(frame1, frame2));

		const actual1 = await reader.readPacket(
			GAME_FRAME_SIZE,
			GAME_FRAME_TAIL,
			500
		);
		const actual2 = await reader.readPacket(
			GAME_FRAME_SIZE,
			GAME_FRAME_TAIL,
			500
		);

		expect(actual1).toEqual(frame1);
		expect(actual2).toEqual(frame2);

		close();
		await reader.close();
	});

	it('does not falsely split when 0xaaaa appears in payload bytes while in sync', async () => {
		const { stream, push, close } = createPushStream();
		const reader = new SerialByteReader(stream.getReader());
		const frame = makeFrame(0xaaaa, 0x33);

		push(frame);

		const actual = await reader.readPacket(
			GAME_FRAME_SIZE,
			GAME_FRAME_TAIL,
			500
		);
		expect(actual).toEqual(frame);

		close();
		await reader.close();
	});

	it('self-heals from truncated garbage ending in tail and leading non-tail garbage', async () => {
		const { stream, push, close } = createPushStream();
		const reader = new SerialByteReader(stream.getReader());
		const valid1 = makeFrame(10, 0x44);
		const valid2 = makeFrame(11, 0x55);

		// Case 1: truncated garbage ending in [0xaa, 0xaa] before a valid frame
		const truncatedWithTail = new Uint8Array([1, 2, 3, 0xaa, 0xaa]);
		push(concatBytes(truncatedWithTail, valid1));

		const actual1 = await reader.readPacket(
			GAME_FRAME_SIZE,
			GAME_FRAME_TAIL,
			500
		);
		expect(actual1).toEqual(valid1);

		// Case 2: leading garbage without a tail followed by a valid frame
		const leadingGarbage = new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05]);
		push(concatBytes(leadingGarbage, valid2));

		const actual2 = await reader.readPacket(
			GAME_FRAME_SIZE,
			GAME_FRAME_TAIL,
			500
		);
		expect(actual2).toEqual(valid2);

		close();
		await reader.close();
	});

	it('times out cleanly on a stalled stream without stacking reads and resumes when data arrives', async () => {
		const readCalls = [];
		let pendingResolve = null;
		const mockRawReader = {
			read: jest.fn(
				() =>
					new Promise(resolve => {
						readCalls.push(readCalls.length + 1);
						pendingResolve = resolve;
					})
			),
			cancel: jest.fn(async () => {
				if (pendingResolve) {
					const r = pendingResolve;
					pendingResolve = null;
					r({ value: undefined, done: true });
				}
			}),
			releaseLock: jest.fn(),
		};

		const reader = new SerialByteReader(mockRawReader);

		// First read stalls and times out cleanly
		await expect(
			reader.readPacket(GAME_FRAME_SIZE, GAME_FRAME_TAIL, 30)
		).rejects.toMatchObject({ code: 'ETIMEDOUT' });

		// Second read also times out without calling mockRawReader.read() a second time
		await expect(
			reader.readPacket(GAME_FRAME_SIZE, GAME_FRAME_TAIL, 30)
		).rejects.toMatchObject({ code: 'ETIMEDOUT' });
		expect(mockRawReader.read).toHaveBeenCalledTimes(1);

		// Once the single background read delivers a frame, the next readPacket succeeds
		const expected = makeFrame(77, 0x66);
		const nextRead = reader.readPacket(GAME_FRAME_SIZE, GAME_FRAME_TAIL, 200);
		pendingResolve({ value: expected, done: false });

		const actual = await nextRead;
		expect(actual).toEqual(expected);

		await reader.close();
	});

	it('throws EOF immediately when the stream closes mid-packet', async () => {
		const { stream, push, close } = createPushStream();
		const reader = new SerialByteReader(stream.getReader());

		push(new Uint8Array(50).fill(0x77));
		close();

		await expect(
			reader.readPacket(GAME_FRAME_SIZE, GAME_FRAME_TAIL, 500)
		).rejects.toThrow(/closed/i);

		await reader.close();
	});

	it('drains stale buffered bytes cleanly', async () => {
		const { stream, push, close } = createPushStream();
		const reader = new SerialByteReader(stream.getReader());

		push(new Uint8Array([9, 8, 7, 6, 5]));
		await reader.drain(15, 40);

		const expected = makeFrame(99, 0x88);
		push(expected);

		const actual = await reader.readPacket(
			GAME_FRAME_SIZE,
			GAME_FRAME_TAIL,
			500
		);
		expect(actual).toEqual(expected);

		close();
		await reader.close();
	});
});

describe('EDClient', () => {
	it('retries verification after garbage/timeout, emits frames with 16-bit rollover skipped counts, and recovers from a timeout', async () => {
		let verifyAttempts = 0;
		let frameReqIndex = 0;
		const frameScript = [
			{ type: 'frame', counter: 0xffff },
			{ type: 'frame', counter: 0x0000 }, // rollover: skipped = 0
			{ type: 'timeout' }, // stalls once -> triggers timeout recovery
			{ type: 'frame', counter: 0x0003 }, // after timeout -> skipped = 0 (counter reset)
			{ type: 'frame', counter: 0x0006 }, // skipped = 2
		];

		let client;
		const emittedFrames = [];

		const { port, openMock, closeMock } = createMockPort({
			onWrite: (cmd, rx) => {
				// GET_STATUS command byte at index 2 is 0x10
				if (cmd[2] === 0x10) {
					verifyAttempts++;
					if (verifyAttempts === 1) {
						// First verify attempt gets stale garbage -> times out
						rx.push([0xde, 0xad]);
					} else {
						rx.push(EVERDRIVE_TAIL);
					}
					return;
				}

				// MEM_WR / SEND_STATS command (ignore 0x44 V5 probe so client falls back to v1)
				if (cmd[2] === 0x1a && cmd[13] === 0x42) {
					const step = frameScript[frameReqIndex++];
					if (!step) return;
					if (step.type === 'frame') {
						rx.push(makeFrame(step.counter));
					}
				}
			},
		});

		client = new EDClient(60, {
			autoStart: false,
			getPort: async () => port,
			serial: null,
			verifyTimeoutMs: 40,
			v5ProbeTimeoutMs: 20,
			frameTimeoutMs: 50,
			drainIdleMs: 10,
			drainMaxMs: 25,
			retryDelayMs: 10,
		});

		const donePromise = new Promise(resolve => {
			client.addEventListener('frame', event => {
				emittedFrames.push(event.detail);
				if (emittedFrames.length === 4) {
					resolve();
				}
			});
		});

		const startPromise = client.start();
		await donePromise;
		await client.stop();
		await startPromise;

		expect(openMock).toHaveBeenCalledWith({
			baudRate: 115200,
			bufferSize: 8192,
		});
		expect(closeMock).toHaveBeenCalled();
		expect(verifyAttempts).toBe(2);
		expect(frameReqIndex).toBeGreaterThanOrEqual(5);

		expect(emittedFrames).toHaveLength(4);
		expect(emittedFrames[0].skipped).toBe(0);
		expect(emittedFrames[1].skipped).toBe(0);
		expect(emittedFrames[2].skipped).toBe(0);
		expect(emittedFrames[3].skipped).toBe(2);
		expect(emittedFrames[0].captureDetails).toEqual({
			device: 'EverDrive N8 PRO',
			mode: 'everdrive',
			frameRate: 60,
			frameMs: 1000 / 60,
			protocol: 'v1',
			firmwareGen: 'gen1',
		});
		expect(emittedFrames[0].data).toHaveLength(GAME_FRAME_SIZE);
	});

	it('closes port on non-timeout stream error and reconnects cleanly with fresh streams', async () => {
		let frameReqIndex = 0;
		const emittedFrames = [];

		const { port, openMock, closeMock } = createMockPort({
			onWrite: (cmd, rx, _writeCount, openCount) => {
				if (cmd[2] === 0x10) {
					rx.push(EVERDRIVE_TAIL);
					return;
				}
				if (cmd[2] !== 0x1a || cmd[13] !== 0x42) return;

				frameReqIndex += 1;
				if (openCount === 1) {
					if (frameReqIndex === 1) {
						rx.push(makeFrame(10));
					} else {
						// Non-timeout EOF error forces #cleanupConnection() and reconnect
						rx.close();
					}
					return;
				}

				rx.push(makeFrame(10 + frameReqIndex));
			},
		});

		const client = new EDClient(60, {
			autoStart: false,
			getPort: async () => port,
			serial: null,
			verifyTimeoutMs: 40,
			v5ProbeTimeoutMs: 15,
			frameTimeoutMs: 50,
			drainIdleMs: 10,
			drainMaxMs: 25,
			retryDelayMs: 10,
		});

		const donePromise = new Promise(resolve => {
			client.addEventListener('frame', event => {
				emittedFrames.push(event.detail);
				if (emittedFrames.length === 2) {
					resolve();
				}
			});
		});

		const startPromise = client.start();
		await donePromise;
		await client.stop();
		await startPromise;

		expect(openMock).toHaveBeenCalledTimes(2);
		expect(closeMock).toHaveBeenCalledTimes(2);
		expect(emittedFrames).toHaveLength(2);
		expect(emittedFrames[0].skipped).toBe(0);
		expect(emittedFrames[1].skipped).toBe(0);
	});

	it('closes port cleanly when EverDrive verification fails after max attempts', async () => {
		const { port, writes, openMock, closeMock } = createMockPort({
			onWrite: () => {
				// Ignore GET_STATUS writes so every verification attempt times out
			},
		});

		const client = new EDClient(60, {
			autoStart: false,
			getPort: async () => port,
			serial: null,
			verifyTimeoutMs: 10,
			frameTimeoutMs: 20,
			drainIdleMs: 5,
			drainMaxMs: 10,
			retryDelayMs: 5,
		});

		await client.start();

		expect(openMock).toHaveBeenCalledTimes(1);
		expect(closeMock).toHaveBeenCalledTimes(1);
		// 1 initial 66-byte sync flush + 10 GET_STATUS verification attempts
		expect(writes).toHaveLength(11);
		expect(writes[0]).toHaveLength(66);
		expect(writes.slice(1).every(w => w[2] === 0x10)).toBe(true);
		expect(client.everdrive).toBeNull();
	});

	it('reads exact byte counts with SerialByteReader.readBytes', async () => {
		const { stream, push, close } = createPushStream();
		const reader = new SerialByteReader(stream.getReader());

		push([0x47, 0x50]);
		push([0x32, 0x49, 0x03, 0x00, 0x61, 0x62, 0x63]);

		const hdr = await reader.readBytes(6, 200);
		expect(hdr).toEqual(new Uint8Array([0x47, 0x50, 0x32, 0x49, 0x03, 0x00]));
		const body = await reader.readBytes(3, 200);
		expect(body).toEqual(new Uint8Array([0x61, 0x62, 0x63]));

		close();
		await reader.close();
	});

	it('exposes device profiles and matches USB and Bluetooth SPP ports', async () => {
		expect(isSerialDeviceId('everdrive')).toBe(true);
		expect(isSerialDeviceId('gymp2_usb')).toBe(true);
		expect(isSerialDeviceId('gymp2_bt')).toBe(true);
		expect(isSerialDeviceId('window')).toBe(false);
		expect(isSerialDeviceId('')).toBe(false);

		const btShortPort = createMockPort({
			info: { bluetoothServiceClassId: 0x1101 },
		}).port;
		const btUuidPort = createMockPort({
			info: { bluetoothServiceClassId: SPP_SERVICE_CLASS_ID.toUpperCase() },
		}).port;
		const usbPort = createMockPort({
			info: { usbVendorId: 0x1a86, usbProductId: 0x7523 },
		}).port;

		const serial = {
			getPorts: jest.fn(async () => [usbPort, btUuidPort]),
			requestPort: jest.fn(),
		};

		expect(await getSerialPort('gymp2_usb', { serial })).toBe(usbPort);
		expect(await getSerialPort('gymp2_bt', { serial })).toBe(btUuidPort);
		expect(
			SERIAL_DEVICE_PROFILES.gymp2_bt.matchPort(btShortPort.getInfo())
		).toBe(true);
	});

	it('configures gymp2_usb at 460800 baud, releases DTR/RTS, and probes GP2I firmware info', async () => {
		const fwBanner = 'GymP2 dongle fw 0.5.17';
		const fwBytes = new TextEncoder().encode(fwBanner);
		let frameNum = 10;

		const { port, openMock, setSignalsMock } = createMockPort({
			onWrite: (cmd, rx) => {
				if (cmd[2] === 0x10) {
					rx.push(EVERDRIVE_TAIL);
				} else if (cmd[2] === 0xf3) {
					const hdr = new Uint8Array([
						0x47,
						0x50,
						0x32,
						0x49,
						fwBytes.length & 0xff,
						(fwBytes.length >> 8) & 0xff,
					]);
					rx.push(concatBytes(hdr, fwBytes));
				} else if (cmd[2] === 0x1a && cmd[13] === 0x42) {
					rx.push(makeFrame(frameNum++));
				}
			},
		});

		const client = new EDClient(60, {
			deviceId: 'gymp2_usb',
			autoStart: false,
			getPort: async () => port,
			serial: null,
			verifyTimeoutMs: 50,
			v5ProbeTimeoutMs: 15,
			frameTimeoutMs: 50,
			infoTimeoutMs: 50,
			drainIdleMs: 5,
			drainMaxMs: 10,
			retryDelayMs: 10,
		});

		const firstFrame = await new Promise(resolve => {
			client.addEventListener('frame', e => resolve(e.detail), { once: true });
			client.start();
		});

		await client.stop();

		expect(openMock).toHaveBeenCalledWith({
			baudRate: 460800,
			bufferSize: 8192,
		});
		expect(setSignalsMock).toHaveBeenCalledWith({
			dataTerminalReady: false,
			requestToSend: false,
		});
		expect(firstFrame.captureDetails).toEqual({
			device: 'GymP2 (USB)',
			mode: 'gymp2_usb',
			frameRate: 60,
			frameMs: 1000 / 60,
			firmware: fwBanner,
			protocol: 'v1',
		});
	});

	it('handles GP2I info timeout gracefully without breaking gymp2_usb streaming', async () => {
		let frameNum = 1;
		const { port } = createMockPort({
			onWrite: (cmd, rx) => {
				if (cmd[2] === 0x10) {
					rx.push(EVERDRIVE_TAIL);
				} else if (cmd[2] === 0x1a && cmd[13] === 0x42) {
					rx.push(makeFrame(frameNum++));
				}
				// cmd 0xf3 intentionally unanswered to test timeout fallback
			},
		});

		const client = new EDClient(60, {
			deviceId: 'gymp2_usb',
			autoStart: false,
			getPort: async () => port,
			serial: null,
			verifyTimeoutMs: 50,
			v5ProbeTimeoutMs: 15,
			frameTimeoutMs: 50,
			infoTimeoutMs: 25,
			drainIdleMs: 5,
			drainMaxMs: 10,
			retryDelayMs: 10,
		});

		const firstFrame = await new Promise(resolve => {
			client.addEventListener('frame', e => resolve(e.detail), { once: true });
			client.start();
		});

		await client.stop();
		expect(firstFrame.captureDetails.firmware).toBeUndefined();
		expect(firstFrame.data).toHaveLength(GAME_FRAME_SIZE);
	});

	it('retries gymp2_bt port.open() up to 3 times on transient errors and does not retry InvalidStateError', async () => {
		let attempts = 0;
		const { port, openMock } = createMockPort({
			openImpl: async () => {
				attempts++;
				if (attempts < 3) {
					throw new Error('RFCOMM connect timeout');
				}
			},
			onWrite: (cmd, rx) => {
				if (cmd[2] === 0x10) {
					rx.push(EVERDRIVE_TAIL);
				} else if (cmd[2] === 0xf3) {
					rx.push([0x47, 0x50, 0x32, 0x49, 0x02, 0x00, 0x6f, 0x6b]);
				} else if (cmd[2] === 0x1a && cmd[13] === 0x42) {
					rx.push(makeFrame(1));
				}
			},
		});

		const client = new EDClient(60, {
			deviceId: 'gymp2_bt',
			autoStart: false,
			getPort: async () => port,
			serial: null,
			openRetryDelayMs: 5,
			verifyTimeoutMs: 50,
			v5ProbeTimeoutMs: 15,
			frameTimeoutMs: 50,
			infoTimeoutMs: 50,
			drainIdleMs: 5,
			drainMaxMs: 10,
		});

		const firstFrame = await new Promise(resolve => {
			client.addEventListener('frame', e => resolve(e.detail), { once: true });
			client.start();
		});

		await client.stop();
		expect(openMock).toHaveBeenCalledTimes(3);
		expect(firstFrame.captureDetails.mode).toBe('gymp2_bt');
		expect(firstFrame.captureDetails.firmware).toBe('ok');

		// InvalidStateError should not retry open()
		const invalidErr = new Error('Already open');
		invalidErr.name = 'InvalidStateError';
		const { port: alreadyOpenPort, openMock: invalidOpenMock } = createMockPort(
			{
				alreadyOpen: true,
				openImpl: async () => {
					throw invalidErr;
				},
				onWrite: (cmd, rx) => {
					if (cmd[2] === 0x10) rx.push(EVERDRIVE_TAIL);
					else if (cmd[2] === 0x1a && cmd[13] === 0x42) rx.push(makeFrame(2));
				},
			}
		);

		const client2 = new EDClient(60, {
			deviceId: 'gymp2_bt',
			autoStart: false,
			getPort: async () => alreadyOpenPort,
			serial: null,
			openRetryDelayMs: 5,
			verifyTimeoutMs: 50,
			v5ProbeTimeoutMs: 15,
			frameTimeoutMs: 50,
			infoTimeoutMs: 20,
			drainIdleMs: 5,
			drainMaxMs: 10,
		});

		await new Promise(resolve => {
			client2.addEventListener('frame', () => resolve(), { once: true });
			client2.start();
		});
		await client2.stop();
		expect(invalidOpenMock).toHaveBeenCalledTimes(1);
	});

	it('dispatches port_needed when port request lacks permission and recovers via requestPortAndStart()', async () => {
		const { port } = createMockPort({
			info: { bluetoothServiceClassId: SPP_SERVICE_CLASS_ID },
			onWrite: (cmd, rx) => {
				if (cmd[2] === 0x10) rx.push(EVERDRIVE_TAIL);
				else if (cmd[2] === 0x1a && cmd[13] === 0x42) rx.push(makeFrame(5));
			},
		});

		let allowRequest = false;
		const serial = {
			getPorts: jest.fn(async () => []),
			requestPort: jest.fn(async () => {
				if (!allowRequest) {
					const err = new Error('Must be handling a user gesture');
					err.name = 'SecurityError';
					throw err;
				}
				return port;
			}),
			addEventListener: jest.fn(),
			removeEventListener: jest.fn(),
		};

		const client = new EDClient(60, {
			deviceId: 'gymp2_bt',
			autoStart: false,
			serial,
			verifyTimeoutMs: 50,
			v5ProbeTimeoutMs: 15,
			frameTimeoutMs: 50,
			infoTimeoutMs: 20,
			drainIdleMs: 5,
			drainMaxMs: 10,
		});

		const portNeededEvents = [];
		client.addEventListener('port_needed', e =>
			portNeededEvents.push(e.detail)
		);

		await client.start();
		expect(portNeededEvents).toHaveLength(1);
		expect(portNeededEvents[0].profile.id).toBe('gymp2_bt');

		allowRequest = true;
		const framePromise = new Promise(resolve => {
			client.addEventListener('frame', e => resolve(e.detail), { once: true });
		});

		const started = await client.requestPortAndStart();
		expect(started).toBe(true);

		const frame = await framePromise;
		expect(frame.data).toHaveLength(GAME_FRAME_SIZE);
		await client.stop();
	});

	it('prompts for a new port when forcePrompt is true and in requestPortAndStart() even when stale ports are authorized', async () => {
		const stalePort = createMockPort({
			info: { usbVendorId: 0x1a86, usbProductId: 0x7523 },
		}).port;
		const freshPort = createMockPort({
			info: { usbVendorId: 0x1a86, usbProductId: 0x7523 },
			onWrite: (cmd, rx) => {
				if (cmd[2] === 0x10) rx.push(EVERDRIVE_TAIL);
				else if (cmd[2] === 0x1a && cmd[13] === 0x42) rx.push(makeFrame(42));
			},
		}).port;

		const serial = {
			getPorts: jest.fn(async () => [stalePort]),
			requestPort: jest.fn(async () => freshPort),
			addEventListener: jest.fn(),
			removeEventListener: jest.fn(),
		};

		const picked = await getSerialPort('gymp2_usb', {
			forcePrompt: true,
			serial,
		});
		expect(picked).toBe(freshPort);
		expect(serial.getPorts).not.toHaveBeenCalled();
		expect(serial.requestPort).toHaveBeenCalledWith({
			filters: [SERIAL_DEVICE_PROFILES.gymp2_usb.filter],
		});

		serial.requestPort.mockClear();

		const client = new EDClient(60, {
			deviceId: 'gymp2_usb',
			autoStart: false,
			serial,
			verifyTimeoutMs: 50,
			v5ProbeTimeoutMs: 15,
			frameTimeoutMs: 50,
			infoTimeoutMs: 20,
			drainIdleMs: 5,
			drainMaxMs: 10,
		});

		const framePromise = new Promise(resolve => {
			client.addEventListener('frame', e => resolve(e.detail), { once: true });
		});

		const started = await client.requestPortAndStart();
		expect(started).toBe(true);
		expect(serial.getPorts).not.toHaveBeenCalled();
		expect(serial.requestPort).toHaveBeenCalledWith({
			filters: [SERIAL_DEVICE_PROFILES.gymp2_usb.filter],
		});

		const frame = await framePromise;
		expect(frame.data).toHaveLength(GAME_FRAME_SIZE);
		await client.stop();
	});

	it('auto-negotiates 75-byte 0x44 V5 protocol fallback for GymP2 when 0x43 is unsupported, buffers initial probed frame, and tracks rollover', async () => {
		const counters = [0xffff, 0x0000, 0x0002];
		let v5Idx = 0;
		const seenFifoCommands = [];

		const { port } = createMockPort({
			onWrite: (cmd, rx) => {
				if (cmd[2] === 0x10) {
					rx.push(EVERDRIVE_TAIL);
				} else if (cmd[2] === 0x1a) {
					seenFifoCommands.push(cmd[13]);
					if (cmd[13] === 0x44) {
						const fc = counters[v5Idx++];
						if (fc !== undefined) {
							rx.push(makeV5Frame(fc, 0x33));
						}
					}
				}
			},
		});

		const client = new EDClient(60, {
			deviceId: 'gymp2_usb',
			autoStart: false,
			getPort: async () => port,
			serial: null,
			verifyTimeoutMs: 40,
			infoTimeoutMs: 15,
			v5ProbeTimeoutMs: 25,
			frameTimeoutMs: 50,
			drainIdleMs: 5,
			drainMaxMs: 10,
		});

		const frames = [];
		const done = new Promise(resolve => {
			client.addEventListener('frame', e => {
				frames.push(e.detail);
				if (frames.length === 3) resolve();
			});
		});

		const startPromise = client.start();
		await done;
		await client.stop();
		await startPromise;

		expect(seenFifoCommands).toEqual([0x43, 0x44, 0x44, 0x44]);
		expect(frames[0].data).toHaveLength(GAME_V5_FRAME_SIZE);
		expect(frames[0].captureDetails.protocol).toBe('v5');
		expect(frames[0].skipped).toBe(0);
		expect(frames[1].skipped).toBe(0);
		expect(frames[2].skipped).toBe(1);
	});

	it('auto-negotiates 52-byte 0x43 V5_SLICE protocol for EverDrive and GymP2, buffers initial probed frame, and tracks rollover', async () => {
		for (const deviceId of ['everdrive', 'gymp2_usb']) {
			const counters = [0xffff, 0x0000, 0x0005];
			let v5Idx = 0;
			const seenFifoCommands = [];

			const { port } = createMockPort({
				onWrite: (cmd, rx) => {
					if (cmd[2] === 0x10) {
						rx.push(EVERDRIVE_TAIL);
					} else if (cmd[2] === 0x1a) {
						seenFifoCommands.push(cmd[13]);
						if (cmd[13] === 0x43) {
							const fc = counters[v5Idx++];
							if (fc !== undefined) {
								rx.push(makeV5SliceFrame(fc));
							}
						}
					}
				},
			});

			const client = new EDClient(60, {
				deviceId,
				autoStart: false,
				getPort: async () => port,
				serial: null,
				verifyTimeoutMs: 40,
				infoTimeoutMs: 15,
				v5ProbeTimeoutMs: 40,
				frameTimeoutMs: 50,
				drainIdleMs: 5,
				drainMaxMs: 10,
			});

			const resetEvents = [];
			client.addEventListener('reset', e => resetEvents.push(e.detail));

			const frames = [];
			const done = new Promise(resolve => {
				client.addEventListener('frame', e => {
					frames.push(e.detail);
					if (frames.length === 3) resolve();
				});
			});

			const startPromise = client.start();
			await done;
			await client.stop();
			await startPromise;

			expect(seenFifoCommands).toEqual([0x43, 0x43, 0x43]);
			expect(frames[0].data).toHaveLength(GAME_V5_SLICE_FRAME_SIZE);
			expect(frames[0].captureDetails.protocol).toBe('v5_slice');
			expect(frames[0].skipped).toBe(0);
			expect(frames[1].skipped).toBe(0);
			expect(frames[2].skipped).toBe(4);
			// Reset emitted on protocol switch to v5_slice and on stop() cleanup
			expect(resetEvents.length).toBeGreaterThanOrEqual(2);
			expect(resetEvents[0]).toEqual({ protocol: 'v5_slice' });
		}
	});

	it('auto-negotiates 0x43 -> 0x44 -> 0x42 fallback order for GymP2 and 0x43 -> 0x42 for EverDrive', async () => {
		const seenGymP2 = [];
		const { port: gymp2Port } = createMockPort({
			onWrite: (cmd, rx) => {
				if (cmd[2] === 0x10) {
					rx.push(EVERDRIVE_TAIL);
				} else if (cmd[2] === 0x1a) {
					seenGymP2.push(cmd[13]);
					if (cmd[13] === 0x42) {
						rx.push(makeFrame(1));
					}
				}
			},
		});

		const gymp2Client = new EDClient(60, {
			deviceId: 'gymp2_bt',
			autoStart: false,
			getPort: async () => gymp2Port,
			serial: null,
			verifyTimeoutMs: 30,
			infoTimeoutMs: 10,
			v5ProbeTimeoutMs: 15,
			frameTimeoutMs: 40,
			drainIdleMs: 5,
			drainMaxMs: 10,
		});

		const gymp2Frame = await new Promise(resolve => {
			gymp2Client.addEventListener('frame', e => resolve(e.detail), {
				once: true,
			});
			gymp2Client.start();
		});
		await gymp2Client.stop();

		expect(seenGymP2.slice(0, 3)).toEqual([0x43, 0x44, 0x42]);
		expect(gymp2Frame.captureDetails.protocol).toBe('v1');

		const seenEd = [];
		const { port: edPort } = createMockPort({
			onWrite: (cmd, rx) => {
				if (cmd[2] === 0x10) {
					rx.push(EVERDRIVE_TAIL);
				} else if (cmd[2] === 0x1a) {
					seenEd.push(cmd[13]);
					if (cmd[13] === 0x42) {
						rx.push(makeFrame(2));
					}
				}
			},
		});

		const edClient = new EDClient(60, {
			deviceId: 'everdrive',
			autoStart: false,
			getPort: async () => edPort,
			serial: null,
			verifyTimeoutMs: 30,
			v5ProbeTimeoutMs: 15,
			frameTimeoutMs: 40,
			drainIdleMs: 5,
			drainMaxMs: 10,
		});

		const edFrame = await new Promise(resolve => {
			edClient.addEventListener('frame', e => resolve(e.detail), {
				once: true,
			});
			edClient.start();
		});
		await edClient.stop();

		expect(seenEd.slice(0, 2)).toEqual([0x43, 0x42]);
		expect(edFrame.captureDetails.protocol).toBe('v1');
	});

	it('rejects 0x43 packets with invalid header during probe and active streaming', async () => {
		let reqIndex = 0;
		const seenFifoCommands = [];

		const { port } = createMockPort({
			onWrite: (cmd, rx) => {
				if (cmd[2] === 0x10) {
					rx.push(EVERDRIVE_TAIL);
				} else if (cmd[2] === 0x1a) {
					seenFifoCommands.push(cmd[13]);
					if (cmd[13] === 0x43) {
						reqIndex += 1;
						if (reqIndex === 1) {
							// Probe receives bad header -> must reject & fall back / retry
							const bad = makeV5SliceFrame(1);
							bad[0] = 0x00;
							rx.push(bad);
						} else if (reqIndex === 2) {
							// Second probe succeeds with valid header
							rx.push(makeV5SliceFrame(10));
						} else if (reqIndex === 3) {
							// Active stream receives corrupt header -> must NOT emit frame
							const bad = makeV5SliceFrame(11);
							bad[1] = 0xff;
							rx.push(bad);
						} else {
							rx.push(makeV5SliceFrame(12));
						}
					}
				}
			},
		});

		const client = new EDClient(60, {
			deviceId: 'everdrive',
			autoStart: false,
			getPort: async () => port,
			serial: null,
			verifyTimeoutMs: 30,
			v5ProbeTimeoutMs: 15,
			frameTimeoutMs: 30,
			drainIdleMs: 5,
			drainMaxMs: 10,
			retryDelayMs: 5,
		});

		const frames = [];
		const done = new Promise(resolve => {
			client.addEventListener('frame', e => {
				frames.push(e.detail);
				if (frames.length === 2) resolve();
			});
		});

		const startPromise = client.start();
		await done;
		await client.stop();
		await startPromise;

		// Only the valid frames (fc=10 and fc=12) were emitted; corrupt packets rejected
		expect(frames).toHaveLength(2);
		expect(frames[0].data[2]).toBe(10);
		expect(frames[1].data[2]).toBe(12);
		// Verify probe 1 rejected bad header and fell through to 0x42 check before retrying
		expect(seenFifoCommands).toContain(0x42);
	});

	it('keeps re-probing on EverDrive when connected on SD menu and locks onto 0x43 once ROM boots', async () => {
		let romBooted = false;
		const seenFifoCommands = [];
		let fc = 10;

		const { port } = createMockPort({
			onWrite: (cmd, rx) => {
				if (cmd[2] === 0x10) {
					rx.push(EVERDRIVE_TAIL);
				} else if (cmd[2] === 0x1a) {
					seenFifoCommands.push(cmd[13]);
					if (romBooted && cmd[13] === 0x43) {
						rx.push(makeV5SliceFrame(fc++));
					}
				}
			},
		});

		const client = new EDClient(60, {
			deviceId: 'everdrive',
			autoStart: false,
			getPort: async () => port,
			serial: null,
			verifyTimeoutMs: 30,
			v5ProbeTimeoutMs: 15,
			frameTimeoutMs: 25,
			drainIdleMs: 5,
			drainMaxMs: 10,
			retryDelayMs: 5,
		});

		const frames = [];
		const done = new Promise(resolve => {
			client.addEventListener('frame', e => {
				frames.push(e.detail);
				if (frames.length === 2) resolve();
			});
		});

		// Delay ROM boot until after initial connect probe + at least one loop timeout
		setTimeout(() => {
			romBooted = true;
		}, 90);

		const startPromise = client.start();
		await done;
		await client.stop();
		await startPromise;

		expect(frames[0].data).toHaveLength(GAME_V5_SLICE_FRAME_SIZE);
		expect(frames[0].captureDetails.protocol).toBe('v5_slice');
		expect(frames[1].data).toHaveLength(GAME_V5_SLICE_FRAME_SIZE);
		// Must have retried 0x43 during the menu/reset phase instead of sticking on 0x42
		expect(
			seenFifoCommands.filter(c => c === 0x43).length
		).toBeGreaterThanOrEqual(2);
	});

	it('upgrades from v1 (0x42) to v5_slice (0x43) after a ROM reset timeout and emits reset', async () => {
		let useV5Rom = false;
		let v1Count = 0;
		const seenFifoCommands = [];

		const { port } = createMockPort({
			onWrite: (cmd, rx) => {
				if (cmd[2] === 0x10) {
					rx.push(EVERDRIVE_TAIL);
				} else if (cmd[2] === 0x1a) {
					seenFifoCommands.push(cmd[13]);
					if (!useV5Rom && cmd[13] === 0x42) {
						v1Count++;
						if (v1Count <= 2) {
							rx.push(makeFrame(v1Count));
						} else {
							// Simulate switching ROMs: next 0x42 times out, then 0x43 answers
							useV5Rom = true;
						}
					} else if (useV5Rom && cmd[13] === 0x43) {
						rx.push(makeV5SliceFrame(50));
					}
				}
			},
		});

		const client = new EDClient(60, {
			deviceId: 'everdrive',
			autoStart: false,
			getPort: async () => port,
			serial: null,
			verifyTimeoutMs: 30,
			v5ProbeTimeoutMs: 15,
			frameTimeoutMs: 25,
			drainIdleMs: 5,
			drainMaxMs: 10,
			retryDelayMs: 5,
		});

		const resetEvents = [];
		client.addEventListener('reset', e => resetEvents.push(e.detail));

		const frames = [];
		const done = new Promise(resolve => {
			client.addEventListener('frame', e => {
				frames.push(e.detail);
				if (frames.length === 3) resolve();
			});
		});

		const startPromise = client.start();
		await done;
		await client.stop();
		await startPromise;

		expect(frames[0].data).toHaveLength(GAME_FRAME_SIZE);
		expect(frames[0].captureDetails.protocol).toBe('v1');
		expect(frames[1].data).toHaveLength(GAME_FRAME_SIZE);
		expect(frames[2].data).toHaveLength(GAME_V5_SLICE_FRAME_SIZE);
		expect(frames[2].captureDetails.protocol).toBe('v5_slice');
		expect(frames[2].skipped).toBe(0);
		expect(seenFifoCommands[seenFifoCommands.length - 1]).toBe(0x43);
		expect(resetEvents).toContainEqual({ protocol: 'v5_slice' });
	});

	it('exports command table constants and supports multi-byte FIFO commands', () => {
		expect(EVERDRIVE_CMD).toEqual({
			SEND_STATS: 0x42,
			SEND_V5_SLICE: 0x43,
			SEND_V5: 0x44,
			SET_SEED: 0x50,
			SET_PLAYER_TAG: 0x51,
			SEND_INPUT: 0x52,
		});

		const single = createFIFOCommand(EVERDRIVE_CMD.SEND_V5_SLICE);
		expect(single).toHaveLength(14);
		expect(single[8]).toBe(1);
		expect(single[13]).toBe(0x43);

		const multi = createFIFOCommand([EVERDRIVE_CMD.SET_SEED, 0x12, 0x34, 0x56]);
		expect(multi).toHaveLength(17);
		expect(Array.from(multi.slice(8, 13))).toEqual([4, 0, 0, 0, 0]);
		expect(Array.from(multi.slice(13))).toEqual([0x50, 0x12, 0x34, 0x56]);
	});

	it('rejects 0x43 packets with invalid frameType during probe and streaming, and emits reset on ETIMEDOUT same-protocol recovery', async () => {
		let reqIndex = 0;
		const seenFifoCommands = [];

		const { port } = createMockPort({
			onWrite: (cmd, rx) => {
				if (cmd[2] === 0x10) {
					rx.push(EVERDRIVE_TAIL);
				} else if (cmd[2] === 0x1a) {
					seenFifoCommands.push(cmd[13]);
					if (cmd[13] === 0x43) {
						reqIndex += 1;
						if (reqIndex === 1) {
							// Probe receives invalid frameType (0x02) -> reject before V5SliceAssembler sees it
							const badType = makeV5SliceFrame(1);
							badType[8] = 0x02;
							rx.push(badType);
						} else if (reqIndex === 2) {
							// Second probe succeeds with valid 0x43 packet
							rx.push(makeV5SliceFrame(10));
						} else if (reqIndex === 3) {
							// Active stream receives invalid frameType (0x02) -> ETIMEDOUT triggers reset & re-probe
							const badType = makeV5SliceFrame(11);
							badType[8] = 0x02;
							rx.push(badType);
						} else {
							// Renegotiation returns to v5_slice again; 'reset' must still have fired
							rx.push(makeV5SliceFrame(20));
						}
					}
				}
			},
		});

		const client = new EDClient(60, {
			deviceId: 'everdrive',
			autoStart: false,
			getPort: async () => port,
			serial: null,
			verifyTimeoutMs: 30,
			v5ProbeTimeoutMs: 15,
			frameTimeoutMs: 30,
			drainIdleMs: 5,
			drainMaxMs: 10,
			retryDelayMs: 5,
		});

		const resetEvents = [];
		client.addEventListener('reset', e => resetEvents.push(e.detail));

		const frames = [];
		const done = new Promise(resolve => {
			client.addEventListener('frame', e => {
				frames.push(e.detail);
				if (frames.length === 2) resolve();
			});
		});

		const startPromise = client.start();
		await done;
		await client.stop();
		await startPromise;

		expect(frames).toHaveLength(2);
		expect(frames[0].data[2]).toBe(10);
		expect(frames[1].data[2]).toBe(20);
		// Re-probed after frameType error and emitted a reset event even though protocol remained v5_slice
		expect(seenFifoCommands).toContain(0x42);
		expect(resetEvents.length).toBeGreaterThanOrEqual(2);
	});

	it('matches both Gen1 (0483:5740) and Gen2 (38df:0017) EverDrive USB VID:PIDs and sends sync flush + CMD_STATUS2 handshake', async () => {
		const gen2Port = createMockPort({
			info: { usbVendorId: 0x38df, usbProductId: 0x0017 },
		}).port;
		const gen1Port = createMockPort({
			info: { usbVendorId: 0x0483, usbProductId: 0x5740 },
		}).port;

		const serialGen2 = {
			getPorts: jest.fn(async () => [gen2Port]),
			requestPort: jest.fn(),
		};
		const serialGen1 = {
			getPorts: jest.fn(async () => [gen1Port]),
			requestPort: jest.fn(),
		};
		const serialPrompt = {
			getPorts: jest.fn(async () => []),
			requestPort: jest.fn(async () => gen2Port),
		};

		expect(await getSerialPort('everdrive', { serial: serialGen2 })).toBe(
			gen2Port
		);
		expect(await getSerialPort('everdrive', { serial: serialGen1 })).toBe(
			gen1Port
		);
		await getSerialPort('everdrive', {
			forcePrompt: true,
			serial: serialPrompt,
		});
		expect(serialPrompt.requestPort).toHaveBeenCalledWith({
			filters: [
				{ usbVendorId: 0x38df, usbProductId: 0x0017 },
				{ usbVendorId: 0x0483, usbProductId: 0x5740 },
			],
		});

		const sawSyncFlush = [];
		const sawCmds = [];
		const { port } = createMockPort({
			onWrite: (cmd, rx) => {
				if (cmd.length === 66 && cmd.every(b => b === 0)) {
					sawSyncFlush.push(cmd.length);
				} else if (cmd[2] === 0x10) {
					sawCmds.push(0x10);
					// Non-zero EverDrive status (e.g., 0x05 FAT_NO_PATH observed on fw 25.1123)
					rx.push(new Uint8Array([0x05, 0xa5]));
				} else if (cmd[2] === 0x40) {
					sawCmds.push(0x40);
					// Gen2 response: [0x5A, PROTOCOL_ID_N8=0x06, DEV_ID_N8_PRO=0x17, status=0x05]
					rx.push(new Uint8Array([0x5a, 0x06, 0x17, 0x05]));
				} else if (cmd[2] === 0x1a && cmd[13] === 0x43) {
					sawCmds.push(0x43);
					rx.push(makeV5SliceFrame(7));
				}
			},
		});

		const client = new EDClient(60, {
			deviceId: 'everdrive',
			autoStart: false,
			getPort: async () => port,
			serial: null,
			verifyTimeoutMs: 30,
			infoTimeoutMs: 25,
			v5ProbeTimeoutMs: 25,
			frameTimeoutMs: 40,
			drainIdleMs: 5,
			drainMaxMs: 10,
			retryDelayMs: 5,
		});

		const frame = await new Promise(resolve => {
			client.addEventListener('frame', e => resolve(e.detail), { once: true });
			client.start();
		});
		await client.stop();

		expect(sawSyncFlush).toEqual([66]);
		expect(sawCmds.slice(0, 3)).toEqual([0x10, 0x40, 0x43]);
		expect(frame.captureDetails.firmwareGen).toBe('gen2');
		expect(frame.captureDetails.protocol).toBe('v5_slice');
	});

	it('emits menu_detected when EverDrive responds to *t on the OS menu and clears it once ROM frames arrive', async () => {
		let romBooted = false;
		const { port } = createMockPort({
			onWrite: (cmd, rx) => {
				if (cmd[2] === 0x10) {
					rx.push(EVERDRIVE_TAIL);
				} else if (cmd[2] === 0x40) {
					rx.push(new Uint8Array([0x5a, 0x06, 0x17, 0x00]));
				} else if (cmd[2] === 0x1a) {
					if (cmd.length === 15 && cmd[13] === 0x2a && cmd[14] === 0x74) {
						if (!romBooted) {
							rx.push(new Uint8Array([0x6b])); // 'k' from menu
						}
					} else if (romBooted && cmd[13] === 0x43) {
						rx.push(makeV5SliceFrame(1));
					}
				}
			},
		});

		const client = new EDClient(60, {
			deviceId: 'everdrive',
			autoStart: false,
			getPort: async () => port,
			serial: null,
			verifyTimeoutMs: 30,
			infoTimeoutMs: 25,
			v5ProbeTimeoutMs: 15,
			frameTimeoutMs: 30,
			drainIdleMs: 5,
			drainMaxMs: 10,
			retryDelayMs: 5,
		});

		const menuEvents = [];
		client.addEventListener('menu_detected', e => menuEvents.push(e.detail));

		const gotMenu = new Promise(resolve => {
			client.addEventListener('menu_detected', () => resolve(), { once: true });
		});

		const gotFrame = new Promise(resolve => {
			client.addEventListener('frame', e => resolve(e.detail), { once: true });
		});

		const startPromise = client.start();
		await gotMenu;
		expect(menuEvents).toHaveLength(1);

		romBooted = true;
		const frame = await gotFrame;
		await client.stop();
		await startPromise;

		expect(frame.captureDetails.protocol).toBe('v5_slice');
		// Repeated menu polls before boot must only fire menu_detected once per menu stay
		expect(menuEvents).toHaveLength(1);
	});

	it('releases open serial port cleanly when stop() is called while getEverDrive() is in flight', async () => {
		let finishOpen;
		const openGate = new Promise(resolve => {
			finishOpen = resolve;
		});

		const { port, closeMock } = createMockPort({
			openImpl: async () => {
				await openGate;
			},
		});

		const client = new EDClient(60, {
			deviceId: 'everdrive',
			autoStart: false,
			getPort: async () => port,
			serial: null,
			verifyTimeoutMs: 25,
			drainIdleMs: 5,
			drainMaxMs: 10,
		});

		const startPromise = client.start();
		await new Promise(r => setTimeout(r, 15));

		// Stop while getEverDrive() is still awaiting port.open()
		const stopPromise = client.stop();
		finishOpen();
		await stopPromise;
		await startPromise;

		expect(client.everdrive).toBeNull();
		expect(closeMock).toHaveBeenCalledTimes(1);
		expect(port.readable).toBeNull();
		expect(port.writable).toBeNull();
	});

	it('emits menu_left when leaving OS menu for a non-ED2NTC game, re-emits menu_detected on return, and never polls *t on GymP2', async () => {
		let state = 'menu'; // 'menu' | 'other_game' | 'menu2'
		const { port } = createMockPort({
			onWrite: (cmd, rx) => {
				if (cmd[2] === 0x10) {
					rx.push(EVERDRIVE_TAIL);
				} else if (cmd[2] === 0x40) {
					rx.push(new Uint8Array([0x5a, 0x06, 0x17, 0x00]));
				} else if (cmd[2] === 0x1a) {
					if (
						cmd.length === 15 &&
						cmd[13] === 0x2a &&
						cmd[14] === 0x74 &&
						(state === 'menu' || state === 'menu2')
					) {
						rx.push(new Uint8Array([0x6b]));
					}
				}
			},
		});

		const client = new EDClient(60, {
			deviceId: 'everdrive',
			autoStart: false,
			getPort: async () => port,
			serial: null,
			verifyTimeoutMs: 30,
			infoTimeoutMs: 20,
			v5ProbeTimeoutMs: 12,
			frameTimeoutMs: 20,
			drainIdleMs: 4,
			drainMaxMs: 8,
			retryDelayMs: 4,
		});

		const events = [];
		client.addEventListener('menu_detected', () =>
			events.push('menu_detected')
		);
		client.addEventListener('menu_left', () => events.push('menu_left'));

		const waitForCount = n =>
			new Promise(resolve => {
				const check = () => {
					if (events.length >= n) resolve();
					else setTimeout(check, 5);
				};
				check();
			});

		const startPromise = client.start();
		await waitForCount(1);
		state = 'other_game';
		await waitForCount(2);
		state = 'menu2';
		await waitForCount(3);
		await client.stop();
		await startPromise;

		expect(events.slice(0, 3)).toEqual([
			'menu_detected',
			'menu_left',
			'menu_detected',
		]);

		// Verify GymP2 never sends EverDrive *t menu command
		const gymFifoCmds = [];
		const gymMock = createMockPort({
			onWrite: (cmd, rx) => {
				if (cmd[2] === 0x10) rx.push(EVERDRIVE_TAIL);
				else if (cmd[2] === 0x1a) {
					gymFifoCmds.push(cmd.slice(13));
					if (gymFifoCmds.length >= 4) {
						if (cmd[13] === 0x43) rx.push(makeV5SliceFrame(1));
					}
				}
			},
		});
		const gymClient = new EDClient(60, {
			deviceId: 'gymp2_usb',
			autoStart: false,
			getPort: async () => gymMock.port,
			serial: null,
			verifyTimeoutMs: 25,
			infoTimeoutMs: 15,
			v5ProbeTimeoutMs: 10,
			frameTimeoutMs: 20,
			drainIdleMs: 4,
			drainMaxMs: 8,
			retryDelayMs: 4,
		});
		await new Promise(resolve => {
			gymClient.addEventListener('frame', () => resolve(), { once: true });
			gymClient.start();
		});
		await gymClient.stop();
		expect(
			gymFifoCmds.some(p => p.length === 2 && p[0] === 0x2a && p[1] === 0x74)
		).toBe(false);
	});

	it('maps characters and raw bytes via charToNesTile()', () => {
		expect(charToNesTile(null)).toBe(0x00);
		expect(charToNesTile('')).toBe(0x00);
		expect(charToNesTile(0)).toBe(0x00);
		expect(charToNesTile('0')).toBe(0x00);
		expect(charToNesTile('1')).toBe(0x01);
		expect(charToNesTile(2)).toBe(0x02);
		expect(charToNesTile('9')).toBe(0x09);
		expect(charToNesTile('A')).toBe(0x0a);
		expect(charToNesTile('a')).toBe(0x0a);
		expect(charToNesTile('Z')).toBe(0x23);
		expect(charToNesTile('-')).toBe(0x24);
		expect(charToNesTile(0x24)).toBe(0x24);
		expect(charToNesTile('?')).toBe(0x00);
	});

	it('emits capabilities_changed on connect/disconnect and supports sendSeed, sendPlayerTag, and sendInput on v5_slice', async () => {
		let fc = 1;
		const fifoPayloads = [];

		const { port } = createMockPort({
			onWrite: (cmd, rx) => {
				if (cmd[2] === 0x10) {
					rx.push(EVERDRIVE_TAIL);
				} else if (cmd[2] === 0x40) {
					rx.push(new Uint8Array([0x5a, 0x06, 0x17, 0x00]));
				} else if (cmd[2] === 0x1a) {
					fifoPayloads.push(Array.from(cmd.slice(13)));
					if (cmd[13] === 0x43) {
						rx.push(makeV5SliceFrame(fc++));
					}
				}
			},
		});

		const client = new EDClient(60, {
			deviceId: 'everdrive',
			autoStart: false,
			getPort: async () => port,
			serial: null,
			verifyTimeoutMs: 30,
			infoTimeoutMs: 25,
			v5ProbeTimeoutMs: 20,
			frameTimeoutMs: 40,
			drainIdleMs: 4,
			drainMaxMs: 8,
			retryDelayMs: 4,
		});

		const capEvents = [];
		client.addEventListener('capabilities_changed', e =>
			capEvents.push(e.detail)
		);

		// Disconnected capabilities reject outgoing commands
		expect(client.getCapabilities().can_set_seed).toBe(false);
		await expect(client.sendSeed('1A2B3C')).rejects.toThrow(/v5_slice/);

		const firstFrame = new Promise(resolve => {
			client.addEventListener('frame', () => resolve(), { once: true });
		});
		const startPromise = client.start();
		await firstFrame;

		expect(client.getCapabilities()).toEqual({
			capture_type: 'everdrive',
			protocol: 'v5_slice',
			firmware_gen: 'gen2',
			remote_calibration: false,
			can_set_seed: true,
			can_set_player_tag: true,
			can_send_input: true,
		});
		expect(capEvents).toHaveLength(1);
		expect(capEvents[0].can_set_seed).toBe(true);

		await expect(client.sendSeed('bad')).rejects.toThrow(/Invalid seed/);
		await expect(client.sendInput(999)).rejects.toThrow(/Invalid button mask/);

		const [seedRes, tagRes, inputRes] = await Promise.all([
			client.sendSeed('1a2b3c'),
			client.sendPlayerTag('1'),
			client.sendInput(0x80),
		]);

		expect(seedRes).toEqual({ ok: true });
		expect(tagRes).toEqual({ ok: true });
		expect(inputRes).toEqual({ ok: true });

		await client.stop();
		await startPromise;

		expect(fifoPayloads).toContainEqual([0x50, 0x1a, 0x2b, 0x3c]);
		expect(fifoPayloads).toContainEqual([0x51, 0x01]);
		expect(fifoPayloads).toContainEqual([0x52, 0x80]);

		expect(capEvents).toHaveLength(2);
		expect(capEvents[1].protocol).toBeNull();
		expect(capEvents[1].can_set_seed).toBe(false);
	});

	it('coalesces duplicate pending seed/tag commands, enforces Portland-safe cooldowns, and rejects queued commands on stop', async () => {
		let fc = 1;
		const seedWrites = [];

		const { port } = createMockPort({
			onWrite: (cmd, rx) => {
				if (cmd[2] === 0x10) {
					rx.push(EVERDRIVE_TAIL);
				} else if (cmd[2] === 0x40) {
					rx.push(new Uint8Array([0x5a, 0x06, 0x17, 0x00]));
				} else if (cmd[2] === 0x1a) {
					if (cmd[13] === 0x50) {
						seedWrites.push({
							ts: performance.now(),
							bytes: Array.from(cmd.slice(13)),
						});
					} else if (cmd[13] === 0x43) {
						// Throttle frame responses slightly (~10ms) so loop stays busy cleanly
						setTimeout(() => {
							try {
								rx.push(makeV5SliceFrame(fc++));
							} catch {}
						}, 10);
					}
				}
			},
		});

		const client = new EDClient(60, {
			deviceId: 'everdrive',
			autoStart: false,
			getPort: async () => port,
			serial: null,
			verifyTimeoutMs: 30,
			infoTimeoutMs: 25,
			v5ProbeTimeoutMs: 25,
			frameTimeoutMs: 80,
			drainIdleMs: 4,
			drainMaxMs: 8,
			retryDelayMs: 4,
		});

		const firstFrame = new Promise(resolve => {
			client.addEventListener('frame', () => resolve(), { once: true });
		});
		const startPromise = client.start();
		await firstFrame;

		// Send first seed immediately
		const res1 = await client.sendSeed('111111');
		expect(res1).toEqual({ ok: true });
		expect(seedWrites).toHaveLength(1);

		// During 300ms cooldown, queue two more seeds: first must coalesce, second waits for 300ms
		const p2 = client.sendSeed('222222');
		const p3 = client.sendSeed('333333');

		expect(await p2).toEqual({ ok: true, coalesced: true });
		expect(await p3).toEqual({ ok: true });
		expect(seedWrites).toHaveLength(2);
		expect(seedWrites[1].bytes).toEqual([0x50, 0x33, 0x33, 0x33]);
		expect(seedWrites[1].ts - seedWrites[0].ts).toBeGreaterThanOrEqual(290);

		// Queue another seed during cooldown and immediately stop() -> must reject
		const p4 = client.sendSeed('444444');
		await client.stop();
		await startPromise;
		await expect(p4).rejects.toThrow(/Disconnected/);
	});

	it('keeps console capabilities disabled on v1 protocol', async () => {
		const { port } = createMockPort({
			onWrite: (cmd, rx) => {
				if (cmd[2] === 0x10) rx.push(EVERDRIVE_TAIL);
				else if (cmd[2] === 0x1a && cmd[13] === 0x42) rx.push(makeFrame(1));
			},
		});

		const client = new EDClient(60, {
			deviceId: 'everdrive',
			autoStart: false,
			getPort: async () => port,
			serial: null,
			verifyTimeoutMs: 30,
			v5ProbeTimeoutMs: 15,
			frameTimeoutMs: 40,
			drainIdleMs: 4,
			drainMaxMs: 8,
		});

		const gotFrame = new Promise(resolve => {
			client.addEventListener('frame', () => resolve(), { once: true });
		});
		const startPromise = client.start();
		await gotFrame;

		const caps = client.getCapabilities();
		expect(caps.protocol).toBe('v1');
		expect(caps.can_set_seed).toBe(false);
		expect(caps.can_set_player_tag).toBe(false);
		expect(caps.can_send_input).toBe(false);
		await expect(client.sendPlayerTag('1')).rejects.toThrow(/v5_slice/);

		await client.stop();
		await startPromise;
	});

	it('does not lose queued commands or coalesce in-flight commands, and rejects queued commands if protocol switches to v1', async () => {
		let frameSeq = 0;
		let dropToV1 = false;
		const fifoCommands = [];
		let resolveWriteGate;
		const writeGate = new Promise(r => {
			resolveWriteGate = r;
		});
		let resolveWriteEntered;
		const writeEntered = new Promise(r => {
			resolveWriteEntered = r;
		});

		const { port } = createMockPort({
			onWrite: async (cmd, rx) => {
				if (cmd[2] === 0x10) {
					rx.push(EVERDRIVE_TAIL);
				} else if (cmd[2] === 0x40) {
					rx.push(new Uint8Array([0x5a, 0x06, 0x17, 0x00]));
				} else if (cmd[2] === 0x1a) {
					const sub = cmd[13];
					if (sub === 0x50 || sub === 0x51 || sub === 0x52) {
						fifoCommands.push(Array.from(cmd.slice(13)));
						if (sub === 0x50 && fifoCommands.length === 1) {
							resolveWriteEntered();
							await writeGate;
						}
						return;
					}
					if (!dropToV1 && sub === 0x43) {
						setTimeout(() => {
							try {
								rx.push(makeV5SliceFrame(++frameSeq));
							} catch {}
						}, 4);
					} else if (dropToV1 && sub === 0x42) {
						setTimeout(() => {
							try {
								rx.push(makeFrame(++frameSeq));
							} catch {}
						}, 4);
					}
				}
			},
		});

		const client = new EDClient(60, {
			deviceId: 'everdrive',
			autoStart: false,
			getPort: async () => port,
			serial: null,
			verifyTimeoutMs: 30,
			infoTimeoutMs: 25,
			v5ProbeTimeoutMs: 20,
			frameTimeoutMs: 30,
			drainIdleMs: 3,
			drainMaxMs: 6,
			retryDelayMs: 4,
		});

		const firstFrame = new Promise(resolve => {
			client.addEventListener('frame', () => resolve(), { once: true });
		});
		const startPromise = client.start();
		await firstFrame;

		// Trigger first seed write and wait until it enters writer gate
		const pInFlight = client.sendSeed('AAAAAA');
		await writeEntered;

		// Queue another seed while pInFlight is awaiting write -> pInFlight must still resolve { ok: true } without coalesced: true
		const pQueued1 = client.sendSeed('BBBBBB');
		const pQueued2 = client.sendSeed('CCCCCC');
		resolveWriteGate();

		expect(await pInFlight).toEqual({ ok: true });
		expect(await pQueued1).toEqual({ ok: true, coalesced: true });
		expect(await pQueued2).toEqual({ ok: true });
		expect(fifoCommands.map(b => b[1])).toEqual([0xaa, 0xcc]);

		// Force ETIMEDOUT -> queue $52 during re-probe while #activeProtocol is still 'v5_slice'
		// -> when fallback lands on 'v1', queued command must reject and never write to the v1 ROM
		const countBefore = fifoCommands.length;
		const pRejectedBox = await new Promise(resolve => {
			client.addEventListener(
				'reset',
				() => {
					resolve({ promise: client.sendInput(0x10) });
				},
				{ once: true }
			);
			dropToV1 = true;
		});

		await expect(pRejectedBox.promise).rejects.toThrow(/v5_slice/);
		expect(fifoCommands.length).toBe(countBefore);

		await client.stop();
		await startPromise;
	});

	it('rejects deferred cooldown commands on stop without re-queueing them across reconnect', async () => {
		let frameSeq = 0;
		const fifoWrites = [];
		let resolveInputGate;
		const inputGate = new Promise(r => {
			resolveInputGate = r;
		});
		let resolveInputEntered;
		const inputEntered = new Promise(r => {
			resolveInputEntered = r;
		});

		const { port } = createMockPort({
			onWrite: async (cmd, rx) => {
				if (cmd[2] === 0x10) {
					rx.push(EVERDRIVE_TAIL);
				} else if (cmd[2] === 0x40) {
					rx.push(new Uint8Array([0x5a, 0x06, 0x17, 0x00]));
				} else if (cmd[2] === 0x1a) {
					const sub = cmd[13];
					if (sub === 0x50 || sub === 0x51 || sub === 0x52) {
						fifoWrites.push(Array.from(cmd.slice(13)));
						if (sub === 0x52) {
							resolveInputEntered();
							await inputGate;
						}
						return;
					}
					if (sub === 0x43) {
						setTimeout(() => {
							try {
								rx.push(makeV5SliceFrame(++frameSeq));
							} catch {}
						}, 4);
					}
				}
			},
		});

		const client = new EDClient(60, {
			deviceId: 'everdrive',
			autoStart: false,
			getPort: async () => port,
			serial: null,
			verifyTimeoutMs: 30,
			infoTimeoutMs: 25,
			v5ProbeTimeoutMs: 20,
			frameTimeoutMs: 30,
			drainIdleMs: 3,
			drainMaxMs: 6,
			retryDelayMs: 4,
		});

		const firstFrame = new Promise(resolve => {
			client.addEventListener('frame', () => resolve(), { once: true });
		});
		const startPromise = client.start();
		await firstFrame;

		// Put 'seed' on cooldown first
		await expect(client.sendSeed('111111')).resolves.toEqual({ ok: true });
		// Queue deferred cooldown 'seed' BEFORE 'input' so #drainCommandQueue moves it into local `deferred` before pausing on 'input'
		const pDeferredSeed = client.sendSeed('222222');
		const pInput = client.sendInput(0x10);
		await inputEntered;

		// Calling stop() while input write is still paused in flight -> attach catch first, release gate, both stop cleanly and deferred seed must NOT survive
		const deferredErr = pDeferredSeed.catch(err => err);
		const stopPromise = client.stop();
		resolveInputGate();
		const settledErr = await deferredErr;
		expect(settledErr).toBeInstanceOf(Error);
		expect(settledErr.message).toMatch(/Disconnected/);
		await expect(pInput).resolves.toEqual({ ok: true });
		await stopPromise;
		await startPromise;
		expect(fifoWrites.map(b => b[1])).toEqual([0x11, 0x10]);
	});

	it('disables console capabilities during ETIMEDOUT re-probe / menu_detected and re-enables them when v5_slice frames resume', async () => {
		let frameSeq = 0;
		let dropFrames = false;
		let inMenu = false;

		const { port } = createMockPort({
			onWrite: (cmd, rx) => {
				if (cmd[2] === 0x10) {
					rx.push(EVERDRIVE_TAIL);
				} else if (cmd[2] === 0x40) {
					rx.push(new Uint8Array([0x5a, 0x06, 0x17, 0x00]));
				} else if (cmd[2] === 0x1a) {
					if (cmd.length === 15 && cmd[13] === 0x2a && cmd[14] === 0x74) {
						if (inMenu) {
							rx.push(new Uint8Array([0x6b]));
						}
					} else if (cmd[13] === 0x43) {
						if (!dropFrames && !inMenu) {
							rx.push(makeV5SliceFrame(++frameSeq));
						}
					}
				}
			},
		});

		const client = new EDClient(60, {
			deviceId: 'everdrive',
			autoStart: false,
			getPort: async () => port,
			serial: null,
			verifyTimeoutMs: 30,
			infoTimeoutMs: 25,
			v5ProbeTimeoutMs: 15,
			frameTimeoutMs: 25,
			drainIdleMs: 3,
			drainMaxMs: 6,
			retryDelayMs: 4,
		});

		const capHistory = [];
		client.addEventListener('capabilities_changed', e =>
			capHistory.push(e.detail)
		);

		const firstFrame = new Promise(resolve => {
			client.addEventListener('frame', () => resolve(), { once: true });
		});
		const startPromise = client.start();
		await firstFrame;
		expect(client.getCapabilities().can_set_seed).toBe(true);

		const enteredMenu = new Promise(resolve => {
			client.addEventListener('menu_detected', () => resolve(), { once: true });
		});
		dropFrames = true;
		inMenu = true;
		await enteredMenu;

		expect(client.getCapabilities().can_set_seed).toBe(false);
		expect(capHistory.some(c => c.can_set_seed === false)).toBe(true);
		await expect(client.sendSeed('123456')).rejects.toThrow(/v5_slice/);

		const resumedFrame = new Promise(resolve => {
			client.addEventListener('frame', () => resolve(), { once: true });
		});
		dropFrames = false;
		inMenu = false;
		await resumedFrame;

		expect(client.getCapabilities().can_set_seed).toBe(true);

		await client.stop();
		await startPromise;
	});

	it.each(['gymp2_usb', 'gymp2_bt'])(
		'gates 2-way console commands off for %s even on active v5_slice',
		async deviceId => {
			let fc = 1;
			const outgoingCmds = [];

			const { port } = createMockPort({
				onWrite: (cmd, rx) => {
					if (cmd[2] === 0x10) {
						rx.push(EVERDRIVE_TAIL);
					} else if (cmd[2] === 0x1a) {
						const op = cmd[13];
						if (op === 0x43) {
							rx.push(makeV5SliceFrame(fc++));
						} else if (op === 0x50 || op === 0x51 || op === 0x52) {
							outgoingCmds.push(Array.from(cmd.slice(13)));
						}
					}
				},
			});

			const client = new EDClient(60, {
				deviceId,
				autoStart: false,
				getPort: async () => port,
				serial: null,
				verifyTimeoutMs: 25,
				infoTimeoutMs: 10,
				v5ProbeTimeoutMs: 15,
				frameTimeoutMs: 40,
				drainIdleMs: 3,
				drainMaxMs: 6,
				retryDelayMs: 4,
			});

			const firstFrame = new Promise(resolve => {
				client.addEventListener('frame', () => resolve(), { once: true });
			});
			const startPromise = client.start();
			await firstFrame;

			expect(client.getCapabilities()).toEqual({
				capture_type: deviceId,
				protocol: 'v5_slice',
				firmware_gen: null,
				remote_calibration: false,
				can_set_seed: false,
				can_set_player_tag: false,
				can_send_input: false,
			});

			await expect(client.sendSeed('1a2b3c')).rejects.toThrow(/2-way v5_slice/);
			await expect(client.sendPlayerTag('1')).rejects.toThrow(/2-way v5_slice/);
			await expect(client.sendInput(0x80)).rejects.toThrow(/2-way v5_slice/);
			expect(outgoingCmds).toEqual([]);

			await client.stop();
			await startPromise;
		}
	);
});
