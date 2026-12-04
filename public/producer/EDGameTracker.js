import BinaryFrame from '/js/BinaryFrame.js';
import {
	GAME_MODE,
	GAME_MODE_STATE,
	PLAY_STATE,
	decodeEDPacket,
	isGymMemoryState,
} from './MemoryFrame.js';

const PIECE_ORIENTATION_TO_PIECE = [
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

// prettier-ignore
const PIECE_ORIENTATION_TO_BLOCK_POSITIONS = [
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
const PIECE_ORIENTATION_TO_NTC_BLOCK_COLOR = [
	1, 1, 1, 1, // T
	2, 2, 2, 2, // J
	3, 3, // Z
	1, // O
	2, 2, // S
	3, 3, 3, 3, // L
	1, 1 // I
];

export default class EDGameTracker extends EventTarget {
	constructor() {
		super();

		this.gameid = 0;
		this.startTime = Date.now();
		this.pieceSpawnDas = 16;
		this.previousFrameFieldData = null;
		this.previousPieceLockField = null;

		this.maxFrameTimeDiff = 0;
		this.totalFrameDropped = 0;

		// bound methods
		this.processFrame = this.processFrame.bind(this);
	}

	// update field in place
	_embedCurrentPiece(field, x, y, orientationId) {
		const blockColor = PIECE_ORIENTATION_TO_NTC_BLOCK_COLOR[orientationId];

		if (!blockColor) return;

		PIECE_ORIENTATION_TO_BLOCK_POSITIONS[orientationId].forEach(
			([offsetX, offsetY]) => {
				const index = (y + offsetY) * 10 + x + offsetX;
				if (index < 0 || index >= 200) return;
				field[index] = blockColor;
			}
		);
	}

	// update field in place
	_setClearAnimation(field, clearX, completedRows) {
		completedRows.forEach(rowIdx => {
			if (!rowIdx) return;

			// clear blocks by symmetry from the center
			const rowOffset = rowIdx * 10;
			for (let offsetX = clearX + 1; offsetX--;) {
				field[rowOffset + 4 - offsetX] = 0; // clear left
				field[rowOffset + 5 + offsetX] = 0; // clear right
			}
		});
	}

	// return copy of the field array with current piece embedded and clear animation played
	_updateField(memState) {
		// playState:
		// 1 - process piece movements
		// 2 - lock tetrimino
		// 3 - check for rows
		// 4 - line clear animation
		// 5 - calculate score
		// 6 - b type goal check
		// 7 - process garbage
		// 8 - spawn next tetrimino

		// always make a copy
		let newField;

		switch (memState.playState) {
			case PLAY_STATE.ACTIVE:
			case PLAY_STATE.LOCK:
			case PLAY_STATE.SPAWN:
			case PLAY_STATE.CURTAIN: {
				newField = Array.from(memState.field);
				this._embedCurrentPiece(
					newField,
					memState.tetriminoX,
					memState.tetriminoY,
					memState.tetriminoOrientation
				);
				break;
			}

			case PLAY_STATE.CHECK_ROWS: {
				return this.previousPieceLockField
					? this.previousPieceLockField.slice()
					: Array.from(memState.field);
			}

			case PLAY_STATE.CLEAR_ANIMATION: {
				if (this.previousPieceLockField) {
					newField = this.previousPieceLockField.slice();
					this._setClearAnimation(
						newField,
						memState.completedRowXClear,
						memState.completedRows
					);
				} else {
					newField = Array.from(memState.field);
				}
				break;
			}

			default: {
				newField = Array.from(memState.field);
			}
		}

		return newField;
	}

	_emitNullFrame(frameCounter) {
		if (this.previousFrameFieldData) {
			// Adjust frame counter to carry on reporting dropped frames correctly
			this.previousFrameFieldData.frameCounter = frameCounter;
		}
		performance.mark('extract_data_end');

		// bit gross to send a null event... we do it to have the perf metric still work...
		this.dispatchEvent(
			new CustomEvent('frame', {
				detail: null,
			})
		);
	}

	processFrame(frameInput) {
		performance.mark('extract_data_start');

		const ctime = Date.now() - this.startTime; // record ctime as early as possible
		const mem = isGymMemoryState(frameInput)
			? frameInput
			: decodeEDPacket(frameInput);

		const fieldUpdateData = {
			gameStart: mem.gameStart,
			gameMode: mem.gameMode,
			gameModeState: mem.gameModeState,
			ctime,
			playState: mem.playState,
			frameCounter: mem.frameCounter,
			completedRowXClear: mem.completedRowXClear,
			completedRows: mem.completedRows,
			tetriminoX: mem.tetriminoX,
			tetriminoY: mem.tetriminoY,
			tetriminoOrientation: mem.tetriminoOrientation,
			field: mem.field,
			lines: mem.lines,
			score: mem.score,
		};

		if (this.previousFrameFieldData) {
			let frameCounterDiff =
				mem.frameCounter - this.previousFrameFieldData.frameCounter;
			if (frameCounterDiff < 0) frameCounterDiff += 1 << 16; // accounts for 16 bit rollover
			if (frameCounterDiff !== 1) {
				const framesDropped = frameCounterDiff - 1;
				this.totalFrameDropped += framesDropped;
				console.warn(
					`Dropped ${framesDropped} frame(s): ${this.previousFrameFieldData.frameCounter} -> ${mem.frameCounter}`
				);
			}

			const timeDiff = ctime - this.previousFrameFieldData.ctime;
			if (timeDiff > this.maxFrameTimeDiff) {
				this.maxFrameTimeDiff = timeDiff;
			}
		}

		const pieceSum = mem.T + mem.J + mem.Z + mem.O + mem.S + mem.L + mem.I;

		if (
			mem.gameMode === GAME_MODE.PLAY &&
			(mem.gameModeState === GAME_MODE_STATE.INIT_BACKGROUND ||
				mem.gameModeState === GAME_MODE_STATE.INIT_STATE)
		) {
			this.previousFrameFieldData = fieldUpdateData;
			performance.mark('extract_data_end');
			this.dispatchEvent(new CustomEvent('frame', { detail: null }));
			return;
		}

		if (
			this.gameid === 0 &&
			mem.gameMode === GAME_MODE.PLAY &&
			mem.gameModeState === GAME_MODE_STATE.PAUSE
		) {
			this.previousFrameFieldData = fieldUpdateData;
			performance.mark('extract_data_end');
			this.dispatchEvent(new CustomEvent('frame', { detail: null }));
			return;
		}

		if (
			mem.gameMode === GAME_MODE.PLAY &&
			mem.gameModeState !== GAME_MODE_STATE.PAUSE
		) {
			const prev = this.previousFrameFieldData;
			const gameStartChanged =
				mem.gameStart != null &&
				prev?.gameStart != null &&
				mem.gameStart !== prev.gameStart;
			const isNewGameTransition =
				(prev && prev.gameMode !== GAME_MODE.PLAY) ||
				(prev && prev.gameModeState <= GAME_MODE_STATE.INIT_STATE) ||
				gameStartChanged;

			if (isNewGameTransition) {
				if (pieceSum !== 1) {
					// new game detected BUT previous game data still in system, ignore frame
					this._emitNullFrame(mem.frameCounter);
					return;
				}
				// new game starts!
				this.gameid += 1;
				this.previousPieceLockField = null;
			} else if (this.gameid === 0) {
				// Connected mid-game (or unpaused after connecting while paused): adopt the in-progress game
				this.gameid += 1;
				this.previousPieceLockField = null;
			}
		}

		const ntcField = this._updateField(mem);

		if (mem.playState === PLAY_STATE.LOCK) {
			this.previousPieceLockField = ntcField;
		} else if (mem.playState === PLAY_STATE.SPAWN) {
			// piece spawn, record das value
			this.pieceSpawnDas = mem.autoRepeatX;
		}

		const ntcFrameData = {
			// classic data
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			gameid: this.gameid,
			ctime,
			lines: mem.lines,
			level: mem.level,
			score: mem.score,
			T: mem.T,
			J: mem.J,
			Z: mem.Z,
			O: mem.O,
			S: mem.S,
			L: mem.L,
			I: mem.I,
			preview: PIECE_ORIENTATION_TO_PIECE[mem.nextPieceOrientation],
			field: ntcField,

			// das trainer data - should probably not report... might confuse views 😰
			cur_piece: PIECE_ORIENTATION_TO_PIECE[mem.tetriminoOrientation],
			cur_piece_das: this.pieceSpawnDas,
			instant_das: mem.autoRepeatX,

			// non NTC frame fields, but returned for informational display
			_gameStart: mem.gameStart,
			_gameMode: mem.gameMode,
			_gameModeState: mem.gameModeState,
			_playState: mem.playState,
			_frameCounter: mem.frameCounter,
			_completedRowXClear: mem.completedRowXClear,
			_completedRow0: mem.completedRows[0],
			_completedRow1: mem.completedRows[1],
			_completedRow2: mem.completedRows[2],
			_completedRow3: mem.completedRows[3],
			_tetriminoX: mem.tetriminoX,
			_tetriminoY: mem.tetriminoY,
			_tetriminoOrientation: mem.tetriminoOrientation,
			_nextPieceOrientation: mem.nextPieceOrientation,
		};

		if (mem.autoRepeatY != null) {
			ntcFrameData._autoRepeatY = mem.autoRepeatY;
		}

		// Adjust the frame data if needed to account for pause, menu, etc...
		if (
			mem.gameMode !== GAME_MODE.PLAY ||
			mem.gameModeState === GAME_MODE_STATE.PAUSE
		) {
			Object.assign(ntcFrameData, {
				lines: null,
				_lines: ntcFrameData.lines,
				level: null,
				_level: ntcFrameData.level,
				score: null,
				_score: ntcFrameData.score,
				preview: null,
				_preview: ntcFrameData.preview,
			});
		}

		// add perf stats last
		Object.assign(ntcFrameData, {
			_maxFrameTimeDiff: this.maxFrameTimeDiff,
			_totalFramesDropped: this.totalFrameDropped,
		});

		this.previousFrameFieldData = fieldUpdateData;

		performance.mark('extract_data_end');

		this.dispatchEvent(
			new CustomEvent('frame', {
				detail: ntcFrameData,
			})
		);
	}
}
