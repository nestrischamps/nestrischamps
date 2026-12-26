import { describe, it, expect, jest } from '@jest/globals';
import BinaryFrame from '../public/js/BinaryFrame.js';
import {
	ED_V5_SLICE_FRAME_SIZE,
	ED_V5_SLICE_HEADER,
	ED_V5_SLICE_TAIL,
	ED_V5_SLICE_TYPE_STATE,
	ED_V5_SLICE_TYPE_FIELD,
	readEDV5SliceFrameCounter,
	isValidEDV5SlicePacket,
	decodeEDV5SlicePacket,
	V5SliceAssembler,
	decodeEDPacket,
	decodeEDV5Packet,
	unpackPackedPlayfield,
	mapPlayfieldTiles,
	encodeCompletedRows,
	decodeCompletedRows,
	applyClearAnimation,
	collapseClearedRows,
	isSameV5Frame,
	isGymMemoryState,
	projectMemoryFieldStateless,
	MemoryFrameProjector,
	InvisibleV5Projector,
	GAME_MODE,
	GAME_MODE_STATE,
	PLAY_STATE,
} from '../public/js/MemoryFrame.js';
import InvisibleMixin from '../public/views/InvisibleMixin.js';
import {
	gym6_ram_map,
	EMU_CAPTURE_FIELDS,
	getDataAddresses,
	decodeMemoryValues,
} from '../public/emu/addresses.js';
import EDGameTracker from '../public/producer/EDGameTracker.js';
import Game from '../modules/Game.js';

function buildEDPacket(overrides = {}) {
	const buf = new Uint8Array(237);
	buf.fill(0xef, 35, 235);
	buf[235] = 0xaa;
	buf[236] = 0xaa;

	const gameStart = overrides.gameStart ?? 0;
	const gameMode = overrides.gameMode ?? GAME_MODE.PLAY;
	const gameModeState = overrides.gameModeState ?? GAME_MODE_STATE.PLAYING;
	const playState = overrides.playState ?? PLAY_STATE.ACTIVE;

	buf[0] = ((gameStart & 0xf) << 4) | (gameMode & 0xf);
	buf[1] = ((gameModeState & 0xf) << 4) | (playState & 0xf);
	buf[2] = overrides.completedRowXClear ?? 0;
	const completedRows = overrides.completedRows ?? [0, 0, 0, 0];
	buf[3] = completedRows[0];
	buf[4] = completedRows[1];
	buf[5] = completedRows[2];
	buf[6] = completedRows[3];

	buf[7] = overrides.linesLow ?? 0x25; // 25
	buf[8] = overrides.linesHigh ?? 0x01; // 125
	buf[9] = overrides.level ?? 18;

	const score = overrides.score ?? 123456;
	buf[10] = score & 0xff;
	buf[11] = (score >> 8) & 0xff;
	buf[12] = (score >> 16) & 0xff;
	buf[13] = (score >> 24) & 0xff;

	buf[14] = overrides.nextPieceOrientation ?? 10; // O
	buf[15] = overrides.tetriminoOrientation ?? 2; // T down
	buf[16] = overrides.tetriminoX ?? 5;
	buf[17] = overrides.tetriminoY ?? 4;

	const fc = overrides.frameCounter ?? 1;
	buf[18] = fc & 0xff;
	buf[19] = (fc >> 8) & 0xff;

	buf[20] = overrides.autoRepeatX ?? 12;

	// Piece counts BCD (little-endian low byte then high byte)
	buf[21] = overrides.T ?? 1;
	buf[23] = overrides.J ?? 0;
	buf[25] = overrides.Z ?? 0;
	buf[27] = overrides.O ?? 0;
	buf[29] = overrides.S ?? 0;
	buf[31] = overrides.L ?? 0;
	buf[33] = overrides.I ?? 0;

	if (overrides.fieldTiles) {
		for (const [idx, tile] of overrides.fieldTiles) {
			buf[35 + idx] = tile;
		}
	}

	return buf;
}

function buildEmuMemValues(
	values = {},
	ramMap = gym6_ram_map,
	fields = EMU_CAPTURE_FIELDS
) {
	const totalSize = fields.reduce((sum, name) => sum + ramMap[name][1], 0);
	const bytes = new Uint8Array(totalSize);
	let offset = 0;

	for (const name of fields) {
		const size = ramMap[name][1];
		const val = values[name];
		if (size === 1) {
			bytes[offset] = val ?? 0;
		} else if (name === 'field') {
			bytes.fill(0xef, offset, offset + size);
			if (val) {
				for (const [idx, tile] of val) {
					bytes[offset + idx] = tile;
				}
			}
		} else if (val) {
			bytes.set(val.slice(0, size), offset);
		}
		offset += size;
	}

	return bytes;
}

function buildV5SliceStatePacket(overrides = {}) {
	const buf = new Uint8Array(ED_V5_SLICE_FRAME_SIZE);
	buf[0] = ED_V5_SLICE_HEADER[0];
	buf[1] = ED_V5_SLICE_HEADER[1];

	const fc = overrides.frameCounter ?? 1;
	buf[2] = fc & 0xff;
	buf[3] = (fc >> 8) & 0xff;

	const gameStart = overrides.gameStart ?? 0;
	const gameMode = overrides.gameMode ?? GAME_MODE.PLAY;
	const gameModeState = overrides.gameModeState ?? GAME_MODE_STATE.PLAYING;
	const playState = overrides.playState ?? PLAY_STATE.ACTIVE;
	buf[4] = ((gameStart & 0xf) << 4) | (gameMode & 0xf);
	buf[5] = ((gameModeState & 0xf) << 4) | (playState & 0xf);

	buf[6] = overrides.flags ?? 0;
	buf[7] = overrides.heldButtons ?? 0;
	buf[8] = ED_V5_SLICE_TYPE_STATE;
	buf[9] = overrides.completedRowXClear ?? 0;
	const completedRows = overrides.completedRows ?? [0, 0, 0, 0];
	buf[10] = completedRows[0];
	buf[11] = completedRows[1];
	buf[12] = completedRows[2];
	buf[13] = completedRows[3];
	buf[14] = overrides.linesLow ?? 0;
	buf[15] = overrides.linesHigh ?? 0;
	buf[16] = overrides.level ?? 18;

	const score = overrides.score ?? 0;
	buf[17] = score & 0xff;
	buf[18] = (score >> 8) & 0xff;
	buf[19] = (score >> 16) & 0xff;
	buf[20] = (score >> 24) & 0xff;

	buf[21] = overrides.nextPieceOrientation ?? 10;
	buf[22] = overrides.tetriminoOrientation ?? 2;
	buf[23] = overrides.tetriminoX ?? 5;
	buf[24] = overrides.tetriminoY ?? 4;
	buf[25] = overrides.autoRepeatX ?? 12;

	const seed = overrides.seed ?? [0, 0, 0];
	buf[26] = seed[0];
	buf[27] = seed[1];
	buf[28] = seed[2];
	buf[29] = overrides.heartsAndReady ?? 0;

	buf[50] = ED_V5_SLICE_TAIL[0];
	buf[51] = ED_V5_SLICE_TAIL[1];
	return buf;
}

function buildV5SliceFieldPacket(overrides = {}) {
	const buf = new Uint8Array(ED_V5_SLICE_FRAME_SIZE);
	buf[0] = ED_V5_SLICE_HEADER[0];
	buf[1] = ED_V5_SLICE_HEADER[1];

	const fc = overrides.frameCounter ?? 1;
	buf[2] = fc & 0xff;
	buf[3] = (fc >> 8) & 0xff;

	const gameStart = overrides.gameStart ?? 0;
	const gameMode = overrides.gameMode ?? GAME_MODE.PLAY;
	const gameModeState = overrides.gameModeState ?? GAME_MODE_STATE.PLAYING;
	const playState = overrides.playState ?? PLAY_STATE.ACTIVE;
	buf[4] = ((gameStart & 0xf) << 4) | (gameMode & 0xf);
	buf[5] = ((gameModeState & 0xf) << 4) | (playState & 0xf);

	buf[6] = overrides.flags ?? 0;
	buf[7] = overrides.heldButtons ?? 0;
	buf[8] = ED_V5_SLICE_TYPE_FIELD;
	buf[9] = overrides.vramRow ?? 0;
	buf.fill(0xef, 10, 50);

	if (overrides.tiles) {
		for (let i = 0; i < Math.min(overrides.tiles.length, 40); i++) {
			buf[10 + i] = overrides.tiles[i];
		}
	}

	buf[50] = ED_V5_SLICE_TAIL[0];
	buf[51] = ED_V5_SLICE_TAIL[1];
	return buf;
}

function makeMemState(overrides = {}) {
	return {
		gameStart: null,
		gameMode: GAME_MODE.PLAY,
		gameModeState: GAME_MODE_STATE.PLAYING,
		playState: PLAY_STATE.ACTIVE,
		completedRowXClear: 0,
		completedRows: [0, 0, 0, 0],
		lines: 0,
		level: 18,
		score: 0,
		nextPieceOrientation: 10, // O
		tetriminoOrientation: 2, // T down
		tetriminoX: 5,
		tetriminoY: 4,
		frameCounter: 1,
		autoRepeatX: 16,
		autoRepeatY: 0,
		T: 1,
		J: 0,
		Z: 0,
		O: 0,
		S: 0,
		L: 0,
		I: 0,
		field: new Uint8Array(200),
		...overrides,
	};
}

describe('MemoryFrame & addresses', () => {
	it('decodes a 237-byte EverDrive packet including unsigned 32-bit score and tiles', () => {
		const packet = buildEDPacket({
			gameStart: 3,
			gameMode: 4,
			gameModeState: 7,
			playState: 2,
			score: 0x80000010,
			frameCounter: 0x1234,
			fieldTiles: [
				[0, 0x7b],
				[1, 0x7d],
				[2, 0x7c],
				[3, 0xef],
			],
		});

		const mem = decodeEDPacket(packet);

		expect(mem.gameStart).toBe(3);
		expect(mem.gameMode).toBe(4);
		expect(mem.gameModeState).toBe(7);
		expect(mem.playState).toBe(2);
		expect(mem.lines).toBe(125);
		expect(mem.level).toBe(18);
		expect(mem.score).toBe(0x80000010);
		expect(mem.frameCounter).toBe(0x1234);
		expect(mem.T).toBe(1);
		expect(mem.autoRepeatY).toBeNull();
		expect(mem.field[0]).toBe(1);
		expect(mem.field[1]).toBe(2);
		expect(mem.field[2]).toBe(3);
		expect(mem.field[3]).toBe(0);
	});

	it('orders getDataAddresses from explicit field list regardless of RAM map key order', () => {
		const reversedMap = Object.fromEntries(
			Object.entries(gym6_ram_map).reverse()
		);
		const fields = ['autoRepeatY', 'gameModeState', 'playState'];
		const addrs = getDataAddresses(reversedMap, fields);

		expect(Array.from(addrs)).toEqual([0x4e, 1, 0xa7, 1, 0x48, 1]);
		expect(() => getDataAddresses(gym6_ram_map, ['doesNotExist'])).toThrow(
			/Unknown RAM field/
		);
	});

	it('decodes emulator memory values including gameModeState, autoRepeatY, heldButtons, and noNextPiece', () => {
		const raw = buildEmuMemValues({
			gameMode: 4,
			gameModeState: 7,
			playState: 1,
			completedRowXClear: 2,
			completedRows: [16, 17, 0, 0],
			lines: [0x14, 0x02], // 214
			level: 19,
			score: [0x40, 0x42, 0x0f, 0x00], // 1,000,000
			nextPieceOrientation: 18, // I
			tetriminoOrientation: 10, // O
			tetriminoX: 4,
			tetriminoY: 5,
			frameCounter: [0xcd, 0xab],
			autoRepeatX: 11,
			autoRepeatY: 2,
			heldButtons: 0x82, // A + Left
			noNextPiece: 1,
			invisibleFlag: 1,
			palFlag: 1,
			heartsAndReady: 0x82,
			stats: [1, 0, 2, 0, 3, 0, 4, 0, 5, 0, 6, 0, 7, 0],
			field: [[199, 0x7c]],
		});

		const mem = decodeMemoryValues(raw);

		expect(mem.gameStart).toBeNull();
		expect(mem.gameMode).toBe(4);
		expect(mem.gameModeState).toBe(7);
		expect(mem.playState).toBe(1);
		expect(mem.lines).toBe(214);
		expect(mem.level).toBe(19);
		expect(mem.score).toBe(1000000);
		expect(mem.frameCounter).toBe(0xabcd);
		expect(mem.autoRepeatX).toBe(11);
		expect(mem.autoRepeatY).toBe(2);
		expect(mem.heldButtons).toBe(0x82);
		expect(mem.noNextPiece).toBe(true);
		expect(mem.isInvisible).toBe(true);
		expect(mem.isPal).toBe(true);
		expect(mem.heartsAndReady).toBe(0x82);
		expect(mem.isReady).toBe(false); // gameMode is PLAY (4), not LEVEL_MENU (3)

		const menuRaw = buildEmuMemValues({
			gameMode: GAME_MODE.LEVEL_MENU,
			heartsAndReady: 0x82,
		});
		const menuMem = decodeMemoryValues(menuRaw);
		expect(menuMem.isReady).toBe(true);
		expect(mem.T).toBe(1);
		expect(mem.I).toBe(7);
		expect(mem.field[199]).toBe(3);
	});

	it('decodes a 75-byte 0x44 V5 EverDrive packet including packed playfield, flags, and heldButtons', () => {
		const buf = new Uint8Array(75);
		buf[0] = (2 << 4) | GAME_MODE.PLAY;
		buf[1] = (GAME_MODE_STATE.PLAYING << 4) | PLAY_STATE.ACTIVE;
		buf[2] = 0b111; // isPal + isInvisible + noNextPiece
		buf[3] = 3; // completedRowXClear
		buf[4] = 18;
		buf[5] = 19;
		buf[8] = 0x30; // 130 lines BCD
		buf[9] = 0x01;
		buf[10] = 19;
		// score = 1,500,000 (0x0016e360) LE
		buf[11] = 0x60;
		buf[12] = 0xe3;
		buf[13] = 0x16;
		buf[14] = 0x00;
		buf[15] = 18; // I preview
		buf[16] = 2; // T down
		buf[17] = 5;
		buf[18] = 6;
		buf[19] = 0x34;
		buf[20] = 0x12; // frameCounter = 0x1234
		buf[21] = 15; // autoRepeatX
		buf[22] = 0xc3; // heldButtons
		// first 4 cells: [1, 2, 3, 0] -> 0b01_10_11_00 = 0x6c
		buf[23] = 0x6c;
		// last cell (199 -> byte 23+49=72, bits 1..0 = 3)
		buf[72] = 0x03;
		buf[73] = 0x55;
		buf[74] = 0xaa;

		const mem = decodeEDPacket(buf);

		expect(mem).toEqual(decodeEDV5Packet(buf));
		expect(mem.gameStart).toBe(2);
		expect(mem.gameMode).toBe(GAME_MODE.PLAY);
		expect(mem.gameModeState).toBe(GAME_MODE_STATE.PLAYING);
		expect(mem.playState).toBe(PLAY_STATE.ACTIVE);
		expect(mem.isPal).toBe(true);
		expect(mem.isInvisible).toBe(true);
		expect(mem.noNextPiece).toBe(true);
		expect(mem.completedRowXClear).toBe(3);
		expect(mem.completedRows).toEqual([18, 19, 0, 0]);
		expect(mem.lines).toBe(130);
		expect(mem.level).toBe(19);
		expect(mem.score).toBe(1500000);
		expect(mem.frameCounter).toBe(0x1234);
		expect(mem.autoRepeatX).toBe(15);
		expect(mem.heldButtons).toBe(0xc3);
		expect(mem.T).toBeNull();
		expect(mem.field.slice(0, 4)).toEqual(new Uint8Array([1, 2, 3, 0]));
		expect(mem.field[199]).toBe(3);
		expect(unpackPackedPlayfield(buf.subarray(23, 73))[0]).toBe(1);
	});

	it('validates and decodes 52-byte 0x43 V5 Slice STATE and FIELD packets', () => {
		const stateBuf = buildV5SliceStatePacket({
			frameCounter: 0x1234,
			gameStart: 5,
			gameMode: GAME_MODE.PLAY,
			gameModeState: GAME_MODE_STATE.PLAYING,
			playState: PLAY_STATE.ACTIVE,
			flags: 0b111, // isPal + isInvisible + noNextPiece
			heldButtons: 0xc3,
			completedRowXClear: 3,
			completedRows: [16, 17, 18, 19],
			linesLow: 0x30,
			linesHigh: 0x01, // 130
			level: 29,
			score: 1500000,
			nextPieceOrientation: 18,
			tetriminoOrientation: 2,
			tetriminoX: 4,
			tetriminoY: 6,
			autoRepeatX: 15,
			seed: [0x89, 0xab, 0xcd],
			heartsAndReady: 0x25,
		});

		expect(isValidEDV5SlicePacket(stateBuf)).toBe(true);
		expect(readEDV5SliceFrameCounter(stateBuf)).toBe(0x1234);

		const state = decodeEDV5SlicePacket(stateBuf);
		expect(state).toEqual({
			frameCounter: 0x1234,
			gameStart: 5,
			gameMode: GAME_MODE.PLAY,
			gameModeState: GAME_MODE_STATE.PLAYING,
			playState: PLAY_STATE.ACTIVE,
			isPal: true,
			isInvisible: true,
			noNextPiece: true,
			heldButtons: 0xc3,
			frameType: ED_V5_SLICE_TYPE_STATE,
			completedRowXClear: 3,
			completedRows: [16, 17, 18, 19],
			lines: 130,
			level: 29,
			score: 1500000,
			nextPieceOrientation: 18,
			tetriminoOrientation: 2,
			tetriminoX: 4,
			tetriminoY: 6,
			autoRepeatX: 15,
			seed: [0x89, 0xab, 0xcd],
			heartsAndReady: 0x25,
		});

		const tiles = new Uint8Array(40).fill(0xef);
		tiles[0] = 0x7b;
		tiles[1] = 0x7d;
		tiles[2] = 0x7c;
		tiles[39] = 0x4f;
		const fieldBuf = buildV5SliceFieldPacket({
			frameCounter: 0x1235,
			gameStart: 5,
			flags: 0b010,
			heldButtons: 0x40,
			vramRow: 8,
			tiles,
		});

		expect(isValidEDV5SlicePacket(fieldBuf)).toBe(true);
		const fieldPkt = decodeEDV5SlicePacket(fieldBuf);
		expect(fieldPkt.frameCounter).toBe(0x1235);
		expect(fieldPkt.frameType).toBe(ED_V5_SLICE_TYPE_FIELD);
		expect(fieldPkt.isPal).toBe(false);
		expect(fieldPkt.isInvisible).toBe(true);
		expect(fieldPkt.noNextPiece).toBe(false);
		expect(fieldPkt.heldButtons).toBe(0x40);
		expect(fieldPkt.vramRow).toBe(8);
		expect(fieldPkt.fieldSlice).toHaveLength(40);
		expect(fieldPkt.fieldSlice[0]).toBe(0x7b);
		expect(fieldPkt.fieldSlice[39]).toBe(0x4f);

		// Invalid length, header, tail, and frameType
		expect(isValidEDV5SlicePacket(new Uint8Array(51))).toBe(false);
		const badHeader = stateBuf.slice();
		badHeader[0] = 0x00;
		expect(isValidEDV5SlicePacket(badHeader)).toBe(false);
		expect(() => decodeEDV5SlicePacket(badHeader)).toThrow(/Invalid V5 slice/);

		const badTail = stateBuf.slice();
		badTail[51] = 0x00;
		expect(isValidEDV5SlicePacket(badTail)).toBe(false);

		const badType = stateBuf.slice();
		badType[8] = 2;
		expect(isValidEDV5SlicePacket(badType)).toBe(false);
		expect(() => decodeEDV5SlicePacket(badType)).toThrow(/Invalid V5 slice/);
	});

	it('reassembles multi-slice playfields, clips curtain rows, updates flags/heldButtons/seed, and resets on gameStart change in V5SliceAssembler', () => {
		const assembler = new V5SliceAssembler();

		// 1. State packet sets score, lines, level, seed, heartsAndReady, flags
		const snap0 = assembler.applyPacket(
			buildV5SliceStatePacket({
				frameCounter: 1,
				gameStart: 1,
				flags: 0b101, // isPal + noNextPiece
				heldButtons: 0x80,
				linesLow: 0x10,
				level: 19,
				score: 543210,
				seed: [0x11, 0x22, 0x33],
				heartsAndReady: 0x07,
			})
		);
		expect(isGymMemoryState(snap0)).toBe(true);
		expect(snap0.isPal).toBe(true);
		expect(snap0.isInvisible).toBe(false);
		expect(snap0.noNextPiece).toBe(true);
		expect(snap0.heldButtons).toBe(0x80);
		expect(snap0.seed).toEqual([0x11, 0x22, 0x33]);
		expect(snap0.heartsAndReady).toBe(0x07);
		expect(snap0.score).toBe(543210);

		// 2. Five field slices (vramRow = 0, 4, 8, 12, 16) populate the 200-cell board
		//    while updating heldButtons and flags each packet
		const expectedBlocks = [0, 1, 2, 3, 1];
		let prevSnap = snap0;
		[0, 4, 8, 12, 16].forEach((vramRow, idx) => {
			const rawTile = [0xef, 0x7b, 0x7d, 0x7c, 0x7b][idx];
			const sliceTiles = new Uint8Array(40).fill(rawTile);
			prevSnap = assembler.applyPacket(
				buildV5SliceFieldPacket({
					frameCounter: 2 + idx,
					gameStart: 1,
					flags: 0b010, // isInvisible toggled on
					heldButtons: 0x10 + idx,
					vramRow,
					tiles: sliceTiles,
				})
			);
			expect(prevSnap.heldButtons).toBe(0x10 + idx);
			expect(prevSnap.isInvisible).toBe(true);
			expect(prevSnap.isPal).toBe(false);
			expect(prevSnap.score).toBe(543210);
			expect(prevSnap.seed).toEqual([0x11, 0x22, 0x33]);
			expect(prevSnap.heartsAndReady).toBe(0x07);
		});

		// Verify earlier snapshot was not mutated by later field slices
		expect(snap0.field[40]).toBe(0);

		[0, 4, 8, 12, 16].forEach((vramRow, idx) => {
			const start = vramRow * 10;
			expect(prevSnap.field.slice(start, start + 40)).toEqual(
				new Uint8Array(40).fill(expectedBlocks[idx])
			);
		});

		// 3. Curtain clipping: vramRow = 17, 18, 19 only write within 0..199 without overflowing
		const curtainSnap = assembler.applyPacket(
			buildV5SliceFieldPacket({
				frameCounter: 10,
				gameStart: 1,
				playState: PLAY_STATE.CURTAIN,
				vramRow: 18,
				tiles: new Uint8Array(40).fill(0x4f),
			})
		);
		expect(curtainSnap.field).toHaveLength(200);
		expect(curtainSnap.field.slice(180, 200)).toEqual(
			new Uint8Array(20).fill(1)
		);
		expect(curtainSnap.field.slice(160, 180)).toEqual(
			new Uint8Array(20).fill(1)
		);

		const curtain19 = assembler.applyPacket(
			buildV5SliceFieldPacket({
				frameCounter: 11,
				gameStart: 1,
				playState: PLAY_STATE.CURTAIN,
				vramRow: 19,
				tiles: new Uint8Array(40).fill(0x7c),
			})
		);
		expect(curtain19.field.slice(190, 200)).toEqual(new Uint8Array(10).fill(3));

		// vramRow >= 20 is safely ignored
		const outOfRange = assembler.applyPacket(
			buildV5SliceFieldPacket({
				frameCounter: 12,
				gameStart: 1,
				vramRow: 20,
				tiles: new Uint8Array(40).fill(0x7d),
			})
		);
		expect(outOfRange.field.slice(190, 200)).toEqual(
			new Uint8Array(10).fill(3)
		);

		// 4. gameStart change clears stale board before applying the new slice
		const newGameSnap = assembler.applyPacket(
			buildV5SliceFieldPacket({
				frameCounter: 13,
				gameStart: 2,
				vramRow: 0,
				tiles: new Uint8Array(40).fill(0x7d),
			})
		);
		expect(newGameSnap.field.slice(0, 40)).toEqual(new Uint8Array(40).fill(2));
		expect(newGameSnap.field.slice(40, 200)).toEqual(new Uint8Array(160));

		// 5. reset() clears buffered state and field
		assembler.reset();
		const postReset = assembler.applyPacket(
			buildV5SliceFieldPacket({
				frameCounter: 14,
				gameStart: 2,
				vramRow: 0,
				tiles: new Uint8Array(40).fill(0xef),
			})
		);
		expect(postReset.score).toBe(0);
		expect(postReset.lines).toBe(0);
		expect(postReset.seed).toEqual([0, 0, 0]);
		expect(postReset.heartsAndReady).toBe(0);
		expect(postReset.field).toEqual(new Uint8Array(200));
	});

	it('integrates V5SliceAssembler packets end-to-end with EDGameTracker', () => {
		const assembler = new V5SliceAssembler();
		const tracker = new EDGameTracker();
		const events = [];
		tracker.addEventListener('frame', e => events.push(e.detail));

		const feed = pkt => tracker.processFrame(assembler.applyPacket(pkt));

		// Init state -> ignored
		feed(
			buildV5SliceStatePacket({
				frameCounter: 1,
				gameStart: 1,
				gameModeState: GAME_MODE_STATE.INIT_STATE,
			})
		);
		// Playing score 0 starts game 1
		feed(
			buildV5SliceStatePacket({
				frameCounter: 2,
				gameStart: 1,
				gameModeState: GAME_MODE_STATE.PLAYING,
				playState: PLAY_STATE.ACTIVE,
				flags: 0b111,
				heldButtons: 0x08,
				score: 0,
				tetriminoOrientation: 2,
				tetriminoX: 5,
				tetriminoY: 3,
			})
		);
		// Field slice on row 16..19 with heldButtons changing mid-frame
		const bottomTiles = new Uint8Array(40).fill(0xef);
		bottomTiles.fill(0x7b, 30, 40); // row 19 filled
		feed(
			buildV5SliceFieldPacket({
				frameCounter: 3,
				gameStart: 1,
				flags: 0b001,
				heldButtons: 0x04,
				playState: PLAY_STATE.LOCK,
				vramRow: 16,
				tiles: bottomTiles,
			})
		);

		expect(events[0]).toBeNull();
		expect(events[1].gameid).toBe(1);
		expect(events[1].version).toBe(5);
		expect(events[1].memory.is_pal).toBe(true);
		expect(events[1].memory.is_invisible).toBe(true);
		expect(events[1].memory.no_next_piece).toBe(true);
		expect(events[1].memory.heldButtons).toBe(0x08);
		expect(events[2].memory.heldButtons).toBe(0x04);
		expect(events[2].memory.is_pal).toBe(true);
		expect(events[2].memory.is_invisible).toBe(false);
		expect(events[2].memory.field.slice(190, 200)).toEqual(
			new Uint8Array(10).fill(1)
		);
	});

	it('maps TetrisGYM heartsAndReady ($0767) into V5 is_ready only on LEVEL_MENU (gameMode 3)', () => {
		const assembler = new V5SliceAssembler();
		const tracker = new EDGameTracker();
		const events = [];
		tracker.addEventListener('frame', e => events.push(e.detail));

		const feed = pkt => tracker.processFrame(assembler.applyPacket(pkt));

		// On level menu with ready bit cleared (hearts=3, ready=0)
		feed(
			buildV5SliceStatePacket({
				frameCounter: 1,
				gameMode: GAME_MODE.LEVEL_MENU,
				heartsAndReady: 0x03,
			})
		);
		// On level menu with ready bit set (hearts=3, ready=1)
		feed(
			buildV5SliceStatePacket({
				frameCounter: 2,
				gameMode: GAME_MODE.LEVEL_MENU,
				heartsAndReady: 0x83,
			})
		);
		// Transition to PLAY -> is_ready must be false even before heartsAndReady clears
		feed(
			buildV5SliceStatePacket({
				frameCounter: 3,
				gameMode: GAME_MODE.PLAY,
				gameModeState: GAME_MODE_STATE.PLAYING,
				score: 0,
				heartsAndReady: 0x83,
			})
		);

		expect(events.map(e => e.memory.is_ready)).toEqual([false, true, false]);
	});
});

describe('EDGameTracker', () => {
	function captureFrames(tracker, inputs) {
		const out = [];
		const handler = e => out.push(e.detail);
		tracker.addEventListener('frame', handler);
		inputs.forEach(input => tracker.processFrame(input));
		tracker.removeEventListener('frame', handler);
		return out;
	}

	it('accepts both raw 237-byte EverDrive packets and GymMemoryState objects', () => {
		const tracker = new EDGameTracker();
		const packet = buildEDPacket({
			frameCounter: 1,
			linesLow: 0,
			linesHigh: 0,
		});
		const mem = makeMemState({ frameCounter: 2, autoRepeatY: 1 });

		const frames = captureFrames(tracker, [packet, mem]);

		expect(frames).toHaveLength(2);
		expect(frames[0].gameid).toBe(1);
		expect(frames[1].gameid).toBe(1);
		expect(frames[1]._autoRepeatY).toBe(1);
	});

	it('does not crash when the first frame received is in line-clear state (playState 3 or 4)', () => {
		const tracker = new EDGameTracker();

		const frames = captureFrames(tracker, [
			makeMemState({ playState: PLAY_STATE.CHECK_ROWS, frameCounter: 1 }),
			makeMemState({
				playState: PLAY_STATE.CLEAR_ANIMATION,
				completedRowXClear: 1,
				completedRows: [19, 0, 0, 0],
				frameCounter: 2,
			}),
		]);

		expect(frames).toHaveLength(2);
		expect(frames[0].field).toHaveLength(200);
		expect(frames[1].field).toHaveLength(200);
	});

	it('renders symmetric clear animation from locked board across playState 2 -> 4', () => {
		const tracker = new EDGameTracker();
		const baseField = new Uint8Array(200);
		// Fill bottom row (row 19)
		baseField.fill(1, 190, 200);

		const frames = captureFrames(tracker, [
			makeMemState({
				playState: PLAY_STATE.LOCK,
				field: baseField,
				tetriminoOrientation: 0x13,
				frameCounter: 1,
			}),
			makeMemState({
				playState: PLAY_STATE.CLEAR_ANIMATION,
				completedRowXClear: 1,
				completedRows: [19, 0, 0, 0],
				field: new Uint8Array(200),
				frameCounter: 2,
			}),
		]);

		expect(frames[1].field.slice(190, 200)).toEqual([
			1, 1, 1, 0, 0, 0, 0, 1, 1, 1,
		]);
	});

	it('nulls score/lines/level/preview during pause without resetting gameid and fixes _preview', () => {
		const tracker = new EDGameTracker();

		const frames = captureFrames(tracker, [
			makeMemState({
				gameModeState: GAME_MODE_STATE.PLAYING,
				score: 5000,
				lines: 10,
				level: 18,
				nextPieceOrientation: 10, // O
				frameCounter: 1,
			}),
			makeMemState({
				gameModeState: GAME_MODE_STATE.PAUSE,
				score: 5000,
				lines: 10,
				level: 18,
				nextPieceOrientation: 10, // O
				frameCounter: 2,
			}),
			makeMemState({
				gameModeState: GAME_MODE_STATE.PLAYING,
				score: 5000,
				lines: 10,
				level: 18,
				nextPieceOrientation: 10,
				frameCounter: 3,
			}),
		]);

		expect(frames[0].gameid).toBe(1);
		expect(frames[1].gameid).toBe(1);
		expect(frames[1].score).toBeNull();
		expect(frames[1].lines).toBeNull();
		expect(frames[1].level).toBeNull();
		expect(frames[1].preview).toBeNull();
		expect(frames[1]._score).toBe(5000);
		expect(frames[1]._preview).toBe('O');
		expect(frames[2].gameid).toBe(1);
		expect(frames[2].score).toBe(5000);
	});

	it('ignores initGameBackground/initGameState frames and starts a new game when entering PLAYING with 1 piece', () => {
		const tracker = new EDGameTracker();

		const frames = captureFrames(tracker, [
			makeMemState({
				gameModeState: GAME_MODE_STATE.PLAYING,
				T: 1,
				frameCounter: 1,
			}),
			makeMemState({
				gameModeState: GAME_MODE_STATE.GAME_OVER,
				T: 15,
				score: 25000,
				frameCounter: 2,
			}),
			// Init frames still hold previous game's piece stats in RAM
			makeMemState({
				gameModeState: GAME_MODE_STATE.INIT_BACKGROUND,
				T: 15,
				frameCounter: 3,
			}),
			makeMemState({
				gameModeState: GAME_MODE_STATE.INIT_STATE,
				T: 15,
				frameCounter: 4,
			}),
			makeMemState({
				gameModeState: GAME_MODE_STATE.PLAYING,
				T: 1,
				score: 0,
				frameCounter: 5,
			}),
		]);

		expect(frames[0].gameid).toBe(1);
		expect(frames[1].gameid).toBe(1);
		// Game over preserves score/lines/level for curtain / top-out detection
		expect(frames[1].score).toBe(25000);
		expect(frames[2]).toBeNull();
		expect(frames[3]).toBeNull();
		expect(frames[4].gameid).toBe(2);
		expect(frames[4].score).toBe(0);
	});

	it('increments gameid when gameStart changes even if init frames were dropped', () => {
		const tracker = new EDGameTracker();

		const frames = captureFrames(tracker, [
			makeMemState({
				gameStart: 1,
				gameModeState: GAME_MODE_STATE.PLAYING,
				T: 1,
				frameCounter: 1,
			}),
			makeMemState({
				gameStart: 2,
				gameModeState: GAME_MODE_STATE.PLAYING,
				T: 0,
				I: 1,
				frameCounter: 2,
			}),
		]);

		expect(frames[0].gameid).toBe(1);
		expect(frames[1].gameid).toBe(2);
	});

	it('avoids emitting gameid 0 while paused mid-game and adopts in-progress game on unpause', () => {
		const tracker = new EDGameTracker();

		const frames = captureFrames(tracker, [
			// Connect while already paused mid-game (40 pieces played)
			makeMemState({
				gameModeState: GAME_MODE_STATE.PAUSE,
				T: 20,
				I: 20,
				score: 50000,
				frameCounter: 1,
			}),
			// Unpause mid-game -> adopts the in-progress game with gameid 1
			makeMemState({
				gameModeState: GAME_MODE_STATE.PLAYING,
				T: 20,
				I: 20,
				score: 50000,
				frameCounter: 2,
			}),
			// Transition through init state into a fresh game -> gameid 2
			makeMemState({
				gameModeState: GAME_MODE_STATE.INIT_STATE,
				T: 20,
				I: 20,
				frameCounter: 3,
			}),
			makeMemState({
				gameModeState: GAME_MODE_STATE.PLAYING,
				T: 1,
				I: 0,
				score: 0,
				frameCounter: 4,
			}),
		]);

		expect(frames[0]).toBeNull();
		expect(frames[1].gameid).toBe(1);
		expect(frames[1].score).toBe(50000);
		expect(frames[2]).toBeNull();
		expect(frames[3].gameid).toBe(2);
		expect(frames[3].score).toBe(0);
	});

	it('adopts an in-progress game immediately when connecting mid-game during active play', () => {
		const tracker = new EDGameTracker();

		const frames = captureFrames(tracker, [
			makeMemState({
				gameModeState: GAME_MODE_STATE.PLAYING,
				T: 20,
				I: 20,
				score: 50000,
				frameCounter: 1,
			}),
			makeMemState({
				gameModeState: GAME_MODE_STATE.PLAYING,
				T: 21,
				I: 20,
				score: 50040,
				frameCounter: 2,
			}),
		]);

		expect(frames[0].gameid).toBe(1);
		expect(frames[0].score).toBe(50000);
		expect(frames[1].gameid).toBe(1);
		expect(frames[1].score).toBe(50040);
	});

	it('still ignores stale piece counts on a menu-to-play transition until the new game resets', () => {
		const tracker = new EDGameTracker();

		const frames = captureFrames(tracker, [
			makeMemState({
				gameMode: 3,
				gameModeState: 0,
				T: 20,
				I: 20,
				frameCounter: 1,
			}),
			makeMemState({
				gameMode: GAME_MODE.PLAY,
				gameModeState: GAME_MODE_STATE.PLAYING,
				T: 20,
				I: 20,
				frameCounter: 2,
			}),
			makeMemState({
				gameMode: GAME_MODE.PLAY,
				gameModeState: GAME_MODE_STATE.PLAYING,
				T: 1,
				I: 0,
				score: 0,
				frameCounter: 3,
			}),
		]);

		expect(frames[0].score).toBeNull();
		expect(frames[1]).toBeNull();
		expect(frames[2].gameid).toBe(1);
		expect(frames[2].score).toBe(0);
	});
});

describe('V5 Memory Frames & MemoryFrameProjector', () => {
	function makeV5Pojo(overrides = {}) {
		const memoryOverrides = overrides.memory || {};
		return {
			version: 5,
			subtype: 0,
			player_num: overrides.player_num ?? 0,
			gameid: overrides.gameid ?? 1,
			ctime: overrides.ctime ?? 1000,
			memory: {
				is_pal: false,
				is_invisible: false,
				no_next_piece: false,
				is_ready: false,
				gameMode: GAME_MODE.PLAY,
				gameModeState: GAME_MODE_STATE.PLAYING,
				playState: PLAY_STATE.ACTIVE,
				frameCounter: 1,
				score: 0,
				lines: 0,
				level: 18,
				autoRepeatX: 16,
				nextPieceOrientation: 10, // O
				tetriminoOrientation: 2, // T down
				tetriminoX: 5,
				tetriminoY: 4,
				completedRowXClear: 0,
				completedRows: [0, 0, 0, 0],
				heldButtons: 0,
				field: Array(200).fill(0),
				...memoryOverrides,
			},
		};
	}

	it('packs and unpacks completedRows across single, split-double, triple, tetris, and empty cases', () => {
		const cases = [
			[0, 0, 0, 0],
			[18, 0, 0, 0],
			[14, 0, 16, 0],
			[12, 13, 0, 15],
			[16, 17, 18, 19],
		];

		for (const input of cases) {
			const { baseRow, extraMask } = encodeCompletedRows(input);
			const decoded = decodeCompletedRows(baseRow, extraMask);
			const expectedRows = new Set(input.filter(Boolean));
			const actualRows = new Set(decoded.filter(Boolean));
			expect(actualRows).toEqual(expectedRows);
		}
	});

	it('deduplicates V5 frames while ignoring ctime and frameCounter', () => {
		const a = makeV5Pojo({ ctime: 1000, memory: { frameCounter: 1 } });
		const b = makeV5Pojo({ ctime: 1016, memory: { frameCounter: 2 } });
		expect(isSameV5Frame(a, b)).toBe(true);

		const changedBtn = makeV5Pojo({
			ctime: 1033,
			memory: { frameCounter: 3, heldButtons: 0x01 },
		});
		expect(isSameV5Frame(a, changedBtn)).toBe(false);

		const changedReady = makeV5Pojo({
			ctime: 1033,
			memory: { frameCounter: 3, is_ready: true },
		});
		expect(isSameV5Frame(a, changedReady)).toBe(false);

		const changedPos = makeV5Pojo({
			ctime: 1033,
			memory: { frameCounter: 3, tetriminoX: 6 },
		});
		expect(isSameV5Frame(a, changedPos)).toBe(false);

		const changedStack = makeV5Pojo({
			ctime: 1033,
			memory: {
				frameCounter: 3,
				field: Array.from({ length: 200 }, (_, i) => (i === 199 ? 1 : 0)),
			},
		});
		expect(isSameV5Frame(a, changedStack)).toBe(false);
	});

	it('projects encoded V5 frames with clear animation, spawn DAS, and running piece counts', () => {
		const projector = new MemoryFrameProjector();
		const bottomRowStack = Array(200).fill(0);
		bottomRowStack.fill(1, 190, 200);

		const roundTrip = pojo =>
			projector.project(BinaryFrame.parse(BinaryFrame.encode(pojo)));

		// 1. Spawn T piece with DAS 14
		const f1 = roundTrip(
			makeV5Pojo({
				gameid: 1,
				memory: {
					playState: PLAY_STATE.SPAWN,
					autoRepeatX: 14,
					tetriminoOrientation: 2, // T
					tetriminoX: 5,
					tetriminoY: 0,
				},
			})
		);
		expect(f1.cur_piece_das).toBe(14);
		expect(f1.T).toBe(0);

		// 2. Active T piece -> counts 1 T
		const f2 = roundTrip(
			makeV5Pojo({
				gameid: 1,
				memory: {
					playState: PLAY_STATE.ACTIVE,
					autoRepeatX: 10,
					tetriminoOrientation: 2, // T
					tetriminoX: 5,
					tetriminoY: 4,
				},
			})
		);
		expect(f2.T).toBe(1);
		expect(f2.cur_piece_das).toBe(14);

		// 3. Pause and unpause while ACTIVE -> must NOT double-count T
		const f3Pause = roundTrip(
			makeV5Pojo({
				gameid: 1,
				memory: {
					gameModeState: GAME_MODE_STATE.PAUSE,
					playState: PLAY_STATE.ACTIVE,
					tetriminoOrientation: 2,
					tetriminoX: 5,
					tetriminoY: 4,
				},
			})
		);
		expect(f3Pause.score).toBeNull();
		expect(f3Pause.T).toBe(1);

		const f4Unpause = roundTrip(
			makeV5Pojo({
				gameid: 1,
				memory: {
					gameModeState: GAME_MODE_STATE.PLAYING,
					playState: PLAY_STATE.ACTIVE,
					tetriminoOrientation: 2,
					tetriminoX: 5,
					tetriminoY: 4,
				},
			})
		);
		expect(f4Unpause.T).toBe(1);

		// 4. Lock -> CheckRows -> ClearAnimation on row 19
		roundTrip(
			makeV5Pojo({
				gameid: 1,
				memory: {
					playState: PLAY_STATE.LOCK,
					tetriminoOrientation: 0x13,
					tetriminoX: 255,
					tetriminoY: 255,
					field: bottomRowStack,
				},
			})
		);

		const fCheck = roundTrip(
			makeV5Pojo({
				gameid: 1,
				memory: {
					playState: PLAY_STATE.CHECK_ROWS,
					tetriminoOrientation: 0x13,
					tetriminoX: 255,
					tetriminoY: 255,
					field: Array(200).fill(0),
				},
			})
		);
		expect(fCheck.field.slice(190, 200)).toEqual(Array(10).fill(1));

		const fClear = roundTrip(
			makeV5Pojo({
				gameid: 1,
				memory: {
					playState: PLAY_STATE.CLEAR_ANIMATION,
					tetriminoOrientation: 0x13,
					tetriminoX: 255,
					tetriminoY: 255,
					completedRowXClear: 1,
					completedRows: [19, 0, 0, 0],
					field: Array(200).fill(0),
				},
			})
		);
		expect(fClear.field.slice(190, 200)).toEqual([
			1, 1, 1, 0, 0, 0, 0, 1, 1, 1,
		]);

		// 5. New gameid resets piece counts
		const fNewGame = roundTrip(
			makeV5Pojo({
				gameid: 2,
				memory: {
					playState: PLAY_STATE.ACTIVE,
					tetriminoOrientation: 18, // I
					tetriminoX: 5,
					tetriminoY: 2,
				},
			})
		);
		expect(fNewGame.T).toBe(0);
		expect(fNewGame.I).toBe(1);
	});

	it('processes encoded V5 frames cleanly in server Game.js including scores >= 1.6M', () => {
		const game = new Game({ id: 1, login: 'v5user', send: jest.fn() }, {});
		game.save_frame = false;
		game.recordGame = jest.fn(async () => {});

		const sendV5 = overrides =>
			game.setFrame(BinaryFrame.encode(makeV5Pojo(overrides)));

		// Piece 1 (T) spawn -> active
		sendV5({
			ctime: 100,
			memory: {
				playState: PLAY_STATE.SPAWN,
				autoRepeatX: 12,
				score: 1700000,
				lines: 100,
				level: 18,
				tetriminoOrientation: 2, // T
				nextPieceOrientation: 18, // I
			},
		});
		sendV5({
			ctime: 116,
			memory: {
				playState: PLAY_STATE.ACTIVE,
				autoRepeatX: 12,
				score: 1700000,
				lines: 100,
				level: 18,
				tetriminoOrientation: 2, // T
				nextPieceOrientation: 18, // I
			},
		});

		// Piece 2 (I) spawn -> active, with tetris score > 1.6M
		sendV5({
			ctime: 200,
			memory: {
				playState: PLAY_STATE.SPAWN,
				autoRepeatX: 16,
				score: 1722800,
				lines: 104,
				level: 18,
				tetriminoOrientation: 18, // I
				nextPieceOrientation: 10, // O
			},
		});
		sendV5({
			ctime: 216,
			memory: {
				playState: PLAY_STATE.ACTIVE,
				autoRepeatX: 16,
				score: 1722800,
				lines: 104,
				level: 18,
				tetriminoOrientation: 18, // I
				nextPieceOrientation: 10, // O
			},
		});

		// Curtain top-out using raw $4F curtain tiles ends game and produces report
		const curtainField = mapPlayfieldTiles(new Uint8Array(200).fill(0x4f));
		expect(curtainField).toEqual(new Uint8Array(200).fill(1));
		sendV5({
			ctime: 300,
			memory: {
				playState: PLAY_STATE.CURTAIN,
				score: 1722800,
				lines: 104,
				level: 18,
				tetriminoOrientation: 0x13,
				field: Array.from(curtainField),
			},
		});

		expect(game.over).toBe(true);
		const report = game.getReport();
		expect(report.score).toBe(1722800);
		expect(report.lines).toBe(104);
		expect(report.clears).toBe('4');
		expect(report.pieces).toBe('TI');
		expect(report.das_avg).toBe(14);
	});

	it('resets MemoryFrameProjector when ctime jumps backwards even with the same gameid', () => {
		const projector = new MemoryFrameProjector();

		// Player A on gameid=1 spawns with DAS=8, places a T, locks a row
		projector.project(
			BinaryFrame.parse(
				BinaryFrame.encode(
					makeV5Pojo({
						gameid: 1,
						ctime: 1000,
						memory: {
							playState: PLAY_STATE.SPAWN,
							autoRepeatX: 8,
							tetriminoOrientation: 2,
						},
					})
				)
			)
		);
		const playerAFrame = projector.project(
			BinaryFrame.parse(
				BinaryFrame.encode(
					makeV5Pojo({
						gameid: 1,
						ctime: 1016,
						memory: {
							playState: PLAY_STATE.ACTIVE,
							autoRepeatX: 8,
							tetriminoOrientation: 2,
						},
					})
				)
			)
		);
		expect(playerAFrame.T).toBe(1);
		expect(playerAFrame.cur_piece_das).toBe(8);

		projector.project(
			BinaryFrame.parse(
				BinaryFrame.encode(
					makeV5Pojo({
						gameid: 1,
						ctime: 1032,
						memory: {
							playState: PLAY_STATE.LOCK,
							tetriminoOrientation: 0x13,
							field: Array(200).fill(2),
						},
					})
				)
			)
		);
		expect(projector.previousPieceLockField).not.toBeNull();

		// Player B takes same seat with gameid=1 and ctime=50 (< 1032): projector must reset
		const playerBFrame = projector.project(
			BinaryFrame.parse(
				BinaryFrame.encode(
					makeV5Pojo({
						gameid: 1,
						ctime: 50,
						memory: {
							playState: PLAY_STATE.ACTIVE,
							autoRepeatX: 12,
							tetriminoOrientation: 18, // I
						},
					})
				)
			)
		);
		expect(playerBFrame.T).toBe(0);
		expect(playerBFrame.I).toBe(1);
		expect(playerBFrame.cur_piece_das).toBe(16);
		expect(projector.previousPieceLockField).toBeNull();
	});

	it('tracks 75-byte V5 packets in EDGameTracker without statsByType', () => {
		const tracker = new EDGameTracker();
		const mkV5Bytes = (opts = {}) => {
			const buf = new Uint8Array(75);
			buf[0] = ((opts.gameStart ?? 0) << 4) | GAME_MODE.PLAY;
			buf[1] =
				((opts.gameModeState ?? GAME_MODE_STATE.PLAYING) << 4) |
				(opts.playState ?? PLAY_STATE.ACTIVE);
			buf[2] = opts.flags ?? 0;
			buf[8] = opts.lines ?? 0;
			buf[10] = 18;
			buf[11] = opts.score ?? 0;
			buf[15] = 10;
			buf[16] = 2;
			buf[19] = (opts.frameCounter ?? 1) & 0xff;
			buf[22] = opts.heldButtons ?? 0;
			buf[73] = 0x55;
			buf[74] = 0xaa;
			return buf;
		};

		const events = [];
		tracker.addEventListener('frame', e => events.push(e.detail));

		// Start in init state then stale score -> ignored -> clean score 0 starts gameid 1
		tracker.processFrame(
			mkV5Bytes({
				gameModeState: GAME_MODE_STATE.INIT_STATE,
				frameCounter: 1,
			})
		);
		tracker.processFrame(mkV5Bytes({ score: 40, frameCounter: 2 }));
		tracker.processFrame(
			mkV5Bytes({
				score: 0,
				flags: 0b111,
				heldButtons: 0x08,
				frameCounter: 3,
			})
		);

		expect(events[0]).toBeNull();
		expect(events[1]).toBeNull();
		expect(events[2].gameid).toBe(1);
		expect(events[2].version).toBe(5);
		expect(events[2].memory.heldButtons).toBe(0x08);
		expect(events[2].memory.is_pal).toBe(true);
		expect(events[2].memory.is_invisible).toBe(true);
		expect(events[2].memory.no_next_piece).toBe(true);

		// B-Type / non-zero starting lines starts cleanly while stale GAME_OVER (score=0) is rejected
		const bTypeTracker = new EDGameTracker();
		const bTypeEvents = [];
		bTypeTracker.addEventListener('frame', e => bTypeEvents.push(e.detail));

		bTypeTracker.processFrame(
			mkV5Bytes({
				gameModeState: GAME_MODE_STATE.INIT_STATE,
				frameCounter: 10,
			})
		);
		bTypeTracker.processFrame(
			mkV5Bytes({
				gameModeState: GAME_MODE_STATE.GAME_OVER,
				lines: 0,
				score: 0,
				frameCounter: 11,
			})
		);
		bTypeTracker.processFrame(
			mkV5Bytes({
				gameModeState: GAME_MODE_STATE.PLAYING,
				lines: 0x25, // BCD 25
				score: 0,
				frameCounter: 12,
			})
		);

		expect(bTypeEvents[0]).toBeNull();
		expect(bTypeEvents[1]).toBeNull();
		expect(bTypeEvents[2].gameid).toBe(1);
		expect(bTypeEvents[2].lines).toBe(25);
	});

	it('projects dimmed stack, bright active piece, and clear animation in InvisibleV5Projector and InvisibleMixin', () => {
		const lockedStack = Array(200).fill(0);
		lockedStack.fill(1, 190, 200);

		const received = [];
		const fakePlayer = {
			setFrame(frame) {
				received.push(frame);
			},
		};
		InvisibleMixin(fakePlayer);

		// Active O-piece at (5, 2): cells (4,2), (5,2), (4,3), (5,3)
		const activeFrame = makeV5Pojo({
			gameid: 7,
			memory: {
				playState: PLAY_STATE.ACTIVE,
				tetriminoOrientation: 10, // O (color 1)
				tetriminoX: 5,
				tetriminoY: 2,
				field: lockedStack,
			},
		});
		fakePlayer.setFrame(activeFrame);

		// Delivered immediately (no 3-frame OCR buffer delay)
		expect(received).toHaveLength(1);
		// Locked bottom row dimmed (1 + 3 = 4)
		expect(received[0].field[190]).toBe(4);
		// Active piece bright (1)
		expect(received[0].field[2 * 10 + 4]).toBe(1);
		expect(received[0].field[3 * 10 + 5]).toBe(1);

		// Lock -> Clear animation on row 19
		const lockFrame = makeV5Pojo({
			gameid: 7,
			memory: {
				playState: PLAY_STATE.LOCK,
				tetriminoOrientation: 10,
				tetriminoX: 5,
				tetriminoY: 17,
				field: lockedStack,
			},
		});
		const clearFrame = makeV5Pojo({
			gameid: 7,
			memory: {
				playState: PLAY_STATE.CLEAR_ANIMATION,
				completedRowXClear: 1,
				completedRows: [19, 0, 0, 0],
				field: Array(200).fill(0),
			},
		});
		fakePlayer.setFrame(lockFrame);
		fakePlayer.setFrame(clearFrame);

		expect(received[2].field.slice(190, 200)).toEqual([
			4, 4, 4, 0, 0, 0, 0, 4, 4, 4,
		]);

		const direct = new InvisibleV5Projector();
		expect(direct.projectField(activeFrame)[190]).toBe(4);

		// Backwards ctime jump with the same gameid must clear previousLockField
		direct.projectField(makeV5Pojo({ ...lockFrame, ctime: 2000 }));
		expect(direct.previousLockField).not.toBeNull();
		direct.projectField(makeV5Pojo({ ...activeFrame, ctime: 100 }));
		expect(direct.previousLockField).toBeNull();
	});

	it('does not embed phantom piece during GAME_OVER wipe and ends server Game.js on V5 CURTAIN without 200 blocks', () => {
		// Reproduces handlegameover.asm: playState=ACTIVE, gameModeState=GAME_OVER, wiped empty field
		const wipeMem = {
			gameMode: GAME_MODE.PLAY,
			gameModeState: GAME_MODE_STATE.GAME_OVER,
			playState: PLAY_STATE.ACTIVE,
			tetriminoOrientation: 2, // T down
			tetriminoX: 5,
			tetriminoY: 0,
			field: Array(200).fill(0),
		};

		expect(projectMemoryFieldStateless(wipeMem)).toEqual(Array(200).fill(0));

		const projector = new MemoryFrameProjector();
		expect(
			projector.project(makeV5Pojo({ ctime: 100, memory: wipeMem })).field
		).toEqual(Array(200).fill(0));

		const invisibleProjector = new InvisibleV5Projector();
		expect(
			invisibleProjector.projectField(
				makeV5Pojo({ ctime: 100, memory: wipeMem })
			)
		).toEqual(Array(200).fill(0));

		const tracker = new EDGameTracker();
		const emitted = [];
		tracker.addEventListener('frame', e => emitted.push(e.detail));
		tracker.processFrame(
			makeMemState({
				...wipeMem,
				frameCounter: 1,
				T: 1,
				J: 0,
				Z: 0,
				O: 0,
				S: 0,
				L: 0,
				I: 0,
			})
		);
		expect(Array.from(emitted[0].field)).toEqual(Array(200).fill(0));

		// Server Game.js ends cleanly on V5 CURTAIN even before curtain fills 200 blocks (qualFlag=0)
		const serverGame = new Game(
			{ id: 1, login: 'v5user', send: jest.fn() },
			{}
		);
		serverGame.save_frame = false;
		serverGame.recordGame = jest.fn(async () => {});

		serverGame.setFrame(
			BinaryFrame.encode(
				makeV5Pojo({
					ctime: 100,
					memory: {
						playState: PLAY_STATE.ACTIVE,
						tetriminoOrientation: 2,
					},
				})
			)
		);
		expect(serverGame.over).toBe(false);

		serverGame.setFrame(
			BinaryFrame.encode(
				makeV5Pojo({
					ctime: 116,
					memory: {
						gameModeState: GAME_MODE_STATE.GAME_OVER,
						playState: PLAY_STATE.CURTAIN,
						tetriminoOrientation: 0x13,
						field: Array(200).fill(0),
					},
				})
			)
		);
		expect(serverGame.over).toBe(true);
	});

	it('triggers view Player setReady on V5 is_ready edge transitions without clobbering initial state', async () => {
		const hadLocation = Object.prototype.hasOwnProperty.call(
			globalThis,
			'location'
		);
		const hadDocument = Object.prototype.hasOwnProperty.call(
			globalThis,
			'document'
		);
		const hadAudioContext = Object.prototype.hasOwnProperty.call(
			globalThis,
			'AudioContext'
		);
		const prevLocation = globalThis.location;
		const prevDocument = globalThis.document;
		const prevAudioContext = globalThis.AudioContext;
		if (!hadLocation) {
			globalThis.location = 'http://localhost/';
		}
		if (!hadDocument) {
			globalThis.document = {
				createElement: () => ({
					style: {},
					classList: { add() {}, remove() {} },
				}),
			};
		}
		if (!hadAudioContext) {
			globalThis.AudioContext = class {};
		}

		let Player;
		try {
			({ default: Player } = await import('../public/views/Player.js'));
		} finally {
			if (!hadLocation) {
				delete globalThis.location;
			} else {
				globalThis.location = prevLocation;
			}
			if (!hadDocument) {
				delete globalThis.document;
			} else {
				globalThis.document = prevDocument;
			}
			if (!hadAudioContext) {
				delete globalThis.AudioContext;
			} else {
				globalThis.AudioContext = prevAudioContext;
			}
		}

		const readyCalls = [];
		const fakeViewPlayer = {
			game: { setFrame: jest.fn() },
			_last_v5_ready: null,
			_gameReset: jest.fn(),
			_resetFrameBuffer: jest.fn(),
			setPeerId: jest.fn(),
			_hideCurtain: jest.fn(),
			setReady: jest.fn(ready => readyCalls.push(ready)),
		};

		// Initial not-ready V5 frame must not call setReady(false)
		Player.prototype._setFrameOuter.call(fakeViewPlayer, {
			version: 5,
			memory: { is_ready: false },
		});
		expect(readyCalls).toEqual([]);

		// Select toggled -> READY shown; repeated true frames do not re-trigger
		Player.prototype._setFrameOuter.call(fakeViewPlayer, {
			version: 5,
			memory: { is_ready: true },
		});
		Player.prototype._setFrameOuter.call(fakeViewPlayer, {
			version: 5,
			memory: { is_ready: true },
		});
		expect(readyCalls).toEqual([true]);

		// Leaving ready state hides READY overlay
		Player.prototype._setFrameOuter.call(fakeViewPlayer, {
			version: 5,
			memory: { is_ready: false },
		});
		expect(readyCalls).toEqual([true, false]);

		// Player reset clears _last_v5_ready so next player starting ready re-triggers
		Player.prototype._playerReset.call(fakeViewPlayer);
		expect(fakeViewPlayer._last_v5_ready).toBeNull();
		Player.prototype._setFrameOuter.call(fakeViewPlayer, {
			version: 5,
			memory: { is_ready: true },
		});
		expect(readyCalls).toEqual([true, false, true]);
	});
});

describe('V5 post-clear row collapse', () => {
	function makeV5Pojo(overrides = {}) {
		return {
			version: 5,
			subtype: 0,
			player_num: overrides.player_num ?? 0,
			gameid: overrides.gameid ?? 1,
			ctime: overrides.ctime ?? 1000,
			memory: {
				is_pal: false,
				is_invisible: false,
				no_next_piece: false,
				is_ready: false,
				gameMode: GAME_MODE.PLAY,
				gameModeState: GAME_MODE_STATE.PLAYING,
				playState: PLAY_STATE.ACTIVE,
				frameCounter: 1,
				score: 0,
				lines: 0,
				level: 18,
				autoRepeatX: 16,
				nextPieceOrientation: 10,
				tetriminoOrientation: 2,
				tetriminoX: 5,
				tetriminoY: 4,
				completedRowXClear: 0,
				completedRows: [0, 0, 0, 0],
				heldButtons: 0,
				field: Array(200).fill(0),
				...overrides.memory,
			},
		};
	}

	function makeBoard() {
		const field = Array(200).fill(0);
		// Row 16: single block above clear
		field[16 * 10 + 2] = 2;
		// Row 17: full (cleared)
		field.fill(1, 17 * 10, 18 * 10);
		// Row 18: partial survivor between cleared rows
		field[18 * 10 + 4] = 3;
		// Row 19: full (cleared)
		field.fill(2, 19 * 10, 20 * 10);
		return field;
	}

	function makeCollapsedBoard(offset = 0) {
		const expected = Array(200).fill(0);
		expected[18 * 10 + 2] = 2 + offset;
		expected[19 * 10 + 4] = 3 + offset;
		return expected;
	}

	it('collapses single and non-contiguous cleared rows and preserves cell values', () => {
		const field = makeBoard();
		const collapsed = collapseClearedRows(field, [17, 19, 0, 0]);
		expect(collapsed).toEqual(makeCollapsedBoard());
		// Does not mutate input field
		expect(field[17 * 10]).toBe(1);

		// Preserves dimmed invisible block values (4..6)
		const dimmed = field.map(cell => (cell ? cell + 3 : 0));
		expect(collapseClearedRows(dimmed, [17, 19, 0, 0])).toEqual(
			makeCollapsedBoard(3)
		);

		// Returns null for empty / sentinel completedRows
		expect(collapseClearedRows(field, [0, 0, 0, 0])).toBeNull();
		expect(collapseClearedRows(field, null)).toBeNull();
	});

	it('clamps applyClearAnimation clearX to avoid clearing adjacent rows', () => {
		const field = Array(200).fill(1);
		applyClearAnimation(field, 5, [18, 0, 0, 0]);
		expect(field.slice(18 * 10, 19 * 10)).toEqual(Array(10).fill(0));
		expect(field.slice(17 * 10, 18 * 10)).toEqual(Array(10).fill(1));
		expect(field.slice(19 * 10, 20 * 10)).toEqual(Array(10).fill(1));

		const untouched = Array(200).fill(1);
		applyClearAnimation(untouched, -1, [18, 0, 0, 0]);
		expect(untouched.slice(18 * 10, 19 * 10)).toEqual(Array(10).fill(1));
	});

	it('holds collapsed board across playStates 5..8 in MemoryFrameProjector, InvisibleV5Projector, and EDGameTracker', () => {
		const preClear = makeBoard();
		const halfDropped = Array(200).fill(0);
		halfDropped[16 * 10 + 2] = 2;
		halfDropped[18 * 10 + 2] = 2;
		halfDropped[19 * 10 + 4] = 3;
		const collapsed = makeCollapsedBoard();
		const collapsedDimmed = makeCollapsedBoard(3);
		const completedRows = [17, 19, 0, 0];

		const memSeq = [
			{
				playState: PLAY_STATE.LOCK,
				tetriminoOrientation: 0x13,
				tetriminoX: 255,
				tetriminoY: 255,
				field: preClear,
			},
			{
				playState: PLAY_STATE.CHECK_ROWS,
				tetriminoOrientation: 0x13,
				tetriminoX: 255,
				tetriminoY: 255,
				field: preClear,
			},
			...[0, 1, 2, 3, 4].map(completedRowXClear => ({
				playState: PLAY_STATE.CLEAR_ANIMATION,
				tetriminoOrientation: 0x13,
				tetriminoX: 255,
				tetriminoY: 255,
				completedRowXClear,
				completedRows,
				field: preClear,
			})),
			{
				playState: PLAY_STATE.B_TYPE_CHECK,
				tetriminoOrientation: 0x13,
				tetriminoX: 255,
				tetriminoY: 255,
				completedRowXClear: 4,
				completedRows,
				field: preClear,
			},
			{
				playState: PLAY_STATE.GARBAGE,
				tetriminoOrientation: 0x13,
				tetriminoX: 255,
				tetriminoY: 255,
				completedRowXClear: 4,
				completedRows,
				field: preClear,
			},
			{
				playState: PLAY_STATE.SPAWN,
				tetriminoOrientation: 0x13,
				tetriminoX: 255,
				tetriminoY: 255,
				completedRowXClear: 4,
				completedRows,
				field: preClear,
			},
			{
				playState: PLAY_STATE.SPAWN,
				tetriminoOrientation: 0x13,
				tetriminoX: 255,
				tetriminoY: 255,
				completedRowXClear: 4,
				completedRows,
				field: halfDropped,
			},
			{
				playState: PLAY_STATE.ACTIVE,
				tetriminoOrientation: 10, // O (color 1)
				tetriminoX: 5,
				tetriminoY: 0,
				completedRowXClear: 5,
				completedRows,
				field: collapsed,
			},
		];

		const projector = new MemoryFrameProjector();
		const invisibleProjector = new InvisibleV5Projector();
		const tracker = new EDGameTracker();

		const projOut = [];
		const invOut = [];
		const trackOut = [];
		tracker.addEventListener('frame', e => {
			if (e.detail) trackOut.push(e.detail);
		});

		memSeq.forEach((overrides, idx) => {
			const frame = makeV5Pojo({
				gameid: 1,
				ctime: 1000 + idx * 16,
				memory: {
					frameCounter: idx + 1,
					...overrides,
				},
			});
			projOut.push(projector.project(frame));
			invOut.push(invisibleProjector.projectField(frame));
			tracker.processFrame(
				makeMemState({
					frameCounter: idx + 1,
					...overrides,
					field: Uint8Array.from(overrides.field),
				})
			);
		});

		// clrX=4 (index 6) leaves both cleared rows completely empty
		expect(projOut[6].field.slice(17 * 10, 18 * 10)).toEqual(Array(10).fill(0));
		expect(projOut[6].field.slice(19 * 10, 20 * 10)).toEqual(Array(10).fill(0));
		expect(invOut[6].slice(17 * 10, 18 * 10)).toEqual(Array(10).fill(0));
		expect(trackOut[6].field.slice(17 * 10, 18 * 10)).toEqual(
			Array(10).fill(0)
		);

		// B_TYPE_CHECK (7), GARBAGE (8), SPAWN stale (9), SPAWN half-dropped (10)
		for (const idx of [7, 8, 9, 10]) {
			expect(projOut[idx].field).toEqual(collapsed);
			expect(invOut[idx]).toEqual(collapsedDimmed);
			expect(trackOut[idx].field).toEqual(collapsed);
		}

		// ACTIVE (11) clears postClearField and embeds active piece on mem.field
		expect(projector.postClearField).toBeNull();
		expect(invisibleProjector.postClearField).toBeNull();
		expect(tracker.postClearField).toBeNull();
		expect(projOut[11].field[0 * 10 + 4]).toBe(1);
		expect(projOut[11].field[18 * 10 + 2]).toBe(2);
		expect(invOut[11][0 * 10 + 4]).toBe(1);
		expect(invOut[11][18 * 10 + 2]).toBe(5);
		expect(trackOut[11].field[0 * 10 + 4]).toBe(1);
		expect(trackOut[11].field[18 * 10 + 2]).toBe(2);
	});

	it('leaves non-clear locks unaffected with postClearField remaining null', () => {
		const stack = Array(200).fill(0);
		stack[19 * 10 + 0] = 1;

		const projector = new MemoryFrameProjector();
		const invisibleProjector = new InvisibleV5Projector();
		const tracker = new EDGameTracker();
		const trackOut = [];
		tracker.addEventListener('frame', e => {
			if (e.detail) trackOut.push(e.detail);
		});

		const seq = [
			PLAY_STATE.LOCK,
			PLAY_STATE.CHECK_ROWS,
			PLAY_STATE.UPDATE_SCORE,
			PLAY_STATE.B_TYPE_CHECK,
			PLAY_STATE.GARBAGE,
			PLAY_STATE.SPAWN,
			PLAY_STATE.ACTIVE,
		];

		seq.forEach((playState, idx) => {
			const frame = makeV5Pojo({
				gameid: 1,
				ctime: 1000 + idx * 16,
				memory: {
					playState,
					tetriminoOrientation: 0x13,
					tetriminoX: 255,
					tetriminoY: 255,
					field: stack,
				},
			});
			const p = projector.project(frame);
			const inv = invisibleProjector.projectField(frame);
			tracker.processFrame(
				makeMemState({
					playState,
					tetriminoOrientation: 0x13,
					tetriminoX: 255,
					tetriminoY: 255,
					frameCounter: idx + 1,
					field: Uint8Array.from(stack),
				})
			);
			expect(projector.postClearField).toBeNull();
			expect(invisibleProjector.postClearField).toBeNull();
			expect(tracker.postClearField).toBeNull();
			expect(p.field[19 * 10 + 0]).toBe(1);
			expect(inv[19 * 10 + 0]).toBe(4);
			expect(trackOut[idx].field[19 * 10 + 0]).toBe(1);
		});
	});
});
