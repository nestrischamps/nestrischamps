import { describe, it, expect, jest } from '@jest/globals';
import {
	ED2NTC_SD_PATH,
	deployRomToEverDrive,
} from '../public/producer/EDDeploy.js';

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

function concatBytes(arrays) {
	const total = arrays.reduce((sum, a) => sum + a.length, 0);
	const out = new Uint8Array(total);
	let offset = 0;
	for (const arr of arrays) {
		out.set(arr, offset);
		offset += arr.length;
	}
	return out;
}

function createMockEverDrivePort({
	inMenu = true,
	firmwareGen = 'gen2',
	runningProtocol = null, // 'v5_slice' | 'v1' | null
	existingDir = false,
	dirMkErrorStatus = null,
	fopnErrorStatus = null,
	installErrorStatus = null,
	failWriteAtBlock = -1,
	verified = true,
	disconnectOnMenuCheck = false,
	failGetWriter = false,
} = {}) {
	let isOpen = false;
	let currentRx = null;
	const writes = [];
	const commands = [];
	const writtenFileChunks = [];

	// Simple streaming command parser mimicking EverDrive USB protocol
	let rxBuf = new Uint8Array(0);
	let state = 'IDLE'; // IDLE | FOPN | FWR_HDR | FWR_DATA | DIR_MK
	let fopnStage = 'mode'; // mode | strlen | str
	let strTargetLen = 0;
	let dirStrLen = -1;
	let remainingFileBytes = 0;
	let fwrBlockIndex = 0;
	let fwrBlockExpected = 0;
	let fwrBlockSeen = 0;
	let installPathLen = null;

	function consume(n) {
		const slice = rxBuf.slice(0, n);
		rxBuf = rxBuf.slice(n);
		return slice;
	}

	function parseIncoming() {
		while (true) {
			if (state === 'FOPN') {
				if (fopnStage === 'mode') {
					if (rxBuf.length < 1) return;
					const mode = consume(1)[0];
					commands.push({ type: 'FOPN_MODE', mode });
					fopnStage = 'strlen';
				} else if (fopnStage === 'strlen') {
					if (rxBuf.length < 2) return;
					const b = consume(2);
					strTargetLen = b[0] | (b[1] << 8);
					fopnStage = 'str';
				} else {
					if (rxBuf.length < strTargetLen) return;
					const path = new TextDecoder().decode(consume(strTargetLen));
					commands.push({ type: 'FOPN', path });
					state = 'IDLE';
				}
				continue;
			}

			if (state === 'DIR_MK') {
				if (dirStrLen < 0) {
					if (rxBuf.length < 2) return;
					const b = consume(2);
					dirStrLen = b[0] | (b[1] << 8);
				} else {
					if (rxBuf.length < dirStrLen) return;
					const dir = new TextDecoder().decode(consume(dirStrLen));
					commands.push({ type: 'DIR_MK', dir });
					dirStrLen = -1;
					state = 'IDLE';
				}
				continue;
			}

			if (state === 'FWR_HDR') {
				if (rxBuf.length < 4) return;
				const b = consume(4);
				remainingFileBytes =
					(b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
				commands.push({ type: 'FWR_START', size: remainingFileBytes });
				fwrBlockIndex = 0;
				if (remainingFileBytes === 0) {
					state = 'IDLE';
				} else {
					fwrBlockExpected = Math.min(remainingFileBytes, 1024);
					fwrBlockSeen = 0;
					currentRx.push([failWriteAtBlock === 0 ? 0x09 : 0x00]);
					state = failWriteAtBlock === 0 ? 'IDLE' : 'FWR_DATA';
				}
				continue;
			}

			if (state === 'FWR_DATA') {
				const need = fwrBlockExpected - fwrBlockSeen;
				const avail = Math.min(need, rxBuf.length);
				if (avail === 0) return;
				const piece = consume(avail);
				writtenFileChunks.push(piece);
				fwrBlockSeen += avail;
				remainingFileBytes -= avail;
				if (fwrBlockSeen === fwrBlockExpected) {
					fwrBlockIndex += 1;
					if (remainingFileBytes === 0) {
						state = 'IDLE';
					} else {
						fwrBlockExpected = Math.min(remainingFileBytes, 1024);
						fwrBlockSeen = 0;
						const ackErr =
							failWriteAtBlock >= 0 && fwrBlockIndex === failWriteAtBlock;
						currentRx.push([ackErr ? 0x09 : 0x00]);
						if (ackErr) {
							state = 'IDLE';
						}
					}
				}
				continue;
			}

			// IDLE: strip leading sync-flush zeros
			if (rxBuf.length >= 66 && rxBuf.slice(0, 66).every(b => b === 0)) {
				consume(66);
				commands.push({ type: 'SYNC_FLUSH' });
				continue;
			}

			if (rxBuf.length < 4) return;
			if (rxBuf[0] !== 0x2b || rxBuf[1] !== 0xd4) {
				consume(1);
				continue;
			}
			const cmd = rxBuf[2];
			if ((cmd ^ 0xff) !== rxBuf[3]) {
				consume(1);
				continue;
			}

			if (cmd === 0x10) {
				consume(4);
				commands.push({ type: 'STATUS' });
				if (verified) {
					const lastCmd = commands[commands.length - 2]?.type;
					let statusByte = 0x05;
					if (lastCmd === 'DIR_MK') {
						statusByte =
							dirMkErrorStatus !== null
								? dirMkErrorStatus
								: existingDir
									? 0x08
									: 0x00;
					} else if (lastCmd === 'FOPN') {
						statusByte = fopnErrorStatus !== null ? fopnErrorStatus : 0x00;
					} else if (lastCmd === 'FWR_START' || lastCmd === 'FCLOSE') {
						statusByte = 0x00;
					}
					currentRx.push([statusByte, 0xa5]);
				}
				continue;
			}

			if (cmd === 0x40) {
				consume(4);
				commands.push({ type: 'STATUS2' });
				if (firmwareGen === 'gen2') {
					currentRx.push([0x5a, 0x06, 0x17, 0x00]);
				}
				continue;
			}

			if (cmd === 0x1a) {
				if (rxBuf.length < 13) return;
				const targetAddr =
					(rxBuf[4] | (rxBuf[5] << 8) | (rxBuf[6] << 16) | (rxBuf[7] << 24)) >>>
					0;
				const len =
					(rxBuf[8] |
						(rxBuf[9] << 8) |
						(rxBuf[10] << 16) |
						(rxBuf[11] << 24)) >>>
					0;
				const pad = rxBuf[12];
				if (rxBuf.length < 13 + len) return;
				consume(13);
				const payload = consume(len);
				if (targetAddr !== 0x01810000 || pad !== 0x00) {
					throw new Error(
						`Invalid FIFO header: addr=0x${targetAddr.toString(16)}, pad=0x${pad.toString(16)}`
					);
				}

				if (payload.length === 2 && payload[0] === 0x2a) {
					const sub = String.fromCharCode(payload[1]);
					commands.push({ type: 'MENU_CMD', sub });
					if (sub === 't') {
						if (disconnectOnMenuCheck) {
							currentRx.close();
							currentRx = null;
						} else if (inMenu) {
							currentRx.push([0x6b]); // 'k'
						}
					}
				} else if (
					payload.length === 2 &&
					installPathLen === null &&
					commands[commands.length - 1]?.type === 'MENU_CMD' &&
					commands[commands.length - 1]?.sub === 'n'
				) {
					installPathLen = payload[0] | (payload[1] << 8);
					commands.push({ type: 'INSTALL_LEN', len: installPathLen });
				} else if (
					installPathLen !== null &&
					payload.length === installPathLen
				) {
					const path = new TextDecoder().decode(payload);
					commands.push({ type: 'INSTALL_PATH', path });
					installPathLen = null;
					if (installErrorStatus !== null) {
						currentRx.push([installErrorStatus]);
					} else {
						currentRx.push([0x00, 0x2a, 0x00]); // status=0, mapIdx=42
					}
				} else if (payload.length === 1 && payload[0] === 0x43) {
					commands.push({ type: 'PROBE_43' });
					if (runningProtocol === 'v5_slice') {
						const pkt = new Uint8Array(52);
						pkt[0] = 0xa5;
						pkt[1] = 0x5a;
						pkt[50] = 0x5a;
						pkt[51] = 0xa5;
						currentRx.push(pkt);
					}
				} else if (payload.length === 1 && payload[0] === 0x42) {
					commands.push({ type: 'PROBE_42' });
					if (runningProtocol === 'v1') {
						const pkt = new Uint8Array(237);
						pkt[235] = 0xaa;
						pkt[236] = 0xaa;
						currentRx.push(pkt);
					}
				}
				continue;
			}

			if (cmd === 0xd2) {
				consume(4);
				state = 'DIR_MK';
				continue;
			}

			if (cmd === 0xc9) {
				consume(4);
				fopnStage = 'mode';
				state = 'FOPN';
				continue;
			}

			if (cmd === 0xcc) {
				consume(4);
				state = 'FWR_HDR';
				continue;
			}

			if (cmd === 0xce) {
				consume(4);
				commands.push({ type: 'FCLOSE' });
				state = 'IDLE';
				continue;
			}

			consume(1);
		}
	}

	const port = {
		getInfo: () => ({ usbVendorId: 0x38df, usbProductId: 0x0017 }),
		open: jest.fn(async () => {
			if (isOpen) {
				const err = new Error('Already open');
				err.name = 'InvalidStateError';
				throw err;
			}
			isOpen = true;
			const rx = createPushStream();
			currentRx = rx;
			port.readable = rx.stream;
			port.writable = failGetWriter
				? {
						locked: false,
						getWriter: () => {
							throw new Error('Writer unavailable');
						},
					}
				: new WritableStream({
						write(chunk) {
							const copy = new Uint8Array(chunk);
							writes.push(copy);
							const combined = new Uint8Array(rxBuf.length + copy.length);
							combined.set(rxBuf, 0);
							combined.set(copy, rxBuf.length);
							rxBuf = combined;
							parseIncoming();
						},
					});
		}),
		close: jest.fn(async () => {
			if (currentRx) {
				try {
					currentRx.close();
				} catch {}
				currentRx = null;
			}
			isOpen = false;
			port.readable = null;
			port.writable = null;
		}),
		readable: null,
		writable: null,
	};

	return { port, writes, commands, writtenFileChunks };
}

describe('EDDeploy', () => {
	it('uploads patched ROM via TxDataACK (splitting 512B tail blocks) and launches it from menu', async () => {
		// 2048 + 512 = 2560B exercises two full 1024B blocks + one exact 512B tail split (256 + 256)
		const rom = new Uint8Array(2560);
		for (let i = 0; i < rom.length; i++) rom[i] = (i * 17 + 3) & 0xff;

		const { port, writes, commands, writtenFileChunks } =
			createMockEverDrivePort({
				inMenu: true,
				firmwareGen: 'gen2',
				existingDir: true, // FAT_EXIST (0x08) must be tolerated
			});

		const stages = [];
		const result = await deployRomToEverDrive(port, rom, {
			timeoutMs: 200,
			installTimeoutMs: 200,
			drainIdleMs: 5,
			drainMaxMs: 10,
			onProgress: p => stages.push(p),
		});

		expect(result).toEqual({
			status: 'launched',
			sdPath: ED2NTC_SD_PATH,
			mapIdx: 42,
			firmwareGen: 'gen2',
		});
		expect(concatBytes(writtenFileChunks)).toEqual(rom);
		expect(writes.some(w => w.length === 512)).toBe(false);
		expect(writes.filter(w => w.length === 256).length).toBe(2);
		expect(commands).toContainEqual({ type: 'DIR_MK', dir: 'usb-games' });
		expect(commands).toContainEqual({ type: 'FOPN_MODE', mode: 0x0a });
		expect(commands).toContainEqual({
			type: 'FOPN',
			path: ED2NTC_SD_PATH,
		});
		expect(commands).toContainEqual({
			type: 'INSTALL_PATH',
			path: ED2NTC_SD_PATH,
		});
		expect(commands).toContainEqual({ type: 'MENU_CMD', sub: 's' });
		expect(
			stages.some(s => s.stage === 'uploading' && s.written === 2560)
		).toBe(true);
		expect(stages.some(s => s.stage === 'installing')).toBe(true);
		expect(stages.some(s => s.stage === 'starting')).toBe(true);
		expect(port.close).toHaveBeenCalledTimes(1);
	});

	it('detects running V5 slice and V1 ROMs cleanly without writing to SD', async () => {
		const rom = new Uint8Array(128);

		const v5Mock = createMockEverDrivePort({
			inMenu: false,
			runningProtocol: 'v5_slice',
		});
		const v5Res = await deployRomToEverDrive(v5Mock.port, rom, {
			verifyTimeoutMs: 30,
			menuTimeoutMs: 25,
			probeTimeoutMs: 30,
			drainIdleMs: 5,
			drainMaxMs: 10,
		});
		expect(v5Res).toEqual({ status: 'running_v5_slice', firmwareGen: 'gen2' });
		expect(v5Mock.commands.some(c => c.type === 'FOPN')).toBe(false);
		expect(v5Mock.port.close).toHaveBeenCalledTimes(1);

		const v1Mock = createMockEverDrivePort({
			inMenu: false,
			runningProtocol: 'v1',
		});
		const v1Res = await deployRomToEverDrive(v1Mock.port, rom, {
			verifyTimeoutMs: 30,
			menuTimeoutMs: 25,
			probeTimeoutMs: 30,
			drainIdleMs: 5,
			drainMaxMs: 10,
		});
		expect(v1Res).toEqual({ status: 'running_v1', firmwareGen: 'gen2' });
		expect(v1Mock.commands.some(c => c.type === 'FOPN')).toBe(false);
		expect(v1Mock.port.close).toHaveBeenCalledTimes(1);
	});

	it('reports not_in_menu for Gen2 and Gen1 firmware, and not_everdrive when status fails', async () => {
		const rom = new Uint8Array(128);

		for (const gen of ['gen2', 'gen1']) {
			const mock = createMockEverDrivePort({
				inMenu: false,
				firmwareGen: gen,
				runningProtocol: null,
			});
			const res = await deployRomToEverDrive(mock.port, rom, {
				verifyTimeoutMs: 25,
				menuTimeoutMs: 25,
				probeTimeoutMs: 25,
				drainIdleMs: 5,
				drainMaxMs: 10,
			});
			expect(res).toEqual({ status: 'not_in_menu', firmwareGen: gen });
			expect(mock.port.close).toHaveBeenCalledTimes(1);
		}

		const nonEdMock = createMockEverDrivePort({ verified: false });
		const nonEdRes = await deployRomToEverDrive(nonEdMock.port, rom, {
			attempts: 2,
			verifyTimeoutMs: 15,
			drainIdleMs: 5,
			drainMaxMs: 10,
		});
		expect(nonEdRes).toEqual({ status: 'not_everdrive' });
		expect(nonEdMock.port.close).toHaveBeenCalledTimes(1);
	});

	it('closes open SD file and serial port on TxDataACK error', async () => {
		const rom = new Uint8Array(2048).fill(0x55);
		const { port, commands } = createMockEverDrivePort({
			inMenu: true,
			failWriteAtBlock: 1,
		});

		await expect(
			deployRomToEverDrive(port, rom, {
				timeoutMs: 100,
				drainIdleMs: 5,
				drainMaxMs: 10,
			})
		).rejects.toThrow(/ACK error/);

		expect(commands).toContainEqual({ type: 'FCLOSE' });
		expect(port.close).toHaveBeenCalledTimes(1);
	});

	it('handles nested directories, FAT/install errors, disconnect during menu probe, and getWriter failure cleanup', async () => {
		const rom = new Uint8Array(256).fill(0x11);

		const nestedMock = createMockEverDrivePort({ inMenu: true });
		const nestedRes = await deployRomToEverDrive(nestedMock.port, rom, {
			sdPath: '/a/b/test.nes',
			timeoutMs: 100,
			installTimeoutMs: 100,
			drainIdleMs: 5,
			drainMaxMs: 10,
		});
		expect(nestedRes.status).toBe('launched');
		expect(nestedMock.commands).toContainEqual({ type: 'DIR_MK', dir: 'a' });
		expect(nestedMock.commands).toContainEqual({ type: 'DIR_MK', dir: 'a/b' });
		expect(nestedMock.commands).toContainEqual({
			type: 'FOPN',
			path: 'a/b/test.nes',
		});

		const dirErrMock = createMockEverDrivePort({
			inMenu: true,
			dirMkErrorStatus: 0x01,
		});
		await expect(
			deployRomToEverDrive(dirErrMock.port, rom, {
				timeoutMs: 100,
				drainIdleMs: 5,
				drainMaxMs: 10,
			})
		).rejects.toThrow(/create SD directory/);
		expect(dirErrMock.port.close).toHaveBeenCalledTimes(1);

		const fopnErrMock = createMockEverDrivePort({
			inMenu: true,
			fopnErrorStatus: 0x04,
		});
		await expect(
			deployRomToEverDrive(fopnErrMock.port, rom, {
				timeoutMs: 100,
				drainIdleMs: 5,
				drainMaxMs: 10,
			})
		).rejects.toThrow(/open SD file/);
		expect(fopnErrMock.port.close).toHaveBeenCalledTimes(1);

		const installErrMock = createMockEverDrivePort({
			inMenu: true,
			installErrorStatus: 0x05,
		});
		await expect(
			deployRomToEverDrive(installErrMock.port, rom, {
				timeoutMs: 100,
				installTimeoutMs: 100,
				drainIdleMs: 5,
				drainMaxMs: 10,
			})
		).rejects.toThrow(/app install error/);
		expect(installErrMock.port.close).toHaveBeenCalledTimes(1);

		const disconnectMock = createMockEverDrivePort({
			disconnectOnMenuCheck: true,
		});
		await expect(
			deployRomToEverDrive(disconnectMock.port, rom, {
				verifyTimeoutMs: 30,
				menuTimeoutMs: 30,
				drainIdleMs: 5,
				drainMaxMs: 10,
			})
		).rejects.toThrow(/closed/);
		expect(disconnectMock.port.close).toHaveBeenCalledTimes(1);

		const writerErrMock = createMockEverDrivePort({ failGetWriter: true });
		await expect(deployRomToEverDrive(writerErrMock.port, rom)).rejects.toThrow(
			/Writer unavailable/
		);
		expect(writerErrMock.port.close).toHaveBeenCalledTimes(1);
	});
});
