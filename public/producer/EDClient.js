// Request and report Data as-is
// Handle errors and reconnections

const EVERDRIVE_N8_PRO = { usbVendorId: 0x483, usbProductId: 0x5740 };
const EVERDRIVE_CMD_GET_STATUS = 0x10;
const EVERDRIVE_CMD_MEM_WR = 0x1a;
const EVERDRIVE_CMD_SEND_STATS = 0x42;
const EVERDRIVE_ADDR_FIFO = 0x1810000;
const GAME_FRAME_SIZE = 237;
const EVERDRIVE_TAIL = [0x00, 0xa5];
const GAME_FRAME_TAIL = [0xaa, 0xaa];
const ED_MAX_READ_ATTEMPTS = 10;

const EVERDRIVE_BUFFER_SIZE = 8192;
const MAX_BUFFERED_BYTES = 8192;
const VERIFY_TIMEOUT_MS = 500;
const FRAME_TIMEOUT_MS = 1000;
const DRAIN_IDLE_MS = 30;
const DRAIN_MAX_MS = 150;
const RETRY_DELAY_MS = 250;

function getEDCommandHeader(command) {
	// prettier-ignore
	return [
		'+'.charCodeAt(0),
		'+'.charCodeAt(0) ^ 0xff,
		command,
		command ^ 0xff
	];
}

const GET_STATUS_CMD = new Uint8Array(
	getEDCommandHeader(EVERDRIVE_CMD_GET_STATUS)
);

// ref: https://github.com/zohassadar/EDN8-PRO/blob/nestrischamps/edlink-n8/edlink-n8/Edio.cs#L622
const SEND_STATS_CMD = new Uint8Array([
	...getEDCommandHeader(EVERDRIVE_CMD_MEM_WR),
	EVERDRIVE_ADDR_FIFO & 0xff,
	(EVERDRIVE_ADDR_FIFO >> 8) & 0xff,
	(EVERDRIVE_ADDR_FIFO >> 16) & 0xff,
	(EVERDRIVE_ADDR_FIFO >> 24) & 0xff,
	1,
	0,
	0,
	0,
	0,
	EVERDRIVE_CMD_SEND_STATS,
]);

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

export async function getEDSerialPort() {
	let serialPort;

	const ports = await navigator.serial.getPorts();

	if (ports.length) {
		serialPort = ports.find(port => {
			const { usbProductId, usbVendorId } = port.getInfo();
			return (
				usbVendorId === EVERDRIVE_N8_PRO.usbVendorId &&
				usbProductId === EVERDRIVE_N8_PRO.usbProductId
			);
		});

		if (serialPort) return serialPort;
	}

	serialPort = await navigator.serial.requestPort({
		filters: [EVERDRIVE_N8_PRO],
	});

	if (serialPort) return serialPort;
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
	#captureDetails = null;
	#previousFrameTime;
	#previousFrameCounter = null;
	#running = false;
	#getPort;
	#verifyTimeoutMs;
	#frameTimeoutMs;
	#drainIdleMs;
	#drainMaxMs;
	#retryDelayMs;
	#serial;
	#loopPromise = null;

	constructor(frameRate, options = {}) {
		super();

		this.frameDuration = 1000 / frameRate;
		this.requestFrameFromEverDrive = this.requestFrameFromEverDrive.bind(this);

		this.#captureDetails = {
			device: 'EverDrive N8 PRO',
			mode: 'everdrive',
			frameRate: frameRate,
			frameMs: this.frameDuration,
		};

		this.#getPort = options.getPort ?? getEDSerialPort;
		this.#verifyTimeoutMs = options.verifyTimeoutMs ?? VERIFY_TIMEOUT_MS;
		this.#frameTimeoutMs = options.frameTimeoutMs ?? FRAME_TIMEOUT_MS;
		this.#drainIdleMs = options.drainIdleMs ?? DRAIN_IDLE_MS;
		this.#drainMaxMs = options.drainMaxMs ?? DRAIN_MAX_MS;
		this.#retryDelayMs = options.retryDelayMs ?? RETRY_DELAY_MS;
		this.#serial =
			options.serial === undefined
				? globalThis.navigator?.serial
				: options.serial;

		if (options.autoStart ?? true) {
			this.init();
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
		while (this.#running) {
			if (!this.everdrive) {
				this.everdrive = await this.getEverDrive();
				if (!this.everdrive) {
					this.#running = false;
					break;
				}
				this.startTime = performance.now();
			}

			try {
				await this.requestFrameFromEverDrive();
			} catch (err) {
				if (!this.#running) break;

				console.error(`Error reading from everdrive: ${err.message || err}`);
				this.#previousFrameCounter = null;

				if (err.code === 'ETIMEDOUT' && this.everdrive) {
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
	}

	async stop() {
		this.#running = false;
		await this.#cleanupConnection();
		if (this.#loopPromise) {
			await this.#loopPromise.catch(() => {});
			this.#loopPromise = null;
		}
	}

	async #cleanupConnection() {
		const conn = this.everdrive;
		if (!conn) return;
		this.everdrive = null;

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
	}

	async getEverDrive() {
		let port;
		try {
			port = await this.#getPort();
		} catch (err) {
			console.error(`Failed to acquire EverDrive serial port: ${err.message}`);
			return null;
		}

		if (!port) {
			console.error('No everdrive found');
			return null;
		}

		try {
			await port.open({
				baudRate: 115200,
				bufferSize: EVERDRIVE_BUFFER_SIZE,
			});
		} catch (err) {
			if (err.name === 'InvalidStateError') {
				console.warn(err);
			} else {
				console.error(`Failed to open EverDrive serial port: ${err.message}`);
				return null;
			}
		}

		if (!port.readable || !port.writable) {
			console.error('EverDrive serial port streams unavailable');
			try {
				await port.close();
			} catch {}
			return null;
		}

		const byteReader = new SerialByteReader(port.readable.getReader());
		const writer = port.writable.getWriter();

		try {
			await byteReader.drain(this.#drainIdleMs, this.#drainMaxMs);
			if (await this.verifyEDPort(byteReader, writer)) {
				let disconnectHandler = null;
				if (this.#serial) {
					disconnectHandler = event => {
						if (event.target === port) {
							console.warn('EverDrive disconnected');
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
				};
			}
		} catch (err) {
			console.error(`Error verifying EverDrive port: ${err.message}`);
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

	async verifyEDPort(byteReader, writer) {
		// verify we have a real everdrive by sending a GET_STATUS command
		// (expecting [0x00, 0xA5] as response)
		for (let attempt = ED_MAX_READ_ATTEMPTS; attempt--;) {
			await writer.write(GET_STATUS_CMD);
			try {
				await byteReader.readPacket(
					EVERDRIVE_TAIL.length,
					EVERDRIVE_TAIL,
					this.#verifyTimeoutMs
				);
				console.log('Everdrive verified!');
				return true;
			} catch (err) {
				console.error(`!Failed to read everdrive: ${err.message || err}`);
				await byteReader
					.drain(this.#drainIdleMs, this.#drainMaxMs)
					.catch(() => {});
			}
		}

		console.error(`Max attempts ${ED_MAX_READ_ATTEMPTS} reached`);
		return false;
	}

	async requestFrameFromEverDrive() {
		performance.clearMarks();
		performance.clearMeasures();

		performance.mark('edlink_comm_start');

		// 1. send request
		await this.everdrive.writer.write(SEND_STATS_CMD);

		performance.mark('edlink_write_end');

		// 2. read response
		const frame = await this.everdrive.byteReader.readPacket(
			GAME_FRAME_SIZE,
			GAME_FRAME_TAIL,
			this.#frameTimeoutMs
		);
		this.dataFrameBuffer = frame;

		const frameTime = performance.now();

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
		performance.measure('edlink_total', 'edlink_comm_start', 'edlink_read_end');

		// inspect data to evaluate if there are skipped frames
		// kinda dirty because now the edclient knows the data format :(
		const frameCounter = (frame[19] << 8) | frame[18];

		let skipped = 0;
		if (this.#previousFrameCounter !== null) {
			let diff = frameCounter - this.#previousFrameCounter;
			if (diff < 0) diff += 1 << 16;
			skipped = diff - 1;
		}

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
