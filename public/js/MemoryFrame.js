export const TILE_ID_TO_NTC_BLOCK_ID = new Map([
	[0xef, 0],
	[0x4f, 1], // game-over curtain tile
	[0x7b, 1],
	[0x7d, 2],
	[0x7c, 3],
]);

export const GAME_MODE = {
	LEVEL_MENU: 3,
	PLAY: 4,
};

export const GAME_MODE_STATE = {
	INIT_BACKGROUND: 0,
	INIT_STATE: 1,
	PLAYING: 2,
	GAME_OVER: 3,
	PAUSE: 7,
};

export const PLAY_STATE = {
	ACTIVE: 1,
	LOCK: 2,
	CHECK_ROWS: 3,
	CLEAR_ANIMATION: 4,
	UPDATE_SCORE: 5,
	B_TYPE_CHECK: 6,
	GARBAGE: 7,
	SPAWN: 8,
	CURTAIN: 10,
};

export const ED_FRAME_COUNTER_OFFSET = 18;
export const ED_V5_FRAME_SIZE = 75;
export const ED_V5_FRAME_TAIL = [0x55, 0xaa];
export const ED_V5_FRAME_COUNTER_OFFSET = 19;
export const ED_V5_SLICE_FRAME_SIZE = 52;
export const ED_V5_SLICE_HEADER = [0xa5, 0x5a];
export const ED_V5_SLICE_TAIL = [0x5a, 0xa5];
export const ED_V5_SLICE_FRAME_COUNTER_OFFSET = 2;
export const ED_V5_SLICE_TYPE_STATE = 0;
export const ED_V5_SLICE_TYPE_FIELD = 1;

const TILE_CODE_TO_NTC_BLOCK_ID = [0, 1, 2, 3];

export const PIECE_ORIENTATION_TO_PIECE = [
	'T',
	'T',
	'T',
	'T',
	'J',
	'J',
	'J',
	'J',
	'Z',
	'Z',
	'O',
	'S',
	'S',
	'L',
	'L',
	'L',
	'L',
	'I',
	'I',
];

export const PIECE_TO_SPAWN_ORIENTATION = {
	T: 2,
	J: 7,
	Z: 8,
	O: 10,
	S: 11,
	L: 14,
	I: 18,
};

// prettier-ignore
export const PIECE_ORIENTATION_TO_BLOCK_POSITIONS = [
	[[-1, 0], [0, 0], [1, 0], [0, -1]],  // T up
	[[0, -1], [0, 0], [1, 0], [0, 1]],  // T right
	[[-1, 0], [0, 0], [1, 0], [0, 1]],  // T down (spawn)
	[[0, -1], [-1, 0], [0, 0], [0, 1]],  // T left
	[[0, -1], [0, 0], [-1, 1], [0, 1]],  // J left
	[[-1, -1], [-1, 0], [0, 0], [1, 0]],  // J up
	[[0, -1], [1, -1], [0, 0], [0, 1]],  // J right
	[[-1, 0], [0, 0], [1, 0], [1, 1]],  // J down (spawn)
	[[-1, 0], [0, 0], [0, 1], [1, 1]],  // Z horizontal (spawn)
	[[1, -1], [0, 0], [1, 0], [0, 1]],  // Z vertical
	[[-1, 0], [0, 0], [-1, 1], [0, 1]],  // O (spawn)
	[[0, 0], [1, 0], [-1, 1], [0, 1]],  // S horizontal (spawn)
	[[0, -1], [0, 0], [1, 0], [1, 1]],  // S vertical
	[[0, -1], [0, 0], [0, 1], [1, 1]],  // L right
	[[-1, 0], [0, 0], [1, 0], [-1, 1]],  // L down (spawn)
	[[-1, -1], [0, -1], [0, 0], [0, 1]],  // L left
	[[1, -1], [-1, 0], [0, 0], [1, 0]],  // L up
	[[0, -2], [0, -1], [0, 0], [0, 1]],  // I vertical
	[[-2, 0], [-1, 0], [0, 0], [1, 0]],  // I horizontal (spawn)
];

// prettier-ignore
export const PIECE_ORIENTATION_TO_NTC_BLOCK_COLOR = [
	1, 1, 1, 1, // T
	2, 2, 2, 2, // J
	3, 3, // Z
	1, // O
	2, 2, // S
	3, 3, 3, 3, // L
	1, 1 // I
];

export function bcdToDecimal(lowByte, highByte) {
	return highByte * 100 + (lowByte >> 4) * 10 + (lowByte & 0xf);
}

export function mapPlayfieldTiles(rawTiles) {
	const field = new Uint8Array(200);
	const len = Math.min(rawTiles.length, 200);
	for (let i = 0; i < len; i++) {
		field[i] = TILE_ID_TO_NTC_BLOCK_ID.get(rawTiles[i]) ?? 0;
	}
	return field;
}

export function unpackPackedPlayfield(packed) {
	const field = new Uint8Array(200);
	const byteLen = Math.min(packed.length, 50);
	for (let i = 0; i < byteLen; i++) {
		const byte = packed[i];
		const base = i * 4;
		field[base] = TILE_CODE_TO_NTC_BLOCK_ID[(byte >> 6) & 3];
		field[base + 1] = TILE_CODE_TO_NTC_BLOCK_ID[(byte >> 4) & 3];
		field[base + 2] = TILE_CODE_TO_NTC_BLOCK_ID[(byte >> 2) & 3];
		field[base + 3] = TILE_CODE_TO_NTC_BLOCK_ID[byte & 3];
	}
	return field;
}

export function readEDFrameCounter(frameBuffer) {
	return (
		(frameBuffer[ED_FRAME_COUNTER_OFFSET + 1] << 8) |
		frameBuffer[ED_FRAME_COUNTER_OFFSET]
	);
}

export function readEDV5FrameCounter(frameBuffer) {
	return (
		(frameBuffer[ED_V5_FRAME_COUNTER_OFFSET + 1] << 8) |
		frameBuffer[ED_V5_FRAME_COUNTER_OFFSET]
	);
}

export function readEDV5SliceFrameCounter(frameBuffer) {
	return (
		(frameBuffer[ED_V5_SLICE_FRAME_COUNTER_OFFSET + 1] << 8) |
		frameBuffer[ED_V5_SLICE_FRAME_COUNTER_OFFSET]
	);
}

export function isValidEDV5SlicePacket(frameBuffer) {
	if (!frameBuffer || frameBuffer.length !== ED_V5_SLICE_FRAME_SIZE) {
		return false;
	}
	if (
		frameBuffer[0] !== ED_V5_SLICE_HEADER[0] ||
		frameBuffer[1] !== ED_V5_SLICE_HEADER[1]
	) {
		return false;
	}
	if (
		frameBuffer[ED_V5_SLICE_FRAME_SIZE - 2] !== ED_V5_SLICE_TAIL[0] ||
		frameBuffer[ED_V5_SLICE_FRAME_SIZE - 1] !== ED_V5_SLICE_TAIL[1]
	) {
		return false;
	}
	const frameType = frameBuffer[8];
	return (
		frameType === ED_V5_SLICE_TYPE_STATE || frameType === ED_V5_SLICE_TYPE_FIELD
	);
}

export function decodeEDV5SlicePacket(frameBuffer) {
	if (!isValidEDV5SlicePacket(frameBuffer)) {
		throw new Error('Invalid V5 slice packet');
	}

	const flags = frameBuffer[6];
	const frameType = frameBuffer[8];
	const shared = {
		frameCounter: readEDV5SliceFrameCounter(frameBuffer),
		gameStart: frameBuffer[4] >> 4,
		gameMode: frameBuffer[4] & 0x0f,
		gameModeState: frameBuffer[5] >> 4,
		playState: frameBuffer[5] & 0x0f,
		isPal: Boolean(flags & 0x01),
		isInvisible: Boolean(flags & 0x02),
		noNextPiece: Boolean(flags & 0x04),
		heldButtons: frameBuffer[7],
		frameType,
	};

	if (frameType === ED_V5_SLICE_TYPE_FIELD) {
		return {
			...shared,
			vramRow: frameBuffer[9],
			fieldSlice: frameBuffer.subarray
				? frameBuffer.subarray(10, 50)
				: frameBuffer.slice(10, 50),
		};
	}

	return {
		...shared,
		completedRowXClear: frameBuffer[9],
		completedRows: [
			frameBuffer[10],
			frameBuffer[11],
			frameBuffer[12],
			frameBuffer[13],
		],
		lines: bcdToDecimal(frameBuffer[14], frameBuffer[15]),
		level: frameBuffer[16],
		score:
			((frameBuffer[20] << 24) |
				(frameBuffer[19] << 16) |
				(frameBuffer[18] << 8) |
				frameBuffer[17]) >>>
			0,
		nextPieceOrientation: frameBuffer[21],
		tetriminoOrientation: frameBuffer[22],
		tetriminoX: frameBuffer[23],
		tetriminoY: frameBuffer[24],
		autoRepeatX: frameBuffer[25],
		seed: [frameBuffer[26], frameBuffer[27], frameBuffer[28]],
		heartsAndReady: frameBuffer[29],
	};
}

export class V5SliceAssembler {
	constructor() {
		this.field = new Uint8Array(200);
		this.reset();
	}

	reset() {
		this.field.fill(0);
		this.completedRowXClear = 0;
		this.completedRows = [0, 0, 0, 0];
		this.lines = 0;
		this.level = 0;
		this.score = 0;
		this.nextPieceOrientation = 0;
		this.tetriminoOrientation = 0;
		this.tetriminoX = 0;
		this.tetriminoY = 0;
		this.autoRepeatX = 0;
		this.seed = [0, 0, 0];
		this.heartsAndReady = 0;
		this.lastGameStart = null;
	}

	applyPacket(frameBuffer) {
		const decoded = decodeEDV5SlicePacket(frameBuffer);

		if (
			this.lastGameStart !== null &&
			decoded.gameStart !== this.lastGameStart
		) {
			this.field.fill(0);
		}
		this.lastGameStart = decoded.gameStart;

		if (decoded.frameType === ED_V5_SLICE_TYPE_FIELD) {
			if (decoded.vramRow >= 0) {
				const baseOffset = decoded.vramRow * 10;
				const slice = decoded.fieldSlice;
				for (let i = 0; i < slice.length; i++) {
					const offset = baseOffset + i;
					if (offset >= 200) break;
					this.field[offset] = TILE_ID_TO_NTC_BLOCK_ID.get(slice[i]) ?? 0;
				}
			}
		} else {
			this.completedRowXClear = decoded.completedRowXClear;
			this.completedRows = decoded.completedRows.slice();
			this.lines = decoded.lines;
			this.level = decoded.level;
			this.score = decoded.score;
			this.nextPieceOrientation = decoded.nextPieceOrientation;
			this.tetriminoOrientation = decoded.tetriminoOrientation;
			this.tetriminoX = decoded.tetriminoX;
			this.tetriminoY = decoded.tetriminoY;
			this.autoRepeatX = decoded.autoRepeatX;
			this.seed = decoded.seed.slice();
			this.heartsAndReady = decoded.heartsAndReady;
		}

		return {
			gameStart: decoded.gameStart,
			gameMode: decoded.gameMode,
			gameModeState: decoded.gameModeState,
			playState: decoded.playState,
			isPal: decoded.isPal,
			isInvisible: decoded.isInvisible,
			noNextPiece: decoded.noNextPiece,
			heldButtons: decoded.heldButtons,
			frameCounter: decoded.frameCounter,
			completedRowXClear: this.completedRowXClear,
			completedRows: this.completedRows.slice(),
			lines: this.lines,
			level: this.level,
			score: this.score,
			nextPieceOrientation: this.nextPieceOrientation,
			tetriminoOrientation: this.tetriminoOrientation,
			tetriminoX: this.tetriminoX,
			tetriminoY: this.tetriminoY,
			autoRepeatX: this.autoRepeatX,
			autoRepeatY: null,
			seed: this.seed.slice(),
			heartsAndReady: this.heartsAndReady,
			isReady:
				decoded.gameMode === GAME_MODE.LEVEL_MENU &&
				Boolean(this.heartsAndReady & 0xf0),
			T: null,
			J: null,
			Z: null,
			O: null,
			S: null,
			L: null,
			I: null,
			field: new Uint8Array(this.field),
		};
	}
}

export function decodeEDV5Packet(frameBuffer) {
	const flags = frameBuffer[2];
	const fieldSlice = frameBuffer.subarray
		? frameBuffer.subarray(23, 73)
		: frameBuffer.slice(23, 73);

	return {
		gameStart: frameBuffer[0] >> 4,
		gameMode: frameBuffer[0] & 0xf,
		gameModeState: frameBuffer[1] >> 4,
		playState: frameBuffer[1] & 0xf,
		isPal: Boolean(flags & 0x01),
		isInvisible: Boolean(flags & 0x02),
		noNextPiece: Boolean(flags & 0x04),
		completedRowXClear: frameBuffer[3],
		completedRows: [
			frameBuffer[4],
			frameBuffer[5],
			frameBuffer[6],
			frameBuffer[7],
		],
		lines: bcdToDecimal(frameBuffer[8], frameBuffer[9]),
		level: frameBuffer[10],
		score:
			((frameBuffer[14] << 24) |
				(frameBuffer[13] << 16) |
				(frameBuffer[12] << 8) |
				frameBuffer[11]) >>>
			0,
		nextPieceOrientation: frameBuffer[15],
		tetriminoOrientation: frameBuffer[16],
		tetriminoX: frameBuffer[17],
		tetriminoY: frameBuffer[18],
		frameCounter: readEDV5FrameCounter(frameBuffer),
		autoRepeatX: frameBuffer[21],
		autoRepeatY: null,
		heldButtons: frameBuffer[22],
		T: null,
		J: null,
		Z: null,
		O: null,
		S: null,
		L: null,
		I: null,
		field: unpackPackedPlayfield(fieldSlice),
	};
}

export function decodeEDPacket(frameBuffer) {
	if (frameBuffer.length === ED_V5_FRAME_SIZE) {
		return decodeEDV5Packet(frameBuffer);
	}

	const rawField = frameBuffer.subarray
		? frameBuffer.subarray(35, 235)
		: frameBuffer.slice(35, 235);

	return {
		gameStart: frameBuffer[0] >> 4,
		gameMode: frameBuffer[0] & 0xf,
		gameModeState: frameBuffer[1] >> 4,
		playState: frameBuffer[1] & 0xf,
		completedRowXClear: frameBuffer[2],
		completedRows: [
			frameBuffer[3],
			frameBuffer[4],
			frameBuffer[5],
			frameBuffer[6],
		],
		lines: bcdToDecimal(frameBuffer[7], frameBuffer[8]),
		level: frameBuffer[9],
		score:
			((frameBuffer[13] << 24) |
				(frameBuffer[12] << 16) |
				(frameBuffer[11] << 8) |
				frameBuffer[10]) >>>
			0,
		nextPieceOrientation: frameBuffer[14],
		tetriminoOrientation: frameBuffer[15],
		tetriminoX: frameBuffer[16],
		tetriminoY: frameBuffer[17],
		frameCounter: readEDFrameCounter(frameBuffer),
		autoRepeatX: frameBuffer[20],
		autoRepeatY: null,
		heldButtons: 0,
		isPal: false,
		isInvisible: false,
		noNextPiece: false,
		T: bcdToDecimal(frameBuffer[21], frameBuffer[22]),
		J: bcdToDecimal(frameBuffer[23], frameBuffer[24]),
		Z: bcdToDecimal(frameBuffer[25], frameBuffer[26]),
		O: bcdToDecimal(frameBuffer[27], frameBuffer[28]),
		S: bcdToDecimal(frameBuffer[29], frameBuffer[30]),
		L: bcdToDecimal(frameBuffer[31], frameBuffer[32]),
		I: bcdToDecimal(frameBuffer[33], frameBuffer[34]),
		field: mapPlayfieldTiles(rawField),
	};
}

export function isGymMemoryState(value) {
	return Boolean(
		value &&
		typeof value === 'object' &&
		!(value instanceof Uint8Array) &&
		!Array.isArray(value) &&
		'playState' in value
	);
}

// Mutates `field` in place to draw the active falling piece
export function embedCurrentPiece(field, x, y, orientationId, colorOffset = 0) {
	if (x == null || y == null) return;

	const blockColor = PIECE_ORIENTATION_TO_NTC_BLOCK_COLOR[orientationId];
	if (!blockColor) return;

	PIECE_ORIENTATION_TO_BLOCK_POSITIONS[orientationId].forEach(
		([offsetX, offsetY]) => {
			const index = (y + offsetY) * 10 + x + offsetX;
			if (index < 0 || index >= 200) return;
			field[index] = blockColor + colorOffset;
		}
	);
}

// Mutates `field` in place to apply symmetric center-out line-clear animation
export function applyClearAnimation(field, clearX, completedRows) {
	if (!completedRows || clearX == null || clearX < 0) return;
	const maxOffset = Math.min(clearX, 4);
	completedRows.forEach(rowIdx => {
		if (!rowIdx) return;

		const rowOffset = rowIdx * 10;
		for (let offsetX = maxOffset + 1; offsetX--;) {
			field[rowOffset + 4 - offsetX] = 0; // clear left
			field[rowOffset + 5 + offsetX] = 0; // clear right
		}
	});
}

// Collapse cleared rows out of `field` without mutating it, preserving cell values
export function collapseClearedRows(field, completedRows) {
	const cleared = new Set();
	if (completedRows) {
		for (let i = 0; i < completedRows.length; i++) {
			const rowIdx = completedRows[i];
			if (rowIdx > 0 && rowIdx < 20) {
				cleared.add(rowIdx);
			}
		}
	}
	if (cleared.size === 0) return null;

	const collapsed = new Array(200).fill(0);
	let dstRow = 19;
	for (let srcRow = 19; srcRow >= 0; srcRow--) {
		if (cleared.has(srcRow)) continue;
		const srcOff = srcRow * 10;
		const dstOff = dstRow * 10;
		for (let col = 0; col < 10; col++) {
			collapsed[dstOff + col] = field[srcOff + col];
		}
		dstRow--;
	}
	return collapsed;
}

// Pack up to 4 completed row indices (1..19) into 5-bit baseRow + 3-bit extraMask
export function encodeCompletedRows(completedRows) {
	if (!completedRows || !completedRows.length) {
		return { baseRow: 31, extraMask: 0 };
	}

	let baseRow = 31;
	for (let i = 0; i < completedRows.length; i++) {
		const row = completedRows[i];
		if (row > 0 && row < 20 && row < baseRow) {
			baseRow = row;
		}
	}

	if (baseRow === 31) {
		return { baseRow: 31, extraMask: 0 };
	}

	let extraMask = 0;
	for (let i = 0; i < completedRows.length; i++) {
		const row = completedRows[i];
		const diff = row - baseRow;
		if (diff >= 1 && diff <= 3) {
			extraMask |= 1 << (diff - 1);
		}
	}

	return { baseRow, extraMask };
}

// Unpack 5-bit baseRow + 3-bit extraMask back into a 4-element completedRows array
export function decodeCompletedRows(baseRow, extraMask) {
	if (baseRow == null || baseRow >= 20) {
		return [0, 0, 0, 0];
	}

	return [
		baseRow,
		extraMask & 1 ? baseRow + 1 : 0,
		extraMask & 2 ? baseRow + 2 : 0,
		extraMask & 4 ? baseRow + 3 : 0,
	];
}

// Stateless best-effort field projection (embeds piece when active; no prior lock snapshot)
export function projectMemoryFieldStateless(mem) {
	const field = Array.from(mem.field);
	if (mem.gameModeState === GAME_MODE_STATE.GAME_OVER) {
		return field;
	}
	switch (mem.playState) {
		case PLAY_STATE.ACTIVE:
		case PLAY_STATE.LOCK:
		case PLAY_STATE.SPAWN:
		case PLAY_STATE.CURTAIN:
			embedCurrentPiece(
				field,
				mem.tetriminoX,
				mem.tetriminoY,
				mem.tetriminoOrientation
			);
			break;
	}
	return field;
}

const V5_DEDUP_SCALAR_KEYS = [
	'is_pal',
	'is_invisible',
	'no_next_piece',
	'is_ready',
	'gameMode',
	'gameModeState',
	'playState',
	'score',
	'lines',
	'level',
	'autoRepeatX',
	'nextPieceOrientation',
	'tetriminoOrientation',
	'tetriminoX',
	'tetriminoY',
	'completedRowXClear',
	'heldButtons',
];

// Compare two V5 frames for producer deduplication, ignoring `ctime` and `frameCounter`
export function isSameV5Frame(a, b) {
	if (!a || !b || !a.memory || !b.memory) return false;
	if (a.gameid !== b.gameid) return false;

	const ma = a.memory;
	const mb = b.memory;

	for (let i = 0; i < V5_DEDUP_SCALAR_KEYS.length; i++) {
		const key = V5_DEDUP_SCALAR_KEYS[i];
		if (ma[key] !== mb[key]) return false;
	}

	const rowsA = ma.completedRows || [];
	const rowsB = mb.completedRows || [];
	for (let i = 0; i < 4; i++) {
		if ((rowsA[i] || 0) !== (rowsB[i] || 0)) return false;
	}

	const fieldA = ma.field;
	const fieldB = mb.field;
	if (!fieldA || !fieldB || fieldA.length !== fieldB.length) return false;
	for (let i = 0; i < fieldA.length; i++) {
		if (fieldA[i] !== fieldB[i]) return false;
	}

	return true;
}

/**
 * Stateful per-player projector that enriches decoded V5 memory frames into
 * legacy-compatible NTC frame objects (rendered clear animation, spawn DAS,
 * running piece counts) while preserving the raw `frame.memory` payload.
 */
export class MemoryFrameProjector {
	constructor() {
		this.reset();
	}

	reset() {
		this.gameid = null;
		this.lastCtime = null;
		this.previousPieceLockField = null;
		this.postClearField = null;
		this.pieceSpawnDas = 16;
		this.prevPlayState = null;
		this.pieceCounts = {
			T: 0,
			J: 0,
			Z: 0,
			O: 0,
			S: 0,
			L: 0,
			I: 0,
		};
	}

	_projectField(mem) {
		if (mem.gameModeState === GAME_MODE_STATE.GAME_OVER) {
			this.postClearField = null;
			return Array.from(mem.field);
		}
		switch (mem.playState) {
			case PLAY_STATE.ACTIVE:
			case PLAY_STATE.LOCK:
			case PLAY_STATE.CURTAIN: {
				this.postClearField = null;
				const field = Array.from(mem.field);
				embedCurrentPiece(
					field,
					mem.tetriminoX,
					mem.tetriminoY,
					mem.tetriminoOrientation
				);
				return field;
			}

			case PLAY_STATE.SPAWN: {
				const field = this.postClearField
					? this.postClearField.slice()
					: Array.from(mem.field);
				embedCurrentPiece(
					field,
					mem.tetriminoX,
					mem.tetriminoY,
					mem.tetriminoOrientation
				);
				return field;
			}

			case PLAY_STATE.CHECK_ROWS: {
				this.postClearField = null;
				return this.previousPieceLockField
					? this.previousPieceLockField.slice()
					: Array.from(mem.field);
			}

			case PLAY_STATE.CLEAR_ANIMATION: {
				if (this.previousPieceLockField) {
					// v5_slice streams the shifted stack across playStates 5..8, so hold the
					// collapsed board until ACTIVE instead of flashing stale pre-drop rows
					this.postClearField = collapseClearedRows(
						this.previousPieceLockField,
						mem.completedRows
					);
					const field = this.previousPieceLockField.slice();
					applyClearAnimation(field, mem.completedRowXClear, mem.completedRows);
					return field;
				}
				this.postClearField = null;
				return Array.from(mem.field);
			}

			case PLAY_STATE.UPDATE_SCORE:
			case PLAY_STATE.B_TYPE_CHECK:
			case PLAY_STATE.GARBAGE: {
				return this.postClearField
					? this.postClearField.slice()
					: Array.from(mem.field);
			}

			default:
				this.postClearField = null;
				return Array.from(mem.field);
		}
	}

	project(frame) {
		if (!frame || frame.version !== 5 || !frame.memory) {
			return frame;
		}

		const mem = frame.memory;

		if (
			frame.gameid !== this.gameid ||
			(this.lastCtime !== null &&
				frame.ctime != null &&
				frame.ctime < this.lastCtime)
		) {
			this.reset();
			this.gameid = frame.gameid;
		}

		if (frame.ctime != null) {
			this.lastCtime = frame.ctime;
		}

		const field = this._projectField(mem);

		if (mem.playState === PLAY_STATE.LOCK) {
			this.previousPieceLockField = field;
		} else if (mem.playState === PLAY_STATE.SPAWN) {
			this.pieceSpawnDas = mem.autoRepeatX ?? this.pieceSpawnDas;
		}

		const curPiece =
			PIECE_ORIENTATION_TO_PIECE[mem.tetriminoOrientation] ?? null;
		const previewPiece =
			PIECE_ORIENTATION_TO_PIECE[mem.nextPieceOrientation] ?? null;

		if (
			mem.gameMode === GAME_MODE.PLAY &&
			mem.gameModeState === GAME_MODE_STATE.PLAYING &&
			mem.playState === PLAY_STATE.ACTIVE &&
			this.prevPlayState !== PLAY_STATE.ACTIVE &&
			curPiece
		) {
			this.pieceCounts[curPiece] += 1;
		}

		this.prevPlayState = mem.playState;

		const isNotPlaying =
			mem.gameMode !== GAME_MODE.PLAY ||
			mem.gameModeState < GAME_MODE_STATE.PLAYING ||
			mem.gameModeState === GAME_MODE_STATE.PAUSE;

		return {
			...frame,
			score: isNotPlaying ? null : mem.score,
			lines: isNotPlaying ? null : mem.lines,
			level: isNotPlaying ? null : mem.level,
			preview: isNotPlaying ? null : previewPiece,
			cur_piece: curPiece,
			cur_piece_das: this.pieceSpawnDas,
			instant_das: mem.autoRepeatX,
			...this.pieceCounts,
			field,
		};
	}
}

/**
 * Direct-memory projector for Invisible Tetris views: renders the true `$0400`
 * locked stack dimmed (`cell + 3`) while keeping the active falling piece bright (`1..3`).
 */
export class InvisibleV5Projector {
	constructor() {
		this.reset();
	}

	reset() {
		this.gameid = null;
		this.lastCtime = null;
		this.previousLockField = null;
		this.postClearField = null;
	}

	projectField(frame) {
		const mem = frame.memory;

		if (
			frame.gameid !== this.gameid ||
			(this.lastCtime !== null &&
				frame.ctime != null &&
				frame.ctime < this.lastCtime)
		) {
			this.reset();
			this.gameid = frame.gameid;
		}

		if (frame.ctime != null) {
			this.lastCtime = frame.ctime;
		}

		const dimmedField = Array.from(mem.field, cell => (cell ? cell + 3 : 0));

		if (mem.gameModeState === GAME_MODE_STATE.GAME_OVER) {
			this.postClearField = null;
			return dimmedField;
		}

		switch (mem.playState) {
			case PLAY_STATE.ACTIVE:
			case PLAY_STATE.CURTAIN: {
				this.postClearField = null;
				const field = dimmedField.slice();
				embedCurrentPiece(
					field,
					mem.tetriminoX,
					mem.tetriminoY,
					mem.tetriminoOrientation
				);
				return field;
			}

			case PLAY_STATE.SPAWN: {
				const field = this.postClearField
					? this.postClearField.slice()
					: dimmedField.slice();
				embedCurrentPiece(
					field,
					mem.tetriminoX,
					mem.tetriminoY,
					mem.tetriminoOrientation
				);
				return field;
			}

			case PLAY_STATE.LOCK: {
				this.postClearField = null;
				const locked = dimmedField.slice();
				embedCurrentPiece(
					locked,
					mem.tetriminoX,
					mem.tetriminoY,
					mem.tetriminoOrientation,
					3
				);
				this.previousLockField = locked;

				const displayField = dimmedField.slice();
				embedCurrentPiece(
					displayField,
					mem.tetriminoX,
					mem.tetriminoY,
					mem.tetriminoOrientation
				);
				return displayField;
			}

			case PLAY_STATE.CHECK_ROWS: {
				this.postClearField = null;
				return this.previousLockField
					? this.previousLockField.slice()
					: dimmedField;
			}

			case PLAY_STATE.CLEAR_ANIMATION: {
				if (this.previousLockField) {
					this.postClearField = collapseClearedRows(
						this.previousLockField,
						mem.completedRows
					);
				} else {
					this.postClearField = null;
				}
				const field = this.previousLockField
					? this.previousLockField.slice()
					: dimmedField;
				applyClearAnimation(field, mem.completedRowXClear, mem.completedRows);
				return field;
			}

			case PLAY_STATE.UPDATE_SCORE:
			case PLAY_STATE.B_TYPE_CHECK:
			case PLAY_STATE.GARBAGE: {
				return this.postClearField ? this.postClearField.slice() : dimmedField;
			}

			default:
				this.postClearField = null;
				return dimmedField;
		}
	}
}
