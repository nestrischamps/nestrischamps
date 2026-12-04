import { describe, it, expect, jest } from '@jest/globals';
import EDClient, { SerialByteReader } from '../public/producer/EDClient.js';

const GAME_FRAME_SIZE = 237;
const GAME_FRAME_TAIL = [0xaa, 0xaa];
const EVERDRIVE_TAIL = [0x00, 0xa5];

function makeFrame(frameCounter, fill = 0x11) {
	const buf = new Uint8Array(GAME_FRAME_SIZE).fill(fill);
	buf[18] = frameCounter & 0xff;
	buf[19] = (frameCounter >> 8) & 0xff;
	buf[GAME_FRAME_SIZE - 2] = GAME_FRAME_TAIL[0];
	buf[GAME_FRAME_SIZE - 1] = GAME_FRAME_TAIL[1];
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

function createMockPort({ onWrite } = {}) {
	let isOpen = false;
	let openCount = 0;
	let currentRx = null;
	const writes = [];

	const openMock = jest.fn(async () => {
		if (isOpen) {
			const err = new Error('The port is already open.');
			err.name = 'InvalidStateError';
			throw err;
		}
		isOpen = true;
		openCount += 1;
		const rx = createPushStream();
		currentRx = rx;
		port.readable = rx.stream;
		port.writable = new WritableStream({
			write(chunk) {
				const copy = new Uint8Array(chunk);
				writes.push(copy);
				if (onWrite) {
					onWrite(copy, rx, writes.length, openCount);
				}
			},
		});
	});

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
		open: openMock,
		close: closeMock,
		readable: null,
		writable: null,
	};

	return { port, writes, openMock, closeMock };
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

				// MEM_WR / SEND_STATS command
				const step = frameScript[frameReqIndex++];
				if (!step) return;
				if (step.type === 'frame') {
					rx.push(makeFrame(step.counter));
				}
			},
		});

		client = new EDClient(60, {
			autoStart: false,
			getPort: async () => port,
			serial: null,
			verifyTimeoutMs: 40,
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
		expect(writes).toHaveLength(10);
		expect(client.everdrive).toBeNull();
	});
});
