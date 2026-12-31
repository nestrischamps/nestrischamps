// Minimum amount of game tracking to do server side to be able to report games
import ArrayView from './ArrayView.js';
import BinaryFrame from '../js/BinaryFrame.js';
import { GAME_MODE_STATE, PLAY_STATE } from '../js/MemoryFrame.js';
import Board from './Board.js';
import { peek } from './utils.js';
import {
	createEmptyAccuracy,
	evaluateMoveRating,
	getAccuracyFromMeanLoss,
} from './accuracy.js';
import {
	PIECES,
	DROUGHT_PANIC_THRESHOLD,
	SCORE_BASES,
	DAS_THRESHOLDS,
	RUNWAY,
	TRANSITIONS,
	EFF_LINE_VALUES,
	CLEAR_ANIMATION_NUM_FRAMES,
	getRunway,
	getEfficiencyRatio,
} from './constants.js';

const ALL_POSSIBLE_NEGATIVE_DIFFS = [
	-2, -4, -6, -8, -10, -12, -16, -18, -20, -24, -30, -32, -40,
];

const CLEAR_DIFFS = [
	[-2, -4, -6, -8, -10],
	[-4, -8, -12, -16, -20],
	[-6, -12, -18, -24, -30],
	[-8, -16, -24, -32, -40],
];

const CLEAR_TYPES = [1, 2, 3, 4];
const POINT_TYPES = [...CLEAR_TYPES, 'drops'];

function createEmptyIConversion() {
	return {
		tetrises: 0,
		triples: 0,
		doubles: 0,
		singles: 0,
		burns: 0,
		stacked: 0,
		i_pieces: 0,
		rate: null,
		drought_i_pieces: 0,
		drought_tetrises: 0,
		drought_rate: null,
	};
}

function isValidPreSpawnField(prevField, spawnField) {
	if (
		!prevField ||
		!spawnField ||
		prevField.length !== 200 ||
		spawnField.length !== 200
	) {
		return false;
	}

	let added = 0;
	let removed = 0;

	for (let i = 0; i < 200; i++) {
		const had = Boolean(prevField[i]);
		const has = Boolean(spawnField[i]);
		if (!had && has) added++;
		else if (had && !has) removed++;
	}

	return removed === 0 && added >= 1 && added <= 4;
}

function get(obj, path) {
	try {
		return path.split('.').reduce((acc, prop) => acc[prop], obj);
	} catch (_err) {
		return;
	}
}

function fuzzyBinarySearchWithLowerBias(array, path, target_value) {
	const last_entry = peek(array);

	// one check for last frame first
	if (get(last_entry, path) <= target_value) {
		return last_entry;
	}

	let left = 0;
	let right = array.length - 1;
	let mid;

	while (left <= right) {
		mid = Math.round((left + right) / 2);

		if (mid === left) break;

		const value = get(array[mid], path);

		if (value === target_value) break;

		if (value < target_value) {
			left = mid; // mid could still be the desired entry, so we do NOT apply the usual + 1
		} else {
			right = mid - 1; // mid CANNOT be the desired entry, so we apply the usual - 1
		}
	}

	return array[mid];
}

const DEFAULT_OPTIONS = {
	usePieceStats: false,
	seekableFrames: false,
};

export default class BaseGame {
	constructor(options) {
		this.options = {
			...DEFAULT_OPTIONS,
			...options,
		};

		this.start_ts = 0;
		this.duration = 0;
		this.data = null;
		this.over = false;
		this.num_frames = 0;
		this.frames = [];
	}

	// Declare events
	// TODO: change callbacks to emit events instead
	onValidFrame() {}
	onScore() {}
	onPiece() {}
	onLines() {}
	onLevel() {}
	onDasLoss() {}
	onTransition() {}
	onTransitionWarning() {}
	onKillScreen() {}
	onDroughtStart() {}
	onDroughtEnd() {}
	onGameStart() {}
	onGameOver() {}
	onNewGame() {}
	onCurtainDown() {}
	onTetris(_full_rows) {}
	onMoveRating() {}

	end() {
		if (!this.over) {
			this._doGameOver();
		}
	}

	setFrame(frame) {
		if (frame.score === null || frame.lines === null || frame.level === null) {
			// not in game
			return;
		}

		if (!this.data) {
			// Game initialization frame - Assume good
			this._doStartGame(frame);
			return;
		}

		if (frame.gameid != this.gameid) {
			this.end();
			this.onNewGame(frame);
			return;
		}

		if (this.over) {
			if (this.no_curtain_top_out) {
				return;
			}

			if (!this.curtain_falling) {
				return;
			}
		}

		if (this.num_frames > 0 && this.start_ctime !== undefined) {
			this.duration = frame.ctime - this.start_ctime;
		}

		// Warning: order of the 3 operations below matters!
		const score_events = this._checkScore(frame);
		const piece_events = this._checkPiece(frame);
		const last_frame = this._addFrame(frame);

		// Check for das loss
		if (last_frame.raw.instant_das === 0 && this.pieces.length >= 1) {
			peek(this.pieces).das_loss = true;
		}

		// Fire events as needed
		if (score_events) {
			peek(this.points).frame = last_frame;
			this.onScore(last_frame);
			if (score_events.lines) {
				peek(this.clears).frame = last_frame;
				this.onLines(last_frame);
			}
			if (score_events.level) this.onLevel(last_frame);
			if (score_events.transition) this.onTransition(last_frame);
			if (score_events.transition_warning)
				this.onTransitionWarning(score_events.transition_warning);
		}

		if (piece_events) {
			peek(this.pieces).frame = last_frame;
			this.onPiece(last_frame);
			if (piece_events.drought_start) this.onDroughtStart(last_frame);
			if (piece_events.drought_end) this.onDroughtEnd(last_frame);
		}

		// Check board for gameover event (curtain is falling)
		if (!this.over) {
			if (this._isCurtainFalling(frame)) {
				this.curtain_falling = true;
				this.end();

				if (this._getNumBlocks(frame) >= 200) {
					this.curtain_falling = false;
					this.onCurtainDown();
				}
			} else if (
				frame.memory?.playState === PLAY_STATE.CURTAIN ||
				frame.memory?.gameModeState === GAME_MODE_STATE.GAME_OVER
			) {
				this.no_curtain_top_out = true;
				this.end();
			} else if (this._isNoCurtainTopOut(frame)) {
				this.no_curtain_top_out = true;
				this.end();
			}
		}

		this.onValidFrame(last_frame);
	}

	_doStartGame(frame) {
		this.gameid = frame.gameid;
		this.start_ctime = frame.ctime;
		this.start_ts = Date.now();
		this.is_classic_rom = frame.game_type === BinaryFrame.GAME_TYPE.CLASSIC;

		this.points = [];
		this.clears = [];
		this.pieces = [];

		this.array_views = {
			pieces: [],
			points: [],
			clears: [],
		};

		this.num_frames = 0;

		// this.data is used to track game stats and data as they progress
		// snapshots of them will be stored in frames as needed
		this.data = {
			start_level: frame.level,

			lines: frame.lines,
			level: frame.level,
			field: frame.field,

			running_stats: {
				tetris_rate: 0,
				efficiency: 0,
				burn: 0,
			},

			score: {
				current: frame.score,
				tr_runway:
					frame.score + getRunway(frame.level, RUNWAY.TRANSITION, frame.lines),
				normalized: 0,
				transition: null,

				runways: {
					LV19: frame.score + getRunway(frame.level, RUNWAY.LV19, frame.lines),
					LV29: frame.score + getRunway(frame.level, RUNWAY.LV29, frame.lines),
					LV39: frame.score + getRunway(frame.level, RUNWAY.LV39, frame.lines),
				},
				projections: {
					LV19: frame.score + getRunway(frame.level, RUNWAY.LV19, frame.lines),
					LV29: frame.score + getRunway(frame.level, RUNWAY.LV29, frame.lines),
					LV39: frame.score + getRunway(frame.level, RUNWAY.LV39, frame.lines),
				},

				// for comaptibility with old layouts
				runway: frame.score + getRunway(frame.level, RUNWAY.LV29, frame.lines),
				projection:
					frame.score + getRunway(frame.level, RUNWAY.LV29, frame.lines),
			},

			i_droughts: {
				count: 0,
				cur: 0,
				last: 0,
				max: 0,
			},

			das: {
				cur: -1,
				total: 0, // running total, used for average computation
				avg: 0,
				great: 0,
				ok: 0,
				bad: 0,
			},

			pieces: {
				count: 0,
			},

			clears: {},

			points: {
				drops: {
					count: 0, // "count" is a bad name
					percent: 0,
				},
			},

			num_blocks: this._getNumBlocks(frame),
			accuracy: createEmptyAccuracy(),
		};

		PIECES.forEach(name => {
			this.data.pieces[name] = {
				count: 0,
				percent: 0,
				drought: 0,
				max_drought: 0,
				indexes: [],
			};

			this.array_views[name] = [];
		});

		[1, 2, 3, 4].forEach(name => {
			this.data.clears[name] = {
				count: 0,
				lines: 0,
				percent: 0,
			};

			this.data.points[name] = {
				count: 0,
				percent: 0,
			};
		});

		this._recordPointEvent();
		peek(this.points).frame = this._addFrame(frame);

		// custom "funny" logic to handle start of the game
		if (this.options.usePieceStats) {
			this.pending_piece = false;
		} else {
			this.pending_piece = this.data.num_blocks != 0;
		}

		this.pending_score = false;
		this.pending_score_piece = null;
		this.pending_pure_field = null;
		this.pending_pre_spawn_candidate = null;
		this.clear_animation_remaining_frames = 0;
		this.full_rows = [];
		this.last_negative_diff = null;

		this.transition_lines = TRANSITIONS[frame.level] || 0;
		this.transition_warnings = [30, 20, 10]
			.map(diff => this.transition_lines - diff)
			.filter(lines => lines > frame.lines);

		this.onGameStart();
	}

	_doGameOver() {
		if (this.over) return;

		const last_frame = peek(this.frames);

		this.over = true;
		this.end_ts = Date.now();
		this.end_ctime = last_frame?.ctime || this.end_ts;

		// pin runway and projection scores

		const death_score = this.data.score.current;

		this.data.score.runway = this.data.score.projection = death_score;

		if (!this.data.score.transition) {
			this.data.score.tr_runway = death_score;
		}

		// we cannot just assign to all thresholds, because the thresholds may have been passed and are already locked
		// same behaviour as for the transition
		this.data.score.runways = { ...this.data.score.runways };
		this.data.score.projections = { ...this.data.score.projections };

		const last_point_evt = peek(last_frame?.points || []);

		if (last_point_evt) {
			last_point_evt.score.runway = death_score;
			last_point_evt.score.projection = death_score;
			last_point_evt.score.tr_runway = this.data.score.tr_runway;
		}

		// pin the runway to whatever the final score is
		for (const threshold_level of [39, 29, 19]) {
			if (this.data.level >= threshold_level) break;

			this.data.score.projections[`LV${threshold_level}`] =
				this.data.score.runways[`LV${threshold_level}`] = death_score;

			if (!last_point_evt) continue;

			last_point_evt.score.projections[`LV${threshold_level}`] =
				last_point_evt.score.runways[`LV${threshold_level}`] = death_score;
		}

		this.onGameOver(last_frame);
	}

	_isSameField(data) {
		if (this.animation_data) {
			return data.field.every(
				(cell, idx) => cell === this.animation_data.field[idx]
			);
		} else {
			return data.field.every((cell, idx) => cell === this.data.field[idx]);
		}
	}

	_isCurtainFalling(data) {
		return this._isRowFull(data.field, 0);
	}

	_isNoCurtainTopOut(data) {
		// topped out if:
		// 1. all rows have blocks
		// 2. top row hasn't changed over some frames
		// 3. 1150ms of nothing new happening

		for (let rowidx = 0; rowidx < 20; rowidx++) {
			if (this._isRowEmpty(data.field, rowidx)) {
				this.pending_topout = false;
				this.pending_topout_start_ts = 0;

				return false;
			}
		}

		if (!this.pending_topout) {
			// first frame of potential top out - record top 2 rows for later
			this.pending_topout = data.field.slice(0, 20);
			this.pending_topout_start_ts = data.ctime;

			return false;
		}

		if (
			!this.pending_topout.every((cell, idx) => !(!cell ^ !data.field[idx]))
		) {
			// top 2 rows have changed, record current top 2 rows as new state of potential top out again
			this.pending_topout = data.field.slice(0, 20);
			this.pending_topout_start_ts = data.ctime;

			return false;
		}

		if (data.ctime - this.pending_topout_start_ts < 1150) {
			// We wait till 1.150 seconds have elapsed
			return false;
		}

		return true;
	}

	_isRowFull(field, rowIdx = 0) {
		for (let colIdx = 10; colIdx--;) {
			if (!field[rowIdx * 10 + colIdx]) return false;
		}
		return true;
	}

	_isRowEmpty(field, rowIdx) {
		for (let colIdx = 10; colIdx--;) {
			if (field[rowIdx * 10 + colIdx]) return false;
		}
		return true;
	}

	_getNumBlocks(data) {
		return data.field.reduce((acc, cell) => acc + (cell ? 1 : 0), 0);
	}

	_getNumPieces(data) {
		return PIECES.reduce((acc, p) => acc + (data[p] || 0), 0);
	}

	_addFrame(data) {
		const frame = {
			idx: this.num_frames,
			raw: data,

			pieces: this.array_views.pieces,
			points: this.array_views.points,
			clears: this.array_views.clears,

			in_clear_animation: this.clear_animation_remaining_frames >= 0,
		};

		this.frames.push(frame);
		this.num_frames++;

		if (!this.options.seekableFrames && this.frames.length > 2) {
			this.frames.shift();
		}

		return frame;
	}

	_checkScore(data) {
		if (this.pending_score) {
			this.pending_score = false;
			const clearPiece = this.pending_score_piece;
			this.pending_score_piece = null;
			return this._doScore(data, clearPiece);
		}

		let score_changed;

		if (data.score === 999999) {
			score_changed = data.lines != this.data.lines;
		} else if (data.score >= 1600000) {
			// if data.score reads over 1.6M, score OCR is 7-digits. We can do a simple score comparison to detect changes
			score_changed = data.score != this.data.score.current;
		} else {
			// Assume 1.6M rollovers must be accounted for
			const high_score = this.data.score.current / 1600000;

			if (high_score >= 1) {
				score_changed = data.score != this.data.score.current % 1600000;
			} else {
				score_changed = data.score != this.data.score.current;
			}
		}

		if (score_changed) {
			if (data.memory) {
				return this._doScore(data);
			}
			this.pending_score = true;
			this.pending_score_piece = peek(this.pieces) || null;
		}
	}

	_doScore(data, clearPiece = peek(this.pieces)) {
		const events = {
			transition: false,
			transition_warning: false,
			level: false,
			lines: false,
		};

		const cleared = data.lines - this.data.lines;
		const lines_score = (SCORE_BASES[cleared] || 0) * (data.level + 1);

		let real_score = data.score;

		if (
			data.score === 999999 &&
			this.data.score.current + lines_score >= 999999
		) {
			// Compute score beyond maxout
			real_score = this.data.score.current + lines_score;
		} else if (
			data.score < this.data.score.current &&
			data.score < 1600000 // if data.score reads over 1.6M, score OCR is 7-digits, and so 1.6M rollovers do not apply. We ignore the weird reading and accept data.score as-is. Should we exit even?
		) {
			const num_wraps = Math.floor(
				(this.data.score.current + lines_score) / 1600000
			);

			if (num_wraps >= 1) {
				// Using Hex score Game Genie code XNEOOGEX
				// The GG code makes the score display wrap around to 0
				// when reaching 1,600,000. We correct accordingly here.
				real_score = 1600000 * num_wraps + data.score;
			} else {
				// weird reading (score goes lower than it was)
				// but we do nothing and will accept it anyway
			}
		}

		const score_increment = real_score - this.data.score.current;

		this.data.points.drops.count += Math.max(0, score_increment - lines_score);
		this.data.lines = data.lines;

		// point event to track snapshot of state
		// when score changes, lines may have changed
		if (cleared) {
			events.lines = true;
			if (cleared > 0 && cleared <= 4) {
				this.data.score.normalized += EFF_LINE_VALUES[cleared] * cleared;

				// update lines stats for clearing type (single, double, etc...)
				this.data.clears[cleared].count += 1;
				this.data.clears[cleared].lines += cleared;

				// update points stats for clearing type (single, double, etc...)
				this.data.points[cleared].count += lines_score;

				// update percentages for all clear types
				CLEAR_TYPES.forEach(clear_type => {
					const clear_stats = this.data.clears[clear_type];
					clear_stats.percent = clear_stats.lines / data.lines;
				});
			} else {
				console.warn(`Invalid clear: ${cleared} lines`);
			}

			this.data.running_stats.tetris_rate = this.data.clears[4].percent;
			this.data.running_stats.efficiency =
				this.data.score.normalized / data.lines;

			if (cleared === 4) {
				this.data.running_stats.burn = 0;
			} else {
				this.data.running_stats.burn += cleared;
			}

			if (
				this.data.score.transition === null &&
				this.transition_warnings.length &&
				data.lines > this.transition_warnings[0]
			) {
				this.transition_warnings.shift();
				events.transition_warning = this.transition_lines - data.lines;
			}

			// when line changes, level may have changed
			if (data.level != this.data.level) {
				events.level = true;
				this.data.level = data.level;

				// pin transition runway to actual transition value
				if (this.data.score.transition === null) {
					events.transition = true;
					this.data.score.transition = real_score;
					this.data.score.tr_runway = real_score;
				}

				// pin crossing threshold runways to actual values when they got there
				for (const threshold_level of [19, 29, 39]) {
					if (data.level != threshold_level) continue;

					// make a copy of the objects to avoid polluting the previous data points
					this.data.score.runways = { ...this.data.score.runways };
					this.data.score.projections = { ...this.data.score.projections };

					// warning: encapsulation is broken here, we know the format of the threshold types
					this.data.score.runways[`LV${threshold_level}`] = real_score;
					this.data.score.projections[`LV${threshold_level}`] = real_score;

					// only one level can match, no need to iterate further
					break;
				}
			} else if (this.data.score.transition === null) {
				this.data.score.tr_runway =
					real_score +
					getRunway(this.data.start_level, RUNWAY.TRANSITION, data.lines);
			}

			this._recordLineClearEvent(cleared, clearPiece);
		}

		// update point percentages for all point types
		POINT_TYPES.forEach(point_type => {
			const point_stats = this.data.points[point_type];
			point_stats.percent = point_stats.count / real_score;
		});

		// update score
		this.data.score.current = real_score;

		const projection_ratio = this.data.running_stats.efficiency / 300;

		// make copies of all the runways and projections
		this.data.score.runways = { ...this.data.score.runways };
		this.data.score.projections = { ...this.data.score.projections };

		for (const threshold_level of [19, 29, 39]) {
			if (this.data.level >= threshold_level) continue;

			// current level is below the threshold
			const remaining_runway = getRunway(
				this.data.start_level,
				RUNWAY[`LV${threshold_level}`],
				data.lines
			);
			this.data.score.runways[`LV${threshold_level}`] =
				real_score + remaining_runway;
			this.data.score.projections[`LV${threshold_level}`] =
				real_score + Math.round(remaining_runway * projection_ratio);
		}

		// compatibility with old layouts
		if (this.data.level < 29) {
			this.data.score.runway = this.data.score.runways.LV29;
			this.data.score.projection = this.data.score.projections.LV29;
		} else {
			this.data.score.runway = this.data.score.projection = real_score;
		}

		// record point event with snapshot of all data
		this._recordPointEvent(cleared);

		return events;
	}

	_recordPointEvent(cleared = 0) {
		const evt = {
			cleared,
			score: { ...this.data.score },
			points: POINT_TYPES.reduce((acc, type) => {
				acc[type] = { ...this.data.points[type] };
				return acc;
			}, {}),
		};
		this.points.push(evt);
		this.array_views.points = new ArrayView(this.points);
	}

	_recordLineClearEvent(cleared, clearPiece = peek(this.pieces)) {
		const evt = {
			...this.data.running_stats,
			index: this.clears.length,
			cleared,
			clears: CLEAR_TYPES.reduce((acc, type) => {
				acc[type] = { ...this.data.clears[type] };
				return acc;
			}, {}),
		};
		this.clears.push(evt);
		this.array_views.clears = new ArrayView(this.clears);

		// record the fact that the clearing piece caused a clear event
		// warning: this assume order; score/clear events MUST ALWAYS BE processed before checking pieces
		if (clearPiece) {
			clearPiece.clear = evt;
		}
	}

	_checkPiece(data) {
		if (this.pending_prior_preview) {
			if (data.preview) {
				this.prior_preview = data.preview;
			}
			this.pending_prior_preview = false;
		}

		if (this.pending_piece) {
			if (!(this.is_classic_rom && this.options.usePieceStats) && !data.preview)
				return;

			let pure_field = this.pending_pure_field;
			if (
				!pure_field &&
				this.pending_pre_spawn_candidate &&
				isValidPreSpawnField(this.pending_pre_spawn_candidate, data.field)
			) {
				pure_field = this.pending_pre_spawn_candidate;
			}
			this.pending_pure_field = null;
			this.pending_pre_spawn_candidate = null;
			this.pending_piece = false;
			return this._doPiece(data, pure_field);
		}

		if (this.is_classic_rom && this.options.usePieceStats) {
			if (this._getNumPieces(data) != this.pieces.length) {
				const prev_field = peek(this.frames)?.raw?.field;
				if (isValidPreSpawnField(prev_field, data.field)) {
					this.pending_pure_field = prev_field;
					this.pending_pre_spawn_candidate = null;
				} else {
					this.pending_pure_field = null;
					// Handle 1-frame skew where piece stats increment before the spawned piece renders
					this.pending_pre_spawn_candidate = data.field;
				}
				this.data.field = data.field;
				this.pending_piece = true;
			}

			return;
		}

		// Code below detect pieces by detecting block changes in the field
		// Works for Das Trainer where there is no piece stats

		// V5 drops directly to the collapsed stack, using fewer distinct frames than OCR
		if (
			data.memory?.playState === PLAY_STATE.ACTIVE &&
			this.clear_animation_remaining_frames > 0
		) {
			this.clear_animation_remaining_frames = 0;
			this.animation_data = null;
		}

		if (this._isSameField(data)) return;
		if (this.clear_animation_remaining_frames-- > 0) {
			// this is not the same field but it still an animation frame that we must ignore
			// we need to record the animation frame, so the next isSameField() comparison can be done on the animation frame
			// If we do not do this, and there are duplicate frames of animation, they will consume the animation counter incorrectly
			// and the next "clean" field state will be recorded too early.
			this.animation_data = data;
			return;
		}

		// we are no longer in animation, so we clear the animation data reference
		this.animation_data = null;

		const cur_num_blocks = this._getNumBlocks(data);
		const block_diff = cur_num_blocks - this.data.num_blocks;

		if (block_diff === 0) {
			this.full_rows = Array(20)
				.fill()
				.map((_, ridx) => {
					return Array(10)
						.fill()
						.every((_, cidx) => data.field[ridx * 10 + cidx])
						? ridx
						: 0;
				})
				.filter(v => v);

			this.last_negative_diff = null;

			return;
		}

		if (block_diff === 4) {
			const prev_field = peek(this.frames)?.raw?.field;
			const pure_field = isValidPreSpawnField(prev_field, data.field)
				? prev_field
				: null;
			this.data.field = data.field;
			this.data.num_blocks = cur_num_blocks;
			this.full_rows.length = 0;
			this.last_negative_diff = null;
			return this._doPiece(data, pure_field);
		}

		if (block_diff > 0 || !ALL_POSSIBLE_NEGATIVE_DIFFS.includes(block_diff)) {
			this.full_rows.length = 0;
			this.last_negative_diff = null;
			return;
		}

		// when we reach here, block_diff is a *valid* negative diff
		// we look for 2 valid consecutive negative diffs to detect a line clear animation

		// If there were full rows prior to the negative diff, use that to determine the clear type
		if (this.full_rows.length) {
			const clears = CLEAR_DIFFS[this.full_rows.length - 1];
			const clear_frame_idx = clears.indexOf(block_diff);

			if (clear_frame_idx >= 0) {
				// we found the clear!
				this.clear_animation_remaining_frames =
					CLEAR_ANIMATION_NUM_FRAMES - 1 - clear_frame_idx;
				this.data.num_blocks -= this.full_rows.length * 10;

				if (this.full_rows.length === 4) {
					this.onTetris([...this.full_rows]);
				}

				this.full_rows.length = 0;
				this.last_negative_diff = null;
				return;
			}
		} else if (
			this.last_negative_diff != null &&
			this.last_negative_diff != block_diff
		) {
			// inspect all clear diffs to see if we have 2 consecutive values
			for (let clear = CLEAR_DIFFS.length; clear > 0; clear--) {
				if (!CLEAR_DIFFS[clear - 1].includes(this.last_negative_diff)) continue;

				const clear_frame_idx = CLEAR_DIFFS[clear - 1].indexOf(block_diff);

				if (clear_frame_idx < 0) continue;

				// we found the clear!
				this.clear_animation_remaining_frames =
					CLEAR_ANIMATION_NUM_FRAMES - 1 - clear_frame_idx;
				this.data.num_blocks -= clear * 10;

				if (clear === 4) {
					this.onTetris([...this.full_rows]);
				}

				this.full_rows.length = 0;
				this.last_negative_diff = null;
				return;
			}
		}

		this.last_negative_diff = block_diff;
		this.full_rows.length = 0;
	}

	_doPiece(data, pureField = null) {
		const events = {
			drought_start: false,
			drought_end: false,
		};

		let cur_piece;

		if (this.pieces.length <= 0) {
			if (data.cur_piece) {
				cur_piece = data.cur_piece;
			} else if (this.is_classic_rom) {
				cur_piece = PIECES.find(p => data[p]); // first truthy value is piece - not great when recording starts mid-game
			}
		} else if (this.is_classic_rom && this.options.usePieceStats) {
			const prev_raw = this.frames[this.frames.length - 2].raw; // -2 to account for read delay... dangerous...
			cur_piece = PIECES.find(p => data[p] != prev_raw[p]); // could also look specifically for +1 increment
		} else {
			cur_piece = this.prior_preview; // should be in sync 🤞
		}

		if (!cur_piece) {
			console.warn('Unable to detect first piece - picking O arbitrarily 🤷');
			cur_piece = 'O';
		}

		this.prior_preview = data.preview;
		this.pending_prior_preview = true;

		if (data.cur_piece_das != null) {
			// record real das stats
			this.data.das.cur = data.cur_piece_das;
			this.data.das.total += data.cur_piece_das;
			this.data.das.avg = this.data.das.total / (this.pieces.length + 1); // +1 because we add piece event to array later
			this.data.das[DAS_THRESHOLDS[this.data.das.cur]]++; // great, ok, bad
		} else {
			// fake das stats
			this.data.das.cur = -1;
		}

		this.data.pieces.count++;
		this.data.pieces[cur_piece].count++;
		this.data.pieces[cur_piece].drought = 0;

		// handle droughts
		PIECES.forEach(name => {
			const stats = this.data.pieces[name];

			stats.percent = stats.count / this.data.pieces.count;

			if (cur_piece === name) return;

			stats.drought++;
			if (stats.drought > stats.max_drought) stats.max_drought = stats.drought;
		});

		// handle I droughts
		if (cur_piece === 'I') {
			if (this.data.i_droughts.cur > 0) {
				this.data.i_droughts.last = this.data.i_droughts.cur;

				if (this.data.i_droughts.cur >= DROUGHT_PANIC_THRESHOLD) {
					events.drought_end = true;
				}
			}
			this.data.i_droughts.cur = 0;
		} else {
			this.data.i_droughts.cur++;

			if (this.data.i_droughts.cur === DROUGHT_PANIC_THRESHOLD) {
				events.drought_start = true;
				this.data.i_droughts.count++;

				// mark past pieces as being in drought
				for (let offset = DROUGHT_PANIC_THRESHOLD - 1; offset > 0; offset--) {
					this.pieces[this.pieces.length - offset].in_drought = true;
				}
			}

			if (this.data.i_droughts.cur > this.data.i_droughts.max) {
				this.data.i_droughts.max = this.data.i_droughts.cur;
			}
		}

		// record piece event before calculating deviation, so the array fully represents the sequence
		// we will update piece event with the deviation reactively
		this._recordPieceEvent(cur_piece, data, pureField);

		const len = this.pieces.length;

		// Handle deviation
		let distance_square = 0;

		const last_piece_event = peek(this.pieces);

		PIECES.forEach(name => {
			const stats = this.data.pieces[name];

			distance_square += Math.pow(stats.count / len - 1 / 7, 2);
		});

		last_piece_event.deviation =
			last_piece_event.deviation_28 =
			last_piece_event.deviation_56 =
				Math.sqrt(distance_square / PIECES.length);

		// handle deviation
		if (len >= 28) {
			// compute the 28 and 56 deviation
			// TODO: compute over "true" bags, that would always yield 0 deviation in modern tetrises
			const counts = {};

			PIECES.forEach(name => (counts[name] = 0));

			for (let offset = 28; offset > 0; offset--) {
				counts[this.pieces[len - offset].piece]++;
			}

			last_piece_event.deviation_28 = Math.sqrt(
				Object.values(counts).reduce(
					(sum, count) => sum + Math.pow(count / 28 - 1 / 7, 2),
					0
				) / PIECES.length
			);

			if (len >= 56) {
				for (let offset = 28; offset > 0; offset--) {
					counts[this.pieces[len - 28 - offset].piece]++;
				}

				last_piece_event.deviation_56 = Math.sqrt(
					Object.values(counts).reduce(
						(sum, count) => sum + Math.pow(count / 56 - 1 / 7, 2),
						0
					) / PIECES.length
				);
			}
		}

		return events;
	}

	_recordPieceEvent(piece, data, pureField = null) {
		const pureStackField = data.memory?.field || pureField;
		const board = pureStackField
			? new Board(pureStackField, { isPureStack: true })
			: new Board(data.field);
		const evt = {
			piece,
			in_drought: this.data.i_droughts.cur >= DROUGHT_PANIC_THRESHOLD,
			index: this.pieces.length,
			i_droughts: { ...this.data.i_droughts },
			das: { ...this.data.das }, // TODO, make this more efficient for classic rom, no need to carry das object copies
			pieces: { ...this.data.pieces }, // copy all including pieces - duplicate action below :'(
			board: board.stats,
			field: board.getField(), // Recorded for Stack rabbit integration
		};

		// update tracker arrays
		this.pieces.push(evt);
		this.data.pieces[piece].indexes.push(evt);

		// update aray view snapshots
		this.array_views.pieces = new ArrayView(this.pieces);
		this.array_views[piece] = new ArrayView(this.data.pieces[piece].indexes);

		// update event object
		PIECES.forEach(name => {
			evt.pieces[name] = {
				...this.data.pieces[name],
				indexes: this.array_views[name],
			};
		});
	}

	recordMoveRating(pieceIndex, ratings) {
		if (
			!this.data ||
			!Number.isInteger(pieceIndex) ||
			pieceIndex < 0 ||
			pieceIndex >= this.pieces.length
		) {
			return null;
		}

		const rating = evaluateMoveRating(ratings);
		if (!rating) return null;

		const piece_evt = this.pieces[pieceIndex];
		const acc = this.data.accuracy;

		if (piece_evt.rating) {
			acc.total_loss -= piece_evt.rating.penalizedLoss;
			acc.grades[piece_evt.rating.grade]--;
			acc.count--;
		}

		piece_evt.rating = rating;
		acc.count++;
		acc.total_loss += rating.penalizedLoss;
		acc.grades[rating.grade]++;
		acc.mean_loss = acc.total_loss / acc.count;
		acc.overall = getAccuracyFromMeanLoss(acc.mean_loss);

		const accuracy = { ...acc, grades: { ...acc.grades } };
		const event = { pieceIndex, piece: piece_evt, rating, accuracy };

		this.onMoveRating(event);

		return event;
	}

	getAccuracy(frame = null, { window = null } = {}) {
		if (!this.data) return createEmptyAccuracy();

		const windowSize = Number.isInteger(window) && window > 0 ? window : null;

		if (
			!windowSize &&
			(!frame ||
				(frame.pieces.length === this.pieces.length &&
					!this.pieces[this.pieces.length - 1]?.rating))
		) {
			return {
				...this.data.accuracy,
				grades: { ...this.data.accuracy.grades },
			};
		}

		const pieces = frame ? frame.pieces : this.pieces;
		// Exclude the currently falling piece when inspecting a frame to prevent spoilers while seeking
		const endIdx = frame ? Math.max(0, pieces.length - 1) : pieces.length;
		const acc = createEmptyAccuracy();

		for (let idx = endIdx - 1; idx >= 0; idx--) {
			const rating = pieces[idx]?.rating;
			if (!rating) continue;

			acc.count++;
			acc.total_loss += rating.penalizedLoss;
			acc.grades[rating.grade]++;

			if (windowSize && acc.count >= windowSize) break;
		}

		if (acc.count > 0) {
			acc.mean_loss = acc.total_loss / acc.count;
			acc.overall = getAccuracyFromMeanLoss(acc.mean_loss);
		}

		return acc;
	}

	getFrame(idx) {
		return this.frames[idx];
	}

	getLastFrame() {
		return peek(this.frames);
	}

	getFrameAtElapsed(ms /* 0 based */) {
		return fuzzyBinarySearchWithLowerBias(
			this.frames,
			'raw.ctime',
			this.start_ctime + ms
		);
	}

	getEfficiencyPercent(frame = null) {
		const eff = frame
			? peek(frame.clears)?.efficiency
			: this.data.running_stats.efficiency;

		return getEfficiencyRatio(eff);
	}

	getIConversion(frame = null) {
		if (!this.data) {
			return createEmptyIConversion();
		}

		const targetFrame = frame || this.getLastFrame();
		const isGameOver = this.over && (!frame || frame === peek(this.frames));

		return BaseGame.getIConversion(targetFrame, { isGameOver });
	}

	static getPieceClear(piece, frame) {
		const clear = piece?.clear;
		if (!clear) return null;
		if (!frame) return clear;
		if (Number.isInteger(clear.index)) {
			return clear.index < (frame.clears?.length ?? 0) ? clear : null;
		}
		return clear;
	}

	static getIConversion(frame, { isGameOver = false } = {}) {
		if (!frame) {
			return createEmptyIConversion();
		}

		const lastPiece = peek(frame.pieces || []);
		const iData = lastPiece?.pieces?.I;
		const totalI = iData?.count ?? 0;
		const fallingI =
			!isGameOver &&
			lastPiece?.piece === 'I' &&
			!BaseGame.getPieceClear(lastPiece, frame);
		const placedI = Math.max(0, totalI - (fallingI ? 1 : 0));

		const lastClear = peek(frame.clears || []);
		const tetrises = lastClear?.clears?.[4]?.count ?? 0;

		let singles = 0;
		let doubles = 0;
		let triples = 0;
		let drought_i_pieces = 0;
		let drought_tetrises = 0;
		let prevIIdx = -1;

		const resolvedI = iData?.indexes ? iData.indexes.slice(0, placedI) : [];
		for (let i = 0; i < resolvedI.length; i++) {
			const evt = resolvedI[i];
			const cleared = BaseGame.getPieceClear(evt, frame)?.cleared || 0;
			if (cleared === 1) singles++;
			else if (cleared === 2) doubles++;
			else if (cleared === 3) triples++;

			if (evt.index - prevIIdx - 1 >= DROUGHT_PANIC_THRESHOLD) {
				drought_i_pieces++;
				if (cleared === 4) drought_tetrises++;
			}
			prevIIdx = evt.index;
		}

		const burns = singles + doubles + triples;
		const stacked = Math.max(0, placedI - tetrises - burns);
		const rate = placedI > 0 ? Math.min(1, tetrises / placedI) : null;
		const drought_rate =
			drought_i_pieces > 0 ? drought_tetrises / drought_i_pieces : null;

		return {
			tetrises,
			triples,
			doubles,
			singles,
			burns,
			stacked,
			i_pieces: placedI,
			rate,
			drought_i_pieces,
			drought_tetrises,
			drought_rate,
		};
	}
}
