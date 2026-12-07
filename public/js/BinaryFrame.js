import {
	GAME_MODE,
	GAME_MODE_STATE,
	PIECE_ORIENTATION_TO_PIECE,
	PIECE_TO_SPAWN_ORIENTATION,
	encodeCompletedRows,
	decodeCompletedRows,
	projectMemoryFieldStateless,
} from './MemoryFrame.js';

const FORMAT_VERSION = 4;

const MINIMAL = 0b00;
const CLASSIC = 0b01;
const DAS_TRAINER = 0b10;

const GAME_TYPE = {
	MINIMAL,
	CLASSIC,
	DAS_TRAINER,
};

const FRAME_SIZE_BY_VERSION = {
	1: {
		[MINIMAL]: 71,
		[CLASSIC]: 71,
		[DAS_TRAINER]: 71,
	},
	2: {
		[MINIMAL]: 72,
		[CLASSIC]: 72,
		[DAS_TRAINER]: 72,
	},
	3: {
		[MINIMAL]: 73,
		[CLASSIC]: 73,
		[DAS_TRAINER]: 73,
	},
	4: {
		[MINIMAL]: 64,
		[CLASSIC]: 74,
		[DAS_TRAINER]: 65,
	},
	5: {
		[0]: 73,
	},
};

const PIECE_TO_VALUE = {
	T: 0,
	J: 1,
	Z: 2,
	O: 3,
	S: 4,
	L: 5,
	I: 6,
};

const VALUE_TO_PIECE = {
	0: 'T',
	1: 'J',
	2: 'Z',
	3: 'O',
	4: 'S',
	5: 'L',
	6: 'I',
};

const PIECES = Object.keys(PIECE_TO_VALUE);

const NULLABLE_FIELDS = [
	'score',
	'lines',
	'level',
	'instant_das',
	'cur_piece_das',
	...PIECES,
];

const POSSIBLE_RIGHT_PADDING = 50 /* field */ + 1; /* null terminator */

export default class BinaryFrame {
	static encode(pojo) {
		if (pojo.version === 5) {
			return BinaryFrame._encodeV5(pojo);
		}

		// TODO: validate pojo fields
		// TODO: throw if values are not compatible with format

		// sanitize values to represent null
		const sanitized = { ...pojo };

		if (sanitized.player_num == null) {
			sanitized.player_num = 0;
		}

		sanitized.game_type |= 0;
		sanitized.game_type &= 0b11;

		NULLABLE_FIELDS.forEach(field => {
			// capture null and undefined on purpose
			if (sanitized[field] == null) {
				sanitized[field] = 0xffffffff;
			}
		});

		if (sanitized.preview == null) {
			sanitized.preview = 0xffffffff;
		} else {
			sanitized.preview = PIECE_TO_VALUE[sanitized.preview];
		}

		if (sanitized.cur_piece == null) {
			sanitized.cur_piece = 0xffffffff;
		} else {
			sanitized.cur_piece = PIECE_TO_VALUE[sanitized.cur_piece];
		}

		if (sanitized.field == null) {
			sanitized.field = Array(200).fill(0);
		}

		// fields are now clean, encode!
		const buffer = new Uint8Array(FRAME_SIZE_BY_VERSION[FORMAT_VERSION][sanitized.game_type]);

		let bidx = 0; // byte index

		// header
		buffer[bidx++] = 0b10000000 |
			((FORMAT_VERSION & 0b11111) << 2) | sanitized.game_type; // game_type was aleady sanitized to 2 bits

		// player number (5) + lines (1) + score (2)
		buffer[bidx++] = ((sanitized.player_num & 0b11111) << 3) | ((sanitized.score & 0x3000000) >> 24) | ((sanitized.lines & 0x1000) >> 10);

		// Note: Instead of a 2-bytes header, we could have a 3 bytes header to provide some bits for info flags (e.g. provide bit flag if OCR was done on 7-digit score)
		// See discord thread with message from Fractal here: https://discordapp.com/channels/817528744565932043/875591588359831602/1485478482841440417
		// This was NOT done in V4 however, because there's only one potential flag (7-digit score), so it's not worth wasting a byte for it, and we do not need more than 5 bits for player_num
		// So we used the last  bits to expand the range of lines and score
		// A new transport version can always be introduced later if there's a need for it

		// gameid - 16 bits
		buffer[bidx++] = (sanitized.gameid & 0xff00) >> 8;
		buffer[bidx++] = (sanitized.gameid & 0x00ff) >> 0;

		// ctime - 28 bits
		buffer[bidx++] = (sanitized.ctime & 0xff00000) >> 20;
		buffer[bidx++] = (sanitized.ctime & 0x00ff000) >> 12;
		buffer[bidx++] = (sanitized.ctime & 0x0000ff0) >> 4;
		buffer[bidx++] =
			((sanitized.ctime & 0x0f) << 4) | ((sanitized.lines & 0xf00) >> 8);

		// lines - 12 bits
		buffer[bidx++] = sanitized.lines & 0xff;

		// level - 8 bits
		buffer[bidx++] = sanitized.level & 0xff;

		// score - 24 bits
		buffer[bidx++] = (sanitized.score & 0xff0000) >> 16;
		buffer[bidx++] = (sanitized.score & 0x00ff00) >> 8;
		buffer[bidx++] = (sanitized.score & 0x0000ff) >> 0;

		// instant_das (5) + preview (3)
		buffer[bidx++] =
			((sanitized.instant_das & 0b11111) << 3) | (sanitized.preview & 0b111);

		if (sanitized.game_type === GAME_TYPE.CLASSIC || sanitized.game_type === GAME_TYPE.DAS_TRAINER) {
			// cur piece das (5) + cur piece (3)
			buffer[bidx++] =
				((sanitized.cur_piece_das & 0b11111) << 3) |
				(sanitized.cur_piece & 0b111);
		}

		if (sanitized.game_type === GAME_TYPE.CLASSIC) {
			// piece stats (10 bits each)
			buffer[bidx++] = ((sanitized.T & 0b1111111100) >> 2);
			buffer[bidx++] = ((sanitized.T & 0b0000000011) << 6) | ((sanitized.J & 0b1111110000) >> 4);
			buffer[bidx++] = ((sanitized.J & 0b0000001111) << 4) | ((sanitized.Z & 0b1111000000) >> 6);
			buffer[bidx++] = ((sanitized.Z & 0b0000111111) << 2) | ((sanitized.O & 0b1100000000) >> 8);
			buffer[bidx++] = ((sanitized.O & 0b0011111111) << 0);

			buffer[bidx++] = ((sanitized.S & 0b1111111100) >> 2);
			buffer[bidx++] = ((sanitized.S & 0b0000000011) << 6) | ((sanitized.L & 0b1111110000) >> 4);
			buffer[bidx++] = ((sanitized.L & 0b0000001111) << 4) | ((sanitized.I & 0b1111000000) >> 6);
			buffer[bidx++] = ((sanitized.I & 0b0000111111) << 2);

			// 2 wasted bits here
		}

		// field
		for (
			let block_idx = 0;
			block_idx < sanitized.field.length;
			block_idx += 4
		) {
			buffer[bidx++] =
				((sanitized.field[block_idx + 0] & 0b11) << 6) |
				((sanitized.field[block_idx + 1] & 0b11) << 4) |
				((sanitized.field[block_idx + 2] & 0b11) << 2) |
				((sanitized.field[block_idx + 3] & 0b11) << 0);
		}

		return buffer;
	}

	static _encodeV5(pojo) {
		const subtype = pojo.subtype ?? 0;
		if (!FRAME_SIZE_BY_VERSION[5][subtype]) {
			throw new Error(`Invalid V5 subtype: ${subtype}`);
		}

		const mem = pojo.memory || pojo;
		const buffer = new Uint8Array(FRAME_SIZE_BY_VERSION[5][subtype]);
		let bidx = 0;

		const playerNum = pojo.player_num ?? 0;
		const gameid = pojo.gameid ?? 0;
		const ctime = pojo.ctime ?? 0;

		// Byte 0: version (5) + 2-bit subtype
		buffer[bidx++] = 0b10000000 | ((5 & 0b11111) << 2) | (subtype & 0b11);

		// Byte 1: player_num (5b) | is_pal (1b) | is_invisible (1b) | no_next_piece (1b)
		buffer[bidx++] =
			((playerNum & 0b11111) << 3) |
			((mem.is_pal ? 1 : 0) << 2) |
			((mem.is_invisible ? 1 : 0) << 1) |
			(mem.no_next_piece ? 1 : 0);

		// Bytes 2-3: gameid (16b)
		buffer[bidx++] = (gameid & 0xff00) >> 8;
		buffer[bidx++] = gameid & 0x00ff;

		// Bytes 4-7: ctime (28b) | is_ready (1b) | gameMode (3b)
		buffer[bidx++] = (ctime & 0xff00000) >> 20;
		buffer[bidx++] = (ctime & 0x00ff000) >> 12;
		buffer[bidx++] = (ctime & 0x0000ff0) >> 4;
		buffer[bidx++] =
			((ctime & 0x0f) << 4) |
			((mem.is_ready ? 1 : 0) << 3) |
			((mem.gameMode ?? 0) & 0b111);

		// Byte 8: gameModeState (4b) | playState (4b)
		buffer[bidx++] =
			(((mem.gameModeState ?? 0) & 0xf) << 4) | ((mem.playState ?? 0) & 0xf);

		// Bytes 9-10: frameCounter (16b)
		const frameCounter = (mem.frameCounter ?? 0) & 0xffff;
		buffer[bidx++] = (frameCounter >> 8) & 0xff;
		buffer[bidx++] = frameCounter & 0xff;

		// Bytes 11-14: score (32b unsigned)
		const score = (mem.score ?? 0) >>> 0;
		buffer[bidx++] = (score >>> 24) & 0xff;
		buffer[bidx++] = (score >>> 16) & 0xff;
		buffer[bidx++] = (score >>> 8) & 0xff;
		buffer[bidx++] = score & 0xff;

		// Bytes 15-16: lines (16b unsigned)
		const lines = (mem.lines ?? 0) & 0xffff;
		buffer[bidx++] = (lines >> 8) & 0xff;
		buffer[bidx++] = lines & 0xff;

		// Byte 17: level (8b)
		buffer[bidx++] = (mem.level ?? 0) & 0xff;

		// Byte 18: autoRepeatX (5b) | preview (3b)
		const autoRepeatXVal =
			mem.autoRepeatX == null ? 0b11111 : mem.autoRepeatX & 0b11111;
		const previewPiece =
			PIECE_ORIENTATION_TO_PIECE[mem.nextPieceOrientation] ?? mem.preview;
		const previewVal =
			previewPiece != null && previewPiece in PIECE_TO_VALUE
				? PIECE_TO_VALUE[previewPiece]
				: 0b111;
		buffer[bidx++] = (autoRepeatXVal << 3) | (previewVal & 0b111);

		// Byte 19: tetriminoOrientation (5b) | clearX (3b)
		const orientationVal =
			mem.tetriminoOrientation == null
				? 0x13
				: mem.tetriminoOrientation & 0b11111;
		const clearX = (mem.completedRowXClear ?? 0) & 0b111;
		buffer[bidx++] = (orientationVal << 3) | clearX;

		// Byte 20: tetriminoCell = y * 10 + x (0..199, 255 = none)
		const hasValidCoords =
			mem.tetriminoX != null &&
			mem.tetriminoY != null &&
			mem.tetriminoX >= 0 &&
			mem.tetriminoX < 10 &&
			mem.tetriminoY >= 0 &&
			mem.tetriminoY < 20;
		buffer[bidx++] = hasValidCoords
			? mem.tetriminoY * 10 + mem.tetriminoX
			: 255;

		// Byte 21: clearBaseRow (5b, 31 = none) | clearExtraMask (3b)
		const { baseRow, extraMask } = encodeCompletedRows(mem.completedRows);
		buffer[bidx++] = ((baseRow & 0b11111) << 3) | (extraMask & 0b111);

		// Byte 22: heldButtons (8b)
		buffer[bidx++] = (mem.heldButtons ?? 0) & 0xff;

		// Bytes 23-72: pure locked stack (200 cells x 2 bits)
		const field = mem.field ?? Array(200).fill(0);
		for (let block_idx = 0; block_idx < 200; block_idx += 4) {
			buffer[bidx++] =
				((field[block_idx + 0] & 0b11) << 6) |
				((field[block_idx + 1] & 0b11) << 4) |
				((field[block_idx + 2] & 0b11) << 2) |
				((field[block_idx + 3] & 0b11) << 0);
		}

		return buffer;
	}

	static _parseV5(f, pojo) {
		const is_pal = Boolean(f[1] & 0b100);
		const is_invisible = Boolean(f[1] & 0b010);
		const no_next_piece = Boolean(f[1] & 0b001);

		const is_ready = Boolean(f[7] & 0b1000);
		const gameMode = f[7] & 0b0111;

		const gameModeState = (f[8] & 0xf0) >> 4;
		const playState = f[8] & 0x0f;

		const frameCounter = (f[9] << 8) | f[10];
		const score =
			((f[11] << 24) | (f[12] << 16) | (f[13] << 8) | f[14]) >>> 0;
		const lines = (f[15] << 8) | f[16];
		const level = f[17];

		const rawDas = (f[18] & 0b11111000) >> 3;
		const autoRepeatX = rawDas === 0b11111 ? null : rawDas;
		const previewVal = f[18] & 0b111;
		const previewPiece =
			previewVal === 0b111 ? null : VALUE_TO_PIECE[previewVal];
		const nextPieceOrientation = previewPiece
			? PIECE_TO_SPAWN_ORIENTATION[previewPiece]
			: 0x13;

		const tetriminoOrientation = (f[19] & 0b11111000) >> 3;
		const completedRowXClear = f[19] & 0b111;

		const cell = f[20];
		const tetriminoX = cell < 200 ? cell % 10 : null;
		const tetriminoY = cell < 200 ? Math.floor(cell / 10) : null;

		const clearBaseRow = (f[21] & 0b11111000) >> 3;
		const clearExtraMask = f[21] & 0b111;
		const completedRows = decodeCompletedRows(clearBaseRow, clearExtraMask);

		const heldButtons = f[22];

		const stack = Array(200);
		for (let idx = 0, bidx = 23; idx < 50; idx++, bidx++) {
			stack[idx * 4 + 0] = (f[bidx] & 0b11000000) >> 6;
			stack[idx * 4 + 1] = (f[bidx] & 0b00110000) >> 4;
			stack[idx * 4 + 2] = (f[bidx] & 0b00001100) >> 2;
			stack[idx * 4 + 3] = (f[bidx] & 0b00000011) >> 0;
		}

		const memory = {
			is_pal,
			is_invisible,
			no_next_piece,
			is_ready,
			gameMode,
			gameModeState,
			playState,
			frameCounter,
			score,
			lines,
			level,
			autoRepeatX,
			nextPieceOrientation,
			tetriminoOrientation,
			tetriminoX,
			tetriminoY,
			completedRowXClear,
			completedRows,
			heldButtons,
			field: stack,
		};

		const isNotPlaying =
			gameMode !== GAME_MODE.PLAY ||
			gameModeState < GAME_MODE_STATE.PLAYING ||
			gameModeState === GAME_MODE_STATE.PAUSE;
		const curPiece =
			PIECE_ORIENTATION_TO_PIECE[tetriminoOrientation] ?? null;

		return {
			version: 5,
			subtype: pojo.game_type,
			game_type: GAME_TYPE.CLASSIC,
			player_num: pojo.player_num,
			gameid: pojo.gameid,
			ctime: pojo.ctime,
			score: isNotPlaying ? null : score,
			lines: isNotPlaying ? null : lines,
			level: isNotPlaying ? null : level,
			preview: isNotPlaying ? null : previewPiece,
			cur_piece: curPiece,
			instant_das: autoRepeatX,
			cur_piece_das: null,
			field: projectMemoryFieldStateless(memory),
			memory,
		};
	}

	static parse(buffer_or_uintarray) {
		const f = BinaryFrame.getFrameFromBuffer(buffer_or_uintarray); // may throw

		const pojo = {};
		const isVersionGTE4 = f[0] & 0b10000000;

		let bidx = 0;

		if (isVersionGTE4) {
			pojo.version = (f[bidx] & 0b01111100) >> 2;
			pojo.game_type = f[bidx++] & 0b11;
			pojo.player_num = (f[bidx++] & 0b11111000) >> 3;
		} else {
			pojo.version = (f[bidx] & 0b11100000) >> 5;
			pojo.game_type = (f[bidx] & 0b11000) >> 3;
			pojo.player_num = f[bidx++] & 0b111;
		}

		pojo.gameid = (f[bidx++] << 8) | f[bidx++];

		pojo.ctime =
			(f[bidx++] << 20) |
			(f[bidx++] << 12) |
			(f[bidx++] << 4) |
			((f[bidx] & 0xf0) >> 4);

		if (pojo.version === 5) {
			return BinaryFrame._parseV5(f, pojo);
		}

		if (pojo.version >= 2) {
			pojo.lines = ((f[bidx++] & 0x0f) << 8) | f[bidx++];

			pojo.level = f[bidx++];

			pojo.score = (f[bidx++] << 16) | (f[bidx++] << 8) | f[bidx++];

			if (isVersionGTE4) {
				pojo.lines |= (f[1] & 0b100) << 10;
				pojo.score |= (f[1] & 0b011) << 24;
			}

			pojo.instant_das = (f[bidx] & 0b11111000) >> 3;
			pojo.preview = f[bidx++] & 0b111;

			// yuk, conditional is becoming hard to read...
			if (!isVersionGTE4 || pojo.game_type === GAME_TYPE.CLASSIC || pojo.game_type === GAME_TYPE.DAS_TRAINER) {
				pojo.cur_piece_das = (f[bidx] & 0b11111000) >> 3;
				pojo.cur_piece = f[bidx++] & 0b111;
			}

			// piece stats
			if (pojo.version >= 3) { // v>=3 - 10 bits per field
				if (!isVersionGTE4 || pojo.game_type === GAME_TYPE.CLASSIC) {
					pojo.T = ((f[bidx++] & 0b11111111) << 2) | ((f[bidx] & 0b11000000) >> 6);
					pojo.J = ((f[bidx++] & 0b00111111) << 4) | ((f[bidx] & 0b11110000) >> 4);
					pojo.Z = ((f[bidx++] & 0b00001111) << 6) | ((f[bidx] & 0b11111100) >> 2);
					pojo.O = ((f[bidx++] & 0b00000011) << 8) | ((f[bidx] & 0b11111111) >> 0);
					bidx++;
					pojo.S = ((f[bidx++] & 0b11111111) << 2) | ((f[bidx] & 0b11000000) >> 6);
					pojo.L = ((f[bidx++] & 0b00111111) << 4) | ((f[bidx] & 0b11110000) >> 4);
					pojo.I = ((f[bidx++] & 0b00001111) << 6) | ((f[bidx] & 0b11111100) >> 2);
					bidx++;
				}
			}
			else { // v2 - 9 bits per field
				pojo.T = ((f[bidx++] & 0b11111111) << 1) | ((f[bidx] & 0b10000000) >> 7);
				pojo.J = ((f[bidx++] & 0b01111111) << 2) | ((f[bidx] & 0b11000000) >> 6);
				pojo.Z = ((f[bidx++] & 0b00111111) << 3) | ((f[bidx] & 0b11100000) >> 5);
				pojo.O = ((f[bidx++] & 0b00011111) << 4) | ((f[bidx] & 0b11110000) >> 4);
				pojo.S = ((f[bidx++] & 0b00001111) << 5) | ((f[bidx] & 0b11111000) >> 3);
				pojo.L = ((f[bidx++] & 0b00000111) << 6) | ((f[bidx] & 0b11111100) >> 2);
				pojo.I = ((f[bidx++] & 0b00000011) << 7) | ((f[bidx] & 0b11111110) >> 1);
				bidx++;
			}

		} else {
			// version 1
			pojo.score =
				((f[bidx++] & 0x0f) << 17) |
				(f[bidx++] << 9) |
				(f[bidx++] << 1) |
				((f[bidx] & 0b10000000) >> 7);

			pojo.lines =
				((f[bidx++] & 0b01111111) << 2) | ((f[bidx] & 0b11000000) >> 6);

			pojo.level = f[bidx++] & 0b0111111;

			pojo.instant_das = (f[bidx] & 0b11111000) >> 3;
			pojo.preview = f[bidx++] & 0b111;

			pojo.cur_piece_das = (f[bidx] & 0b11111000) >> 3;
			pojo.cur_piece = f[bidx++] & 0b111;

			// piece stats
			pojo.T = f[bidx++];
			pojo.J = f[bidx++];
			pojo.Z = f[bidx++];
			pojo.O = f[bidx++];
			pojo.S = f[bidx++];
			pojo.L = f[bidx++];
			pojo.I = f[bidx++];
		}

		pojo.field = Array(200);

		for (let idx = 0; idx < 50; idx++, bidx++) {
			pojo.field[idx * 4 + 0] = (f[bidx] & 0b11000000) >> 6;
			pojo.field[idx * 4 + 1] = (f[bidx] & 0b00110000) >> 4;
			pojo.field[idx * 4 + 2] = (f[bidx] & 0b00001100) >> 2;
			pojo.field[idx * 4 + 3] = (f[bidx] & 0b00000011) >> 0;
		}

		// we've extracted all the value, now checks for nulls

		if (pojo.version >= 2) {
			if (pojo.version >= 4) {
				if (pojo.score === 0x3ffffff) pojo.score = null;
				if (pojo.lines === 0x1fff) pojo.lines = null;
			} else {
				if (pojo.score === 0xffffff) pojo.score = null;
				if (pojo.lines === 0xfff) pojo.lines = null;
			}
			if (pojo.level === 0xff) pojo.level = null;

			// v>=3: 10 bits, v2: 9 bits
			const piece_null_value = pojo.version >= 3 ? 0x3ff : 0x1ff;

			PIECES.forEach(piece => {
				if (pojo[piece] === piece_null_value) {
					pojo[piece] = null;
				}
			});
		}
		else {
			if (pojo.score === 0x1fffff) pojo.score = null;
			if (pojo.lines === 0b111111111) pojo.lines = null;
			if (pojo.level === 0b111111) pojo.level = null;

			PIECES.forEach(piece => {
				if (pojo[piece] === 0xff) {
					pojo[piece] = null;
				}
			});
		}

		if (pojo.instant_das === 0b11111) pojo.instant_das = null;
		if (pojo.cur_piece_das === 0b11111) pojo.cur_piece_das = null;

		if (pojo.preview === 0b111) {
			pojo.preview = null;
		} else {
			pojo.preview = VALUE_TO_PIECE[pojo.preview];
		}

		if (pojo.cur_piece === 0b111) {
			pojo.cur_piece = null;
		} else {
			pojo.cur_piece = VALUE_TO_PIECE[pojo.cur_piece];
		}

		return pojo;
	}

	static getGameId(frame_arr) {
		const isVersionGTE4 = frame_arr[0] & 0b10000000;
		const bidx = isVersionGTE4 ? 2 : 1;
		if (bidx + 1 >= frame_arr.length) return null;
		return (frame_arr[bidx] << 8) | frame_arr[bidx + 1];
	}

	static getCTime(frame_arr) {
		const isVersionGTE4 = frame_arr[0] & 0b10000000;
		let bidx = isVersionGTE4 ? 4 : 3; // must account for v>=4 extra header byte
		return (
			(frame_arr[bidx++] << 20) |
			(frame_arr[bidx++] << 12) |
			(frame_arr[bidx++] << 4) |
			((frame_arr[bidx] & 0xf0) >> 4)
		);
	}

	static getFrameVersion(frame_arr) {
		const isVersionGTE4 = frame_arr[0] & 0b10000000;
		return isVersionGTE4 ? (frame_arr[0] & 0b01111100) >> 2 : frame_arr[0] >> 5;
	}

	static setPlayerIndex(frame_arr, player_idx) {
		const isVersionGTE4 = BinaryFrame.getFrameVersion(frame_arr) >= 4;

		if (isVersionGTE4) {
			frame_arr[1] = (frame_arr[1] & 0b00000111) | ((player_idx & 0b11111) << 3);
		} else {
			frame_arr[0] = (frame_arr[0] & 0b11111000) | (player_idx & 0b111);
		}
	}

	static getFrameSize(frame_arr) {
		const version = BinaryFrame.getFrameVersion(frame_arr);
		const game_type = version >= 4 ? (frame_arr[0] & 0b11) : (frame_arr[0] & 0b11000) >> 3;
		return FRAME_SIZE_BY_VERSION[version]?.[game_type];
	}

	static getFrameFromBuffer(buffer_or_uintarray) {
		let f;

		if (buffer_or_uintarray instanceof Uint8Array) {
			f = buffer_or_uintarray;
		} else {
			f = new Uint8Array(buffer_or_uintarray);
		}

		const version = BinaryFrame.getFrameVersion(f);
		const normal_size = BinaryFrame.getFrameSize(f);

		if (!normal_size) {
			throw new Error(`Invalid Frame: Version not supported: header byte: ${f[0].toString(2)}`);
		}

		if (f.length === normal_size) {
			return f;
		}

		if (f.length > normal_size) {
			throw new Error('Invalid frame: too long');
		}

		// Minor transport optimization below
		// The tail of the frame (field) may
		// be omitted and will pad with zeros to compensate

		const max_right_padding = version === 5 ? 50 : POSSIBLE_RIGHT_PADDING;

		if (f.length < normal_size - max_right_padding) {
			throw new Error('Invalid frame: too short');
		}

		// frame is too short, but paddable
		// 1. init as all zeros
		const padded = new Uint8Array(normal_size);

		// 2. (inefficient) copy the values from f
		// Can't we do a fast low-level buffer copy? :'(
		f.forEach((v, i) => (padded[i] = v));

		return padded;
	}
}

BinaryFrame.GAME_TYPE = GAME_TYPE;
