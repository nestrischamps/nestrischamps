import BinaryFrame from '/js/BinaryFrame.js';
import {
	GAME_MODE,
	GAME_MODE_STATE,
	PLAY_STATE,
	PIECE_ORIENTATION_TO_PIECE,
	decodeEDPacket,
	isGymMemoryState,
	embedCurrentPiece,
	applyClearAnimation,
	collapseClearedRows,
} from '../js/MemoryFrame.js';

export default class EDGameTracker extends EventTarget {
	constructor() {
		super();

		this.gameid = 0;
		this.startTime = Date.now();
		this.pieceSpawnDas = 16;
		this.previousFrameFieldData = null;
		this.previousPieceLockField = null;
		this.postClearField = null;

		this.maxFrameTimeDiff = 0;
		this.totalFrameDropped = 0;

		// bound methods
		this.processFrame = this.processFrame.bind(this);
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

		if (memState.gameModeState === GAME_MODE_STATE.GAME_OVER) {
			this.postClearField = null;
			return Array.from(memState.field);
		}

		switch (memState.playState) {
			case PLAY_STATE.ACTIVE:
			case PLAY_STATE.LOCK:
			case PLAY_STATE.CURTAIN: {
				this.postClearField = null;
				newField = Array.from(memState.field);
				embedCurrentPiece(
					newField,
					memState.tetriminoX,
					memState.tetriminoY,
					memState.tetriminoOrientation
				);
				break;
			}

			case PLAY_STATE.SPAWN: {
				newField = this.postClearField
					? this.postClearField.slice()
					: Array.from(memState.field);
				embedCurrentPiece(
					newField,
					memState.tetriminoX,
					memState.tetriminoY,
					memState.tetriminoOrientation
				);
				break;
			}

			case PLAY_STATE.CHECK_ROWS: {
				this.postClearField = null;
				return this.previousPieceLockField
					? this.previousPieceLockField.slice()
					: Array.from(memState.field);
			}

			case PLAY_STATE.CLEAR_ANIMATION: {
				if (this.previousPieceLockField) {
					// v5_slice streams the shifted stack across playStates 5..8, so hold the
					// collapsed board until ACTIVE instead of flashing stale pre-drop rows
					this.postClearField = collapseClearedRows(
						this.previousPieceLockField,
						memState.completedRows
					);
					newField = this.previousPieceLockField.slice();
					applyClearAnimation(
						newField,
						memState.completedRowXClear,
						memState.completedRows
					);
				} else {
					this.postClearField = null;
					newField = Array.from(memState.field);
				}
				break;
			}

			case PLAY_STATE.UPDATE_SCORE:
			case PLAY_STATE.B_TYPE_CHECK:
			case PLAY_STATE.GARBAGE: {
				return this.postClearField
					? this.postClearField.slice()
					: Array.from(memState.field);
			}

			default: {
				this.postClearField = null;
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

		const hasPieceStats = mem.T != null;
		const pieceSum = hasPieceStats
			? mem.T + mem.J + mem.Z + mem.O + mem.S + mem.L + mem.I
			: null;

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
				const staleNewGameState = hasPieceStats
					? pieceSum !== 1
					: mem.gameModeState !== GAME_MODE_STATE.PLAYING || mem.score !== 0;
				if (staleNewGameState) {
					// new game detected BUT previous game data still in system, ignore frame
					this._emitNullFrame(mem.frameCounter);
					return;
				}
				// new game starts!
				this.gameid += 1;
				this.previousPieceLockField = null;
				this.postClearField = null;
			} else if (this.gameid === 0) {
				// Connected mid-game (or unpaused after connecting while paused): adopt the in-progress game
				this.gameid += 1;
				this.previousPieceLockField = null;
				this.postClearField = null;
			}
		}

		const ntcField = this._updateField(mem);

		if (mem.playState === PLAY_STATE.LOCK) {
			this.previousPieceLockField = ntcField;
		} else if (mem.playState === PLAY_STATE.SPAWN) {
			// piece spawn, record das value
			this.pieceSpawnDas = mem.autoRepeatX;
		}

		const heldButtons = mem.heldButtons ?? 0;
		const isReady = Boolean(
			mem.isReady ??
			(mem.gameMode === GAME_MODE.LEVEL_MENU &&
				Boolean((mem.heartsAndReady ?? 0) & 0xf0))
		);

		const ntcFrameData = {
			version: 5,
			subtype: 0,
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

			memory: {
				is_pal: Boolean(mem.isPal),
				is_invisible: Boolean(mem.isInvisible),
				no_next_piece: Boolean(mem.noNextPiece),
				is_ready: isReady,
				gameMode: mem.gameMode,
				gameModeState: mem.gameModeState,
				playState: mem.playState,
				frameCounter: mem.frameCounter,
				score: mem.score,
				lines: mem.lines,
				level: mem.level,
				autoRepeatX: mem.autoRepeatX,
				nextPieceOrientation: mem.nextPieceOrientation,
				tetriminoOrientation: mem.tetriminoOrientation,
				tetriminoX: mem.tetriminoX,
				tetriminoY: mem.tetriminoY,
				completedRowXClear: mem.completedRowXClear,
				completedRows: mem.completedRows,
				heldButtons,
				field: mem.field,
			},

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
			_heldButtons: heldButtons,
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
