import BinaryFrame from '../public/js/BinaryFrame.js';
import {
	GAME_MODE,
	GAME_MODE_STATE,
	PLAY_STATE,
} from '../public/js/MemoryFrame.js';

describe('BinaryFrame', () => {
	describe('encode and parse', () => {
		it('should correctly round-trip a basic frame for version 4', () => {
			const original = {
				game_type: BinaryFrame.GAME_TYPE.CLASSIC,
				player_num: 31, // Up to 5 bits map to 31
				gameid: 12345,
				ctime: Math.floor(Date.now() / 1000) & 0xfffffff, // 28 bits max
				lines: 2 ** 13 - 2, // -1 is the null value, -2 is the max value
				level: 2 ** 8 - 2,
				score: 2 ** 26 - 2,
				instant_das: 16, // 16 is max das value
				preview: 'T',
				cur_piece_das: 16, // 16 is max das value
				cur_piece: 'J',
				T: 2 ** 10 - 2,
				J: 2 ** 10 - 2,
				Z: 2 ** 10 - 2,
				O: 2 ** 10 - 2,
				S: 2 ** 10 - 2,
				L: 2 ** 10 - 2,
				I: 2 ** 10 - 2,
				field: Array.from({ length: 200 }, (_, i) => i % 3), // some non-zeros
			};

			const buffer = BinaryFrame.encode(original);

			// Version 4 size is 74
			expect(buffer.length).toBe(74);

			const parsed = BinaryFrame.parse(buffer);

			expect(parsed.version).toBe(4);
			expect(parsed.game_type).toBe(original.game_type);
			expect(parsed.player_num).toBe(original.player_num);
			expect(parsed.gameid).toBe(original.gameid);
			expect(parsed.ctime).toBe(original.ctime);
			expect(parsed.lines).toBe(original.lines);
			expect(parsed.level).toBe(original.level);
			expect(parsed.score).toBe(original.score);
			expect(parsed.instant_das).toBe(original.instant_das);
			expect(parsed.preview).toBe(original.preview);
			expect(parsed.cur_piece_das).toBe(original.cur_piece_das);
			expect(parsed.cur_piece).toBe(original.cur_piece);

			// Piece distributions
			expect(parsed.T).toBe(original.T);
			expect(parsed.J).toBe(original.J);
			expect(parsed.Z).toBe(original.Z);
			expect(parsed.O).toBe(original.O);
			expect(parsed.S).toBe(original.S);
			expect(parsed.L).toBe(original.L);
			expect(parsed.I).toBe(original.I);

			// Compare arrays via jest deep equality
			expect(parsed.field).toEqual(original.field);
		});

		it('should correctly round-trip a minimal frame for version 4', () => {
			const original = {
				game_type: BinaryFrame.GAME_TYPE.MINIMAL,
				player_num: 31,
				gameid: 12345,
				ctime: Math.floor(Date.now() / 1000) & 0xfffffff,
				lines: 2 ** 13 - 2,
				level: 2 ** 8 - 2,
				score: 2 ** 26 - 2,
				instant_das: 16,
				preview: 'T',
				field: Array.from({ length: 200 }, (_, i) => i % 3),
			};

			const buffer = BinaryFrame.encode(original);

			// Version 4 minimal size is 64
			expect(buffer.length).toBe(64);

			const parsed = BinaryFrame.parse(buffer);

			expect(parsed.version).toBe(4);
			expect(parsed.game_type).toBe(original.game_type);
			expect(parsed.player_num).toBe(original.player_num);
			expect(parsed.gameid).toBe(original.gameid);
			expect(parsed.ctime).toBe(original.ctime);
			expect(parsed.lines).toBe(original.lines);
			expect(parsed.level).toBe(original.level);
			expect(parsed.score).toBe(original.score);
			expect(parsed.instant_das).toBe(original.instant_das);
			expect(parsed.preview).toBe(original.preview);

			// Not encoded fields should be undefined
			expect(parsed.cur_piece_das).toBeUndefined();
			expect(parsed.cur_piece).toBeUndefined();
			expect(parsed.T).toBeUndefined();
			expect(parsed.J).toBeUndefined();
			expect(parsed.Z).toBeUndefined();
			expect(parsed.O).toBeUndefined();
			expect(parsed.S).toBeUndefined();
			expect(parsed.L).toBeUndefined();
			expect(parsed.I).toBeUndefined();

			expect(parsed.field).toEqual(original.field);
		});

		it('should correctly round-trip a das trainer frame for version 4', () => {
			const original = {
				game_type: BinaryFrame.GAME_TYPE.DAS_TRAINER,
				player_num: 31,
				gameid: 12345,
				ctime: Math.floor(Date.now() / 1000) & 0xfffffff,
				lines: 2 ** 13 - 2,
				level: 2 ** 8 - 2,
				score: 2 ** 26 - 2,
				instant_das: 16,
				preview: 'T',
				cur_piece_das: 16,
				cur_piece: 'J',
				field: Array.from({ length: 200 }, (_, i) => i % 3),
			};

			const buffer = BinaryFrame.encode(original);

			// Version 4 das trainer size is 65
			expect(buffer.length).toBe(65);

			const parsed = BinaryFrame.parse(buffer);

			expect(parsed.version).toBe(4);
			expect(parsed.game_type).toBe(original.game_type);
			expect(parsed.player_num).toBe(original.player_num);
			expect(parsed.gameid).toBe(original.gameid);
			expect(parsed.ctime).toBe(original.ctime);
			expect(parsed.lines).toBe(original.lines);
			expect(parsed.level).toBe(original.level);
			expect(parsed.score).toBe(original.score);
			expect(parsed.instant_das).toBe(original.instant_das);
			expect(parsed.preview).toBe(original.preview);
			expect(parsed.cur_piece_das).toBe(original.cur_piece_das);
			expect(parsed.cur_piece).toBe(original.cur_piece);

			// Piece distributions should be undefined
			expect(parsed.T).toBeUndefined();
			expect(parsed.J).toBeUndefined();
			expect(parsed.Z).toBeUndefined();
			expect(parsed.O).toBeUndefined();
			expect(parsed.S).toBeUndefined();
			expect(parsed.L).toBeUndefined();
			expect(parsed.I).toBeUndefined();

			expect(parsed.field).toEqual(original.field);
		});

		it('should handle nullable fields correctly', () => {
			const originalWithNulls = {
				game_type: BinaryFrame.GAME_TYPE.CLASSIC,
				player_num: 0,
				gameid: 54321,
				ctime: 1234567,
				lines: null,
				level: null,
				score: null,
				instant_das: null,
				preview: null,
				cur_piece_das: null,
				cur_piece: null,
				T: null,
				J: null,
				Z: null,
				O: null,
				S: null,
				L: null,
				I: null,
				field: Array(200).fill(0),
			};

			const buffer = BinaryFrame.encode(originalWithNulls);
			const parsed = BinaryFrame.parse(buffer);

			expect(parsed.score).toBeNull();
			expect(parsed.lines).toBeNull();
			expect(parsed.level).toBeNull();
			expect(parsed.instant_das).toBeNull();
			expect(parsed.preview).toBeNull();
			expect(parsed.cur_piece_das).toBeNull();
			expect(parsed.cur_piece).toBeNull();
			expect(parsed.T).toBeNull();
			expect(parsed.J).toBeNull();
			expect(parsed.Z).toBeNull();
			expect(parsed.O).toBeNull();
			expect(parsed.S).toBeNull();
			expect(parsed.L).toBeNull();
			expect(parsed.I).toBeNull();
		});

		it('should extract ctime without parsing the whole structure', () => {
			const ctime = 9876543;
			const original = {
				game_type: BinaryFrame.GAME_TYPE.CLASSIC,
				gameid: 1111,
				ctime, // test target
				lines: 10,
				level: 1,
				score: 1000,
				instant_das: 1,
				preview: 'Z',
				cur_piece_das: 1,
				cur_piece: 'O',
				T: 1,
				J: 1,
				Z: 1,
				O: 1,
				S: 1,
				L: 1,
				I: 1,
				field: Array(200).fill(0),
			};

			const buffer = BinaryFrame.encode(original);

			// extract ctime directly from the static method
			const extractedCTime = BinaryFrame.getCTime(buffer);

			expect(extractedCTime).toBe(ctime);
		});

		it('should throw an error for unsupported format versions', () => {
			const buffer = new Uint8Array(200);
			// fake version 7 (0b111 << 5)
			buffer[0] = 7 << 5;

			expect(() => {
				BinaryFrame.parse(buffer);
			}).toThrow(/Invalid Frame: Version not supported/);
		});

		it('should throw an error for buffers that are too long', () => {
			// Version 3 max is 73. So let's make it 80
			const buffer = new Uint8Array(80);
			// set valid version 3
			buffer[0] = 3 << 5;

			expect(() => {
				BinaryFrame.parse(buffer);
			}).toThrow(/Invalid frame: too long/);
		});

		it('should throw an error for buffers that are too short', () => {
			// POSSBLE_RIGHT_PADDING is 51, so 73 - 51 = 22.
			// 10 is shorter than the minimum threshold.
			const buffer = new Uint8Array(10);
			// set valid version 3
			buffer[0] = 3 << 5;

			expect(() => {
				BinaryFrame.parse(buffer);
			}).toThrow(/Invalid frame: too short/);
		});

		it('should pad short buffers if they fall within right padding threshold', () => {
			// 73 - 50 = 23 length buffer
			const buffer = new Uint8Array(23);
			buffer[0] = 3 << 5; // v3

			// We won't test full equality here because the rest of the buffer is 0s
			// but we want to make sure it doesn't throw and correctly pads it to 73 internally
			const parsed = BinaryFrame.parse(buffer);

			expect(parsed.version).toBe(3);
			// All fields should be 0 (the default missing array values)
			expect(parsed.field.every(val => val === 0)).toBe(true);
		});

		it('should correctly decode a version 1 frame', () => {
			const v1Buffer = new Uint8Array([
				42, 48, 57, 255, 255, 255, 244, 50, 56, 25, 18, 96, 65, 15, 12, 10, 22,
				25, 18, 33, 24, 97, 134, 24, 97, 134, 24, 97, 134, 24, 97, 134, 24, 97,
				134, 24, 97, 134, 24, 97, 134, 24, 97, 134, 24, 97, 134, 24, 97, 134,
				24, 97, 134, 24, 97, 134, 24, 97, 134, 24, 97, 134, 24, 97, 134, 24, 97,
				134, 24, 97, 0,
			]);
			const parsed = BinaryFrame.parse(v1Buffer);
			expect(parsed.version).toBe(1);
			expect(parsed.game_type).toBe(1);
			expect(parsed.player_num).toBe(2);
			expect(parsed.gameid).toBe(12345);
			expect(parsed.ctime).toBe(268435455);
			expect(parsed.lines).toBe(100);
			expect(parsed.level).toBe(18);
			expect(parsed.score).toBe(550000);
			expect(parsed.instant_das).toBe(12);
			expect(parsed.preview).toBe('T');
			expect(parsed.cur_piece_das).toBe(8);
			expect(parsed.cur_piece).toBe('J');
			expect(parsed.T).toBe(15);
			expect(parsed.J).toBe(12);
			expect(parsed.Z).toBe(10);
			expect(parsed.O).toBe(22);
			expect(parsed.S).toBe(25);
			expect(parsed.L).toBe(18);
			expect(parsed.I).toBe(33);
			expect(parsed.field).toEqual([
				0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2,
				0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2,
				0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2,
				0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2,
				0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2,
				0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2,
				0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2,
				0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2,
				0, 1, 2, 0, 1, 2, 0, 1,
			]);
		});

		it('should correctly decode a version 2 frame', () => {
			const v2Buffer = new Uint8Array([
				74, 48, 57, 255, 255, 255, 240, 100, 18, 8, 100, 112, 96, 65, 7, 131, 1,
				65, 96, 200, 72, 66, 24, 97, 134, 24, 97, 134, 24, 97, 134, 24, 97, 134,
				24, 97, 134, 24, 97, 134, 24, 97, 134, 24, 97, 134, 24, 97, 134, 24, 97,
				134, 24, 97, 134, 24, 97, 134, 24, 97, 134, 24, 97, 134, 24, 97, 134,
				24, 97, 134, 24, 97,
			]);
			const parsed = BinaryFrame.parse(v2Buffer);
			expect(parsed.version).toBe(2);
			expect(parsed.game_type).toBe(1);
			expect(parsed.player_num).toBe(2);
			expect(parsed.gameid).toBe(12345);
			expect(parsed.ctime).toBe(268435455);
			expect(parsed.lines).toBe(100);
			expect(parsed.level).toBe(18);
			expect(parsed.score).toBe(550000);
			expect(parsed.instant_das).toBe(12);
			expect(parsed.preview).toBe('T');
			expect(parsed.cur_piece_das).toBe(8);
			expect(parsed.cur_piece).toBe('J');
			expect(parsed.T).toBe(15);
			expect(parsed.J).toBe(12);
			expect(parsed.Z).toBe(10);
			expect(parsed.O).toBe(22);
			expect(parsed.S).toBe(25);
			expect(parsed.L).toBe(18);
			expect(parsed.I).toBe(33);
			expect(parsed.field).toEqual([
				0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2,
				0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2,
				0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2,
				0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2,
				0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2,
				0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2,
				0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2,
				0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2,
				0, 1, 2, 0, 1, 2, 0, 1,
			]);
		});

		it('should correctly decode a version 3 frame', () => {
			const v3Buffer = new Uint8Array([
				106, 48, 57, 255, 255, 255, 240, 100, 18, 8, 100, 112, 96, 65, 3, 192,
				192, 40, 22, 6, 65, 32, 132, 24, 97, 134, 24, 97, 134, 24, 97, 134, 24,
				97, 134, 24, 97, 134, 24, 97, 134, 24, 97, 134, 24, 97, 134, 24, 97,
				134, 24, 97, 134, 24, 97, 134, 24, 97, 134, 24, 97, 134, 24, 97, 134,
				24, 97, 134, 24, 97, 134, 24, 97,
			]);
			const parsed = BinaryFrame.parse(v3Buffer);
			expect(parsed.version).toBe(3);
			expect(parsed.game_type).toBe(1);
			expect(parsed.player_num).toBe(2);
			expect(parsed.gameid).toBe(12345);
			expect(parsed.ctime).toBe(268435455);
			expect(parsed.lines).toBe(100);
			expect(parsed.level).toBe(18);
			expect(parsed.score).toBe(550000);
			expect(parsed.instant_das).toBe(12);
			expect(parsed.preview).toBe('T');
			expect(parsed.cur_piece_das).toBe(8);
			expect(parsed.cur_piece).toBe('J');
			expect(parsed.T).toBe(15);
			expect(parsed.J).toBe(12);
			expect(parsed.Z).toBe(10);
			expect(parsed.O).toBe(22);
			expect(parsed.S).toBe(25);
			expect(parsed.L).toBe(18);
			expect(parsed.I).toBe(33);
			expect(parsed.field).toEqual([
				0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2,
				0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2,
				0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2,
				0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2,
				0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2,
				0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2,
				0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2,
				0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2,
				0, 1, 2, 0, 1, 2, 0, 1,
			]);
		});

		it('should round-trip a 73-byte version 5 memory frame with Rebirth-scale values and flags', () => {
			const stack = Array.from({ length: 200 }, (_, i) =>
				i >= 180 ? (i % 3) + 1 : 0
			);
			const original = {
				version: 5,
				subtype: 0,
				player_num: 19,
				gameid: 54321,
				ctime: 98765432,
				memory: {
					is_pal: true,
					is_invisible: true,
					no_next_piece: true,
					is_ready: true,
					gameMode: GAME_MODE.PLAY,
					gameModeState: GAME_MODE_STATE.PLAYING,
					playState: PLAY_STATE.ACTIVE,
					frameCounter: 0xbeef,
					score: 0x90000010, // > 2.4 billion (unsigned 32-bit)
					lines: 12345, // > 8191
					level: 255,
					autoRepeatX: 16,
					nextPieceOrientation: 18, // I
					tetriminoOrientation: 2, // T down
					tetriminoX: 4,
					tetriminoY: 5,
					completedRowXClear: 3,
					completedRows: [14, 0, 16, 0], // split double
					heldButtons: 0b10100101,
					field: stack,
				},
			};

			const buffer = BinaryFrame.encode(original);

			expect(buffer.length).toBe(73);
			expect(BinaryFrame.getFrameVersion(buffer)).toBe(5);
			expect(BinaryFrame.getFrameSize(buffer)).toBe(73);
			expect(BinaryFrame.getCTime(buffer)).toBe(original.ctime);

			// setPlayerIndex must preserve the 3 flag bits in byte 1
			BinaryFrame.setPlayerIndex(buffer, 27);

			const parsed = BinaryFrame.parse(buffer);

			expect(parsed.version).toBe(5);
			expect(parsed.subtype).toBe(0);
			expect(parsed.game_type).toBe(BinaryFrame.GAME_TYPE.CLASSIC);
			expect(parsed.player_num).toBe(27);
			expect(parsed.gameid).toBe(54321);
			expect(parsed.ctime).toBe(98765432);
			expect(parsed.score).toBe(0x90000010);
			expect(parsed.lines).toBe(12345);
			expect(parsed.level).toBe(255);
			expect(parsed.preview).toBe('I');
			expect(parsed.cur_piece).toBe('T');
			expect(parsed.instant_das).toBe(16);

			expect(parsed.memory.is_pal).toBe(true);
			expect(parsed.memory.is_invisible).toBe(true);
			expect(parsed.memory.no_next_piece).toBe(true);
			expect(parsed.memory.is_ready).toBe(true);
			expect(parsed.memory.gameMode).toBe(GAME_MODE.PLAY);
			expect(parsed.memory.gameModeState).toBe(GAME_MODE_STATE.PLAYING);
			expect(parsed.memory.playState).toBe(PLAY_STATE.ACTIVE);
			expect(parsed.memory.frameCounter).toBe(0xbeef);
			expect(parsed.memory.score).toBe(0x90000010);
			expect(parsed.memory.lines).toBe(12345);
			expect(parsed.memory.level).toBe(255);
			expect(parsed.memory.autoRepeatX).toBe(16);
			expect(parsed.memory.nextPieceOrientation).toBe(18);
			expect(parsed.memory.tetriminoOrientation).toBe(2);
			expect(parsed.memory.tetriminoX).toBe(4);
			expect(parsed.memory.tetriminoY).toBe(5);
			expect(parsed.memory.completedRowXClear).toBe(3);
			expect(parsed.memory.completedRows).toEqual([14, 0, 16, 0]);
			expect(parsed.memory.heldButtons).toBe(0b10100101);
			expect(parsed.memory.field).toEqual(stack);
			// Stateless projection embeds the active T-down piece at (4, 5)
			expect(parsed.field[5 * 10 + 4]).toBe(1);
			expect(parsed.field[6 * 10 + 4]).toBe(1);
		});

		it('should encode out-of-bounds V5 piece coords as sentinel 255 and null top-level stats on pause', () => {
			const original = {
				version: 5,
				player_num: 1,
				gameid: 7,
				ctime: 5000,
				memory: {
					is_pal: false,
					is_invisible: false,
					no_next_piece: false,
					gameMode: GAME_MODE.PLAY,
					gameModeState: GAME_MODE_STATE.PAUSE,
					playState: PLAY_STATE.CLEAR_ANIMATION,
					frameCounter: 100,
					score: 40264954,
					lines: 3000,
					level: 100,
					autoRepeatX: null,
					nextPieceOrientation: 10, // O
					tetriminoOrientation: 0x13, // none
					tetriminoX: 255,
					tetriminoY: 255,
					completedRowXClear: 2,
					completedRows: [16, 17, 18, 19],
					heldButtons: 0,
					field: Array(200).fill(0),
				},
			};

			const buffer = BinaryFrame.encode(original);
			const parsed = BinaryFrame.parse(buffer);

			expect(parsed.score).toBeNull();
			expect(parsed.lines).toBeNull();
			expect(parsed.level).toBeNull();
			expect(parsed.preview).toBeNull();
			expect(parsed.cur_piece).toBeNull();
			expect(parsed.instant_das).toBeNull();

			expect(parsed.memory.score).toBe(40264954);
			expect(parsed.memory.lines).toBe(3000);
			expect(parsed.memory.level).toBe(100);
			expect(parsed.memory.tetriminoX).toBeNull();
			expect(parsed.memory.tetriminoY).toBeNull();
			expect(parsed.memory.completedRows).toEqual([16, 17, 18, 19]);
		});

		it('should reject unsupported V5 subtypes on encode', () => {
			expect(() =>
				BinaryFrame.encode({
					version: 5,
					subtype: 1,
					player_num: 0,
					gameid: 1,
					ctime: 0,
					memory: {
						gameMode: GAME_MODE.PLAY,
						gameModeState: GAME_MODE_STATE.PLAYING,
						playState: PLAY_STATE.ACTIVE,
						score: 0,
						lines: 0,
						level: 0,
						field: Array(200).fill(0),
					},
				})
			).toThrow(/Invalid V5 subtype/);
		});

		it('should enforce V5 23-byte minimum right-padded frame length preserving heldButtons', () => {
			const encoded = BinaryFrame.encode({
				version: 5,
				subtype: 0,
				player_num: 2,
				gameid: 9,
				ctime: 1234,
				memory: {
					gameMode: GAME_MODE.PLAY,
					gameModeState: GAME_MODE_STATE.PLAYING,
					playState: PLAY_STATE.ACTIVE,
					score: 1000,
					lines: 5,
					level: 18,
					heldButtons: 0b11001010,
					field: Array(200).fill(0),
				},
			});

			expect(() => BinaryFrame.parse(encoded.slice(0, 22))).toThrow(
				'Invalid frame: too short'
			);

			const padded = BinaryFrame.parse(encoded.slice(0, 23));
			expect(padded.memory.heldButtons).toBe(0b11001010);
			expect(padded.memory.field).toEqual(Array(200).fill(0));
		});

		it('should null top-level stats during INIT_BACKGROUND and INIT_STATE while keeping raw memory', () => {
			for (const state of [
				GAME_MODE_STATE.INIT_BACKGROUND,
				GAME_MODE_STATE.INIT_STATE,
			]) {
				const encoded = BinaryFrame.encode({
					version: 5,
					player_num: 0,
					gameid: 3,
					ctime: 500,
					memory: {
						gameMode: GAME_MODE.PLAY,
						gameModeState: state,
						playState: PLAY_STATE.ACTIVE,
						score: 999999,
						lines: 120,
						level: 19,
						nextPieceOrientation: 18,
						field: Array(200).fill(0),
					},
				});

				const parsed = BinaryFrame.parse(encoded);
				expect(parsed.score).toBeNull();
				expect(parsed.lines).toBeNull();
				expect(parsed.level).toBeNull();
				expect(parsed.preview).toBeNull();
				expect(parsed.memory.score).toBe(999999);
				expect(parsed.memory.lines).toBe(120);
				expect(parsed.memory.level).toBe(19);
			}
		});
	});

	describe('getGameId', () => {
		it('extracts 16-bit gameid without full parse across v1, v3, v4, and v5 frames', () => {
			const v1 = Uint8Array.from([(1 << 5) | 0, 0x12, 0x34]);
			expect(BinaryFrame.getGameId(v1)).toBe(0x1234);

			const v3 = Uint8Array.from([(3 << 5) | 0, 0xfe, 0xdc]);
			expect(BinaryFrame.getGameId(v3)).toBe(0xfedc);

			const v4 = BinaryFrame.encode({
				version: 4,
				game_type: BinaryFrame.GAME_TYPE.CLASSIC,
				player_num: 3,
				gameid: 42424,
				ctime: 123,
				lines: 0,
				level: 18,
				score: 0,
				instant_das: 0,
				preview: 'T',
				cur_piece_das: 0,
				cur_piece: 'I',
				field: Array(200).fill(0),
			});
			expect(BinaryFrame.getGameId(v4)).toBe(42424);

			const v5 = BinaryFrame.encode({
				version: 5,
				player_num: 1,
				gameid: 65535,
				ctime: 1,
				memory: {
					gameMode: GAME_MODE.PLAY,
					gameModeState: GAME_MODE_STATE.PLAYING,
					playState: PLAY_STATE.ACTIVE,
					score: 0,
					lines: 0,
					level: 18,
					field: Array(200).fill(0),
				},
			});
			expect(BinaryFrame.getGameId(v5)).toBe(65535);
		});

		it('returns null when buffer is too short to hold gameid', () => {
			expect(BinaryFrame.getGameId(Uint8Array.from([]))).toBeNull();
			expect(BinaryFrame.getGameId(Uint8Array.from([0x20, 0x01]))).toBeNull();
			expect(
				BinaryFrame.getGameId(Uint8Array.from([0x80 | (4 << 2), 0x00, 0x01]))
			).toBeNull();
		});
	});
});
