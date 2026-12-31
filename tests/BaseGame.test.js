import BaseGame from '../public/views/BaseGame.js';
import Board from '../public/views/Board.js';
import BinaryFrame from '../public/js/BinaryFrame.js';
import {
	GAME_MODE,
	GAME_MODE_STATE,
	PLAY_STATE,
	MemoryFrameProjector,
} from '../public/js/MemoryFrame.js';
import {
	getEfficiencyRatio,
	getRunway,
	RUNWAY,
} from '../public/views/constants.js';
import { getPercent } from '../public/views/utils.js';
import { ACCURACY_DECAY_SCALE } from '../public/views/accuracy.js';

describe('BaseGame', () => {
	let game;

	beforeEach(() => {
		game = new BaseGame();
	});

	it('should correctly initialize with the first frame', () => {
		const startFrame = {
			gameid: 1,
			ctime: 1000,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			level: 18,
			lines: 0,
			score: 0,
			field: Array(200).fill(0),
		};

		game.setFrame(startFrame);

		expect(game.data.start_level).toBe(18);
		expect(game.data.lines).toBe(0);
		expect(game.data.score.current).toBe(0);
		expect(game.over).toBe(false);
		expect(game.duration).toBe(0);
	});

	it('should ignore frames where critical values are null', () => {
		const nullFrame = { score: null, lines: null, level: null };
		game.setFrame(nullFrame);

		expect(game.data).toBeNull();
	});

	it('should calculate points and lines correctly upon clears', () => {
		const startFrame = {
			gameid: 1,
			ctime: 1000,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			level: 18,
			lines: 0,
			score: 0,
			field: Array(200).fill(0),
		};
		game.setFrame(startFrame);

		// Frame with a single
		const singleFrame = {
			gameid: 1,
			ctime: 2000,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			level: 18,
			lines: 1,
			score: 40 * 19,
			field: Array(200).fill(0),
		};
		game.pieces.push({}); // Mock a falling piece to attach the clear event to
		// Send twice to bypass the 2-frame OCR stabilization logic
		game.setFrame(singleFrame);
		game.setFrame(singleFrame);

		expect(game.data.lines).toBe(1);
		expect(game.data.score.current).toBe(40 * 19);
		expect(game.data.clears[1].count).toBe(1);

		// Frame with a tetris
		const tetrisFrame = {
			gameid: 1,
			ctime: 3000,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			level: 18,
			lines: 5,
			score: 40 * 19 + 1200 * 19,
			field: Array(200).fill(0),
		};
		game.pieces.push({}); // Mock another falling piece
		game.setFrame(tetrisFrame);
		game.setFrame(tetrisFrame);

		expect(game.data.lines).toBe(5);
		expect(game.data.score.current).toBe(40 * 19 + 1200 * 19);
		expect(game.data.clears[4].count).toBe(1);
	});

	it('should track transitions correctly', () => {
		const startFrame = {
			gameid: 1,
			ctime: 1000,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			level: 18,
			lines: 120,
			score: 500000,
			field: Array(200).fill(0),
		};
		game.setFrame(startFrame);

		expect(game.data.score.transition).toBeNull();

		// Frame that pushes through the 130 line transition (18 -> 19)
		const transitionFrame = {
			gameid: 1,
			ctime: 4000,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			level: 19,
			lines: 132,
			score: 550000,
			field: Array(200).fill(0),
		};

		game.pieces.push({}); // Mock falling piece
		game.setFrame(transitionFrame);
		game.setFrame(transitionFrame);

		expect(game.data.level).toBe(19);
		expect(game.data.score.transition).toBe(550000); // transition locks the score at the transition
	});

	it('should end the game upon curtain drop (full field)', () => {
		const startFrame = {
			gameid: 1,
			ctime: 1000,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			level: 18,
			lines: 0,
			score: 0,
			field: Array(200).fill(0),
		};
		game.setFrame(startFrame);

		// Simulate the curtain dropping (topout), where the field is filled with blocks
		const deadFrame = {
			gameid: 1,
			ctime: 5000,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			level: 18,
			lines: 0,
			score: 0,
			field: Array(200).fill(1), // filled
		};

		game.setFrame(deadFrame);

		expect(game.over).toBe(true);
	});

	it('uses pure locked stack from frame.memory.field when Board evaluates piece events', () => {
		const stackWithTopRowsAndOverhang = Array(200).fill(0);
		// Put a locked block in row 0 col 9, and leave row 1 empty, plus blocks at row 19
		stackWithTopRowsAndOverhang[9] = 1;
		stackWithTopRowsAndOverhang.fill(1, 190, 200);

		const ocrBoard = new Board(stackWithTopRowsAndOverhang);
		expect(ocrBoard.stats.top_idx).toBe(19); // OCR heuristic stops at empty row 18

		const pureBoard = new Board(stackWithTopRowsAndOverhang, {
			isPureStack: true,
		});
		expect(pureBoard.stats.top_idx).toBe(0);
		expect(pureBoard.getField()[9]).toBe(1);

		const initFrame = {
			gameid: 1,
			ctime: 1000,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			level: 18,
			lines: 0,
			score: 0,
			T: 0,
			preview: 'O',
			cur_piece: 'T',
			field: stackWithTopRowsAndOverhang,
			memory: {
				field: Uint8Array.from(stackWithTopRowsAndOverhang),
			},
		};

		const pieceFrame = {
			...initFrame,
			ctime: 1016,
			T: 1,
		};

		game.setFrame(initFrame);
		game.setFrame(pieceFrame);
		game.setFrame({ ...pieceFrame, ctime: 1033 });
		expect(game.pieces).toHaveLength(1);
		expect(game.pieces[0].board.top_idx).toBe(0);
		expect(game.pieces[0].field[9]).toBe(1);
	});

	it('ends immediately on V5 CURTAIN/GAME_OVER and ignores subsequent menu-wipe ACTIVE frame', () => {
		const validFrames = [];
		game.onValidFrame = f => validFrames.push(f);

		const makeFrame = (ctime, memoryOverrides, field = Array(200).fill(0)) => ({
			gameid: 1,
			ctime,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			level: 18,
			lines: 0,
			score: 1000,
			T: 1,
			preview: 'O',
			cur_piece: 'T',
			field,
			memory: {
				gameModeState: GAME_MODE_STATE.PLAYING,
				playState: PLAY_STATE.ACTIVE,
				field: Uint8Array.from(field),
				...memoryOverrides,
			},
		});

		game.setFrame(makeFrame(1000, {}));
		expect(game.over).toBe(false);

		// Top-out before any curtain row is drawn (qualFlag=0 / early Start press)
		game.setFrame(
			makeFrame(1016, {
				gameModeState: GAME_MODE_STATE.GAME_OVER,
				playState: PLAY_STATE.CURTAIN,
			})
		);
		expect(game.over).toBe(true);
		const framesAtGameOver = validFrames.length;

		// Next frame: handlegameover.asm sets playState=1 (ACTIVE) and wipes $0400 before changing gameMode
		game.setFrame(
			makeFrame(1033, {
				gameModeState: GAME_MODE_STATE.GAME_OVER,
				playState: PLAY_STATE.ACTIVE,
			})
		);
		expect(validFrames).toHaveLength(framesAtGameOver);
	});

	it('does not throw in _recordLineClearEvent when pieces array is empty after mid-game restart', () => {
		game.setFrame({
			gameid: 50,
			ctime: 1000,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			level: 18,
			lines: 40,
			score: 200000,
			preview: null,
			field: Array(200).fill(0),
		});

		const clearFrame = {
			gameid: 50,
			ctime: 1050,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			level: 18,
			lines: 44,
			score: 222800,
			preview: null,
			field: Array(200).fill(0),
		};

		expect(game.pieces).toHaveLength(0);
		expect(() => {
			game.setFrame(clearFrame);
			game.setFrame({ ...clearFrame, ctime: 1066 });
		}).not.toThrow();
		expect(game.clears).toHaveLength(1);
	});

	describe('accuracy tracking', () => {
		function makePieceFramesGame(seekableFrames = false) {
			const g = new BaseGame({ seekableFrames });
			const pieces = ['T', 'J', 'Z', 'O', 'S'];
			let ctime = 1000;

			// Initial frame with empty board
			g.setFrame({
				gameid: 1,
				ctime,
				game_type: BinaryFrame.GAME_TYPE.DAS_TRAINER,
				level: 18,
				lines: 0,
				score: 0,
				preview: pieces[1],
				cur_piece: pieces[0],
				field: Array(200).fill(0),
			});

			// Spawn 4 more pieces by adding 4 blocks each time on row 19/18
			let blocks = 0;
			for (let idx = 1; idx < pieces.length; idx++) {
				ctime += 200;
				const field = Array(200).fill(0);
				blocks += 4;
				for (let b = 0; b < blocks; b++) {
					field[199 - b] = 1;
				}
				g.setFrame({
					gameid: 1,
					ctime,
					game_type: BinaryFrame.GAME_TYPE.DAS_TRAINER,
					level: 18,
					lines: 0,
					score: 0,
					cur_piece: idx === 1 ? pieces[0] : null,
					preview: pieces[idx + 1] || 'I',
					field,
				});
			}

			return g;
		}

		it('records ratings, triggers onMoveRating, and updates running accuracy', () => {
			const g = makePieceFramesGame(false);
			const events = [];
			g.onMoveRating = evt => events.push(evt);

			expect(g.getAccuracy()).toEqual({
				count: 0,
				total_loss: 0,
				mean_loss: null,
				overall: null,
				grades: { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0 },
			});

			const evt0 = g.recordMoveRating(0, {
				playerMoveNoAdjustment: 33.9,
				bestMoveNoAdjustment: 33.9,
				playerSurvivalNoAdjustment: 0.996,
				bestSurvivalNoAdjustment: 0.996,
				playerAdvantageNoAdjustment: 0.2,
				bestAdvantageNoAdjustment: 0.2,
				playerMoveAfterAdjustment: 9.7,
				bestMoveAfterAdjustment: 9.7,
				playerSurvivalAfterAdjustment: 0.996,
				bestSurvivalAfterAdjustment: 0.996,
				playerAdvantageAfterAdjustment: 0.25,
				bestAdvantageAfterAdjustment: 0.25,
			});
			expect(evt0.pieceIndex).toBe(0);
			expect(evt0.rating.penalizedLoss).toBe(0);
			expect(evt0.rating.score).toBe(1);
			expect(evt0.accuracy.count).toBe(1);
			expect(evt0.accuracy.total_loss).toBe(0);
			expect(evt0.accuracy.mean_loss).toBe(0);
			expect(evt0.accuracy.overall).toBe(1);
			expect(events).toHaveLength(1);

			// Re-rating the same piece replaces its contribution idempotently
			g.recordMoveRating(0, {
				playerMoveNoAdjustment: 33.0,
				bestMoveNoAdjustment: 33.9,
				playerSurvivalNoAdjustment: 0.98,
				bestSurvivalNoAdjustment: 0.996,
				playerMoveAfterAdjustment: 9.2,
				bestMoveAfterAdjustment: 9.7,
				playerSurvivalAfterAdjustment: 0.985,
				bestSurvivalAfterAdjustment: 0.996,
			});
			expect(g.data.accuracy.count).toBe(1);
			expect(g.data.accuracy.total_loss).toBeCloseTo(0.45, 6);
			expect(g.data.accuracy.mean_loss).toBeCloseTo(0.45, 6);
			expect(g.data.accuracy.grades[4]).toBe(0);
			expect(g.data.accuracy.grades[1]).toBe(1);
			expect(g.data.accuracy.overall).toBeCloseTo(
				Math.exp(-0.45 / ACCURACY_DECAY_SCALE),
				6
			);

			// Severe Teq blunders cap per-move penalized loss at 1.5
			g.recordMoveRating(1, {
				playerMoveNoAdjustment: 28.0,
				bestMoveNoAdjustment: 33.9,
				playerSurvivalNoAdjustment: 0.5,
				bestSurvivalNoAdjustment: 0.996,
				playerMoveAfterAdjustment: 5.0,
				bestMoveAfterAdjustment: 9.7,
				playerSurvivalAfterAdjustment: 0.5,
				bestSurvivalAfterAdjustment: 0.996,
			});
			expect(g.data.accuracy.count).toBe(2);
			expect(g.data.accuracy.total_loss).toBeCloseTo(1.95, 6);
			expect(g.data.accuracy.mean_loss).toBeCloseTo(0.975, 6);
			expect(g.data.accuracy.overall).toBeCloseTo(
				Math.exp(-0.975 / ACCURACY_DECAY_SCALE),
				6
			);

			// Legacy LINEOUT ratings (missing playerSurvivalNoAdjustment) are skipped cleanly
			expect(
				g.recordMoveRating(2, {
					playerMoveNoAdjustment: -6.98,
					bestMoveNoAdjustment: 6.71,
					playerMoveAfterAdjustment: -12.6,
					bestMoveAfterAdjustment: 3.35,
				})
			).toBeNull();
			expect(g.data.accuracy.count).toBe(2);
			expect(g.data.accuracy.total_loss).toBeCloseTo(1.95, 6);
			expect(g.data.accuracy.mean_loss).toBeCloseTo(0.975, 6);
			expect(g.data.accuracy.overall).toBeCloseTo(
				Math.exp(-0.975 / ACCURACY_DECAY_SCALE),
				6
			);

			// Out-of-bounds or invalid payloads return null safely
			expect(
				g.recordMoveRating(99, {
					playerMoveAfterAdjustment: 30,
					bestMoveAfterAdjustment: 30,
				})
			).toBeNull();
			expect(g.recordMoveRating(1, null)).toBeNull();
		});

		it('computes seekable frame accuracy without spoiling the falling piece and supports rolling windows', () => {
			const g = makePieceFramesGame(true);

			// 4 completed placements for pieces 0..3; skip piece 1 (e.g. OCR miss)
			g.recordMoveRating(0, {
				playerMoveNoAdjustment: 33.9,
				bestMoveNoAdjustment: 33.9,
				playerSurvivalNoAdjustment: 0.996,
				playerMoveAfterAdjustment: 9.7,
				bestMoveAfterAdjustment: 9.7,
			}); // loss = 0, grade 4
			g.recordMoveRating(2, {
				playerMoveNoAdjustment: 33.0,
				bestMoveNoAdjustment: 33.9,
				playerSurvivalNoAdjustment: 0.98,
				playerMoveAfterAdjustment: 9.2,
				bestMoveAfterAdjustment: 9.7,
			}); // loss = 0.5 -> norm 1, grade 1
			g.recordMoveRating(3, {
				playerMoveNoAdjustment: 33.89,
				bestMoveNoAdjustment: 33.9,
				playerSurvivalNoAdjustment: 0.995,
				playerMoveAfterAdjustment: 9.4,
				bestMoveAfterAdjustment: 9.7,
			}); // loss = 0.30 (AfterAdjustment used over 0.01 NoAdjustment)

			// Live game accuracy has all 3 rated placements (penalized: 0, 0.45, 0.25 -> mean = 0.70 / 3)
			const liveAcc = g.getAccuracy();
			expect(liveAcc.count).toBe(3);
			expect(liveAcc.total_loss).toBeCloseTo(0.7, 6);
			expect(liveAcc.mean_loss).toBeCloseTo(0.7 / 3, 6);
			expect(liveAcc.overall).toBeCloseTo(
				Math.exp(-(0.7 / 3) / ACCURACY_DECAY_SCALE),
				6
			);

			// Frame at piece 1 spawning (frames[1], pieces.length === 1): falling piece 0 not yet placed
			const frameAtSpawn1 = g.frames[1];
			expect(frameAtSpawn1.pieces).toHaveLength(1);
			expect(g.getAccuracy(frameAtSpawn1).count).toBe(0);
			expect(g.getAccuracy(frameAtSpawn1).mean_loss).toBeNull();
			expect(g.getAccuracy(frameAtSpawn1).overall).toBeNull();

			// Frame at piece 4 spawning (frames[4], pieces.length === 4): pieces 0 and 2 completed (mean = 0.225)
			const frameAtSpawn4 = g.frames[4];
			expect(frameAtSpawn4.pieces).toHaveLength(4);
			const accAtSpawn4 = g.getAccuracy(frameAtSpawn4);
			expect(accAtSpawn4.count).toBe(2);
			expect(accAtSpawn4.total_loss).toBeCloseTo(0.45, 6);
			expect(accAtSpawn4.mean_loss).toBeCloseTo(0.225, 6);
			expect(accAtSpawn4.overall).toBeCloseTo(
				Math.exp(-0.225 / ACCURACY_DECAY_SCALE),
				6
			);

			// Rolling window of last 2 rated moves (pieces 3 and 2, mean = 0.70 / 2 = 0.35)
			const windowAcc = g.getAccuracy(null, { window: 2 });
			expect(windowAcc.count).toBe(2);
			expect(windowAcc.total_loss).toBeCloseTo(0.7, 6);
			expect(windowAcc.mean_loss).toBeCloseTo(0.35, 6);
			expect(windowAcc.overall).toBeCloseTo(
				Math.exp(-0.35 / ACCURACY_DECAY_SCALE),
				6
			);
		});
	});

	it('keeps raw efficiency in running_stats while exposing normalized percentage ratio', () => {
		const field = Array(200).fill(0);
		let ctime = 1000;
		const pushClear = (lines, score) => {
			const frame = {
				gameid: 51,
				ctime: (ctime += 50),
				game_type: BinaryFrame.GAME_TYPE.CLASSIC,
				level: 18,
				lines,
				score,
				preview: null,
				field,
			};
			game.setFrame(frame);
			if (lines > 0) {
				game.setFrame({ ...frame, ctime: (ctime += 16) });
			}
		};

		pushClear(0, 0);
		expect(game.data.running_stats.efficiency).toBe(0);
		expect(game.getEfficiencyPercent()).toBe(0);

		// tetris (1200 * 19 = 22800), then 3 singles (40 * 19 = 760 each)
		pushClear(4, 22800);
		expect(game.data.running_stats.efficiency).toBe(300);
		expect(game.getEfficiencyPercent()).toBe(1);
		const tetrisFrame = game.getLastFrame();

		pushClear(5, 23560);
		pushClear(6, 24320);
		pushClear(7, 25080);

		expect(game.data.running_stats.efficiency).toBeCloseTo(1320 / 7, 10);
		expect(game.getEfficiencyPercent()).toBeCloseTo((1320 / 7 - 40) / 260, 10);
		expect(getPercent(game.getEfficiencyPercent())).toBe('57%');
		expect(game.getEfficiencyPercent(tetrisFrame)).toBe(1);
	});

	it('applies projection_ratio only to remaining runway', () => {
		const field = Array(200).fill(0);
		let ctime = 1000;
		const pushFrame = (level, lines, score) => {
			const frame = {
				gameid: 52,
				ctime: (ctime += 50),
				game_type: BinaryFrame.GAME_TYPE.CLASSIC,
				level,
				lines,
				score,
				preview: null,
				field,
			};
			game.setFrame(frame);
			if (lines > 0) {
				game.setFrame({ ...frame, ctime: (ctime += 16) });
			}
		};

		pushFrame(18, 0, 0);
		pushFrame(18, 4, 22800);
		pushFrame(18, 5, 23560);

		const efficiency = game.data.running_stats.efficiency;
		expect(efficiency).toBe(1240 / 5);
		const ratio = efficiency / 300;

		expect(game.data.score.projections.LV19).toBe(
			23560 + Math.round(getRunway(18, RUNWAY.LV19, 5) * ratio)
		);
		expect(game.data.score.projections.LV29).toBe(
			23560 + Math.round(getRunway(18, RUNWAY.LV29, 5) * ratio)
		);
		expect(game.data.score.projections.LV29).toBeGreaterThanOrEqual(23560);

		// Advance near level 29 so remaining_runway is tiny relative to real_score
		let lines = 5;
		let score = 23560;
		for (let i = 0; i < 55; i++) {
			lines += 4;
			const level = lines < 130 ? 18 : 19 + Math.floor((lines - 130) / 10);
			score += 1200 * (level + 1);
			pushFrame(level, lines, score);
		}

		expect(game.data.level).toBe(28);
		expect(game.data.lines).toBe(225);
		const nearKillEfficiency = game.data.running_stats.efficiency;
		expect(nearKillEfficiency).toBeLessThan(300);
		expect(game.data.score.projections.LV29).toBe(
			score +
				Math.round(getRunway(18, RUNWAY.LV29, 225) * (nearKillEfficiency / 300))
		);
		expect(game.data.score.projections.LV29).toBeGreaterThanOrEqual(score);
	});
});

describe('getEfficiencyRatio', () => {
	it('normalizes and clamps raw efficiency values across bounds', () => {
		expect(getEfficiencyRatio(NaN)).toBe(0);
		expect(getEfficiencyRatio(undefined)).toBe(0);
		expect(getEfficiencyRatio(0)).toBe(0);
		expect(getEfficiencyRatio(40)).toBe(0);
		expect(getEfficiencyRatio(170)).toBe(0.5);
		expect(getEfficiencyRatio(300)).toBe(1);
		expect(getEfficiencyRatio(400)).toBe(1);
	});

	it('matches the expected percentages for the 7-line burn sequences', () => {
		expect(getPercent(getEfficiencyRatio(1320 / 7))).toBe('57%');
		expect(getPercent(getEfficiencyRatio(1340 / 7))).toBe('58%');
		expect(getPercent(getEfficiencyRatio(1500 / 7))).toBe('67%');
	});
});

describe('Board covered well state', () => {
	function makeFieldWithWell(wellCol, bottomRow, depth, coverRows = []) {
		const field = Array(200).fill(0);
		for (let r = bottomRow; r > bottomRow - depth; r--) {
			for (let c = 0; c < 10; c++) {
				if (c !== wellCol) field[r * 10 + c] = 1;
			}
		}
		if (bottomRow < 19) {
			for (let c = 0; c < 10; c++) {
				field[(bottomRow + 1) * 10 + c] = 1;
			}
		}
		for (const r of coverRows) {
			field[r * 10 + wellCol] = 1;
		}
		return field;
	}

	it('reports open 4-deep well as tetris_ready and not covered', () => {
		const field = makeFieldWithWell(9, 19, 4);
		for (const isPureStack of [false, true]) {
			const board = new Board(field, { isPureStack });
			expect(board.stats.tetris_ready).toBe(true);
			expect(board.stats.covered).toBe(false);
		}
	});

	it('detects a 4-deep well covered by an overhang block', () => {
		const field = makeFieldWithWell(9, 19, 4, [15]);
		for (const isPureStack of [false, true]) {
			const board = new Board(field, { isPureStack });
			expect(board.stats.tetris_ready).toBe(false);
			expect(board.stats.covered).toBe(true);
		}
	});

	it('detects a 5-deep covered well sitting on a filled floor row', () => {
		const field = makeFieldWithWell(9, 18, 5, [13]);
		for (const isPureStack of [false, true]) {
			const board = new Board(field, { isPureStack });
			expect(board.stats.tetris_ready).toBe(false);
			expect(board.stats.covered).toBe(true);
		}
	});

	it('prefers tetris_ready when an open 4-deep well sits above a covered well', () => {
		const field = makeFieldWithWell(9, 19, 4, [15]);
		for (let r = 11; r <= 14; r++) {
			for (let c = 0; c < 9; c++) field[r * 10 + c] = 1;
		}
		for (const isPureStack of [false, true]) {
			const board = new Board(field, { isPureStack });
			expect(board.stats.tetris_ready).toBe(true);
			expect(board.stats.covered).toBe(false);
		}
	});

	it('does not flag a 3-deep covered well', () => {
		const field = makeFieldWithWell(9, 19, 3, [16]);
		for (const isPureStack of [false, true]) {
			const board = new Board(field, { isPureStack });
			expect(board.stats.tetris_ready).toBe(false);
			expect(board.stats.covered).toBe(false);
		}
	});

	it('does not flag 4 well rows with no floor block below', () => {
		const field = makeFieldWithWell(9, 18, 4, [14]);
		// Leave row 19 open in two columns so it acts as a gap rather than a 5th well row
		field[19 * 10 + 9] = 0;
		field[19 * 10 + 8] = 0;
		for (const isPureStack of [false, true]) {
			const board = new Board(field, { isPureStack });
			expect(board.stats.tetris_ready).toBe(false);
			expect(board.stats.covered).toBe(false);
		}
	});

	it('assigns matching 0..19 row indices in both pure-stack and heuristic modes', () => {
		const field = makeFieldWithWell(9, 19, 4);
		// Add a falling piece in row 1 above empty rows so the heuristic strips it
		field[1 * 10 + 4] = 1;
		field[1 * 10 + 5] = 1;
		for (const isPureStack of [false, true]) {
			const board = new Board(field, { isPureStack });
			expect(board.rows.map(row => row.idx)).toEqual(
				Array.from({ length: 20 }, (_, i) => i)
			);
		}
	});

	it('detects an open 4-deep well spanning the top 4 rows (rows 0..3)', () => {
		const field = makeFieldWithWell(9, 3, 4);
		// Fill rows below the well floor so no empty gap causes the heuristic to strip the stack
		for (let r = 5; r < 20; r++) {
			for (let c = 0; c < 10; c++) field[r * 10 + c] = 1;
		}
		for (const isPureStack of [false, true]) {
			const board = new Board(field, { isPureStack });
			expect(board.tetris_top_row).toBe(board.rows[0]);
			expect(board.stats.tetris_ready).toBe(true);
			expect(board.stats.covered).toBe(false);
			expect(board.stats.double_well).toBe(false);
		}
	});
});

describe('I-piece Tetris conversion', () => {
	function createClassicGame() {
		return new BaseGame({ usePieceStats: true, seekableFrames: true });
	}

	function makeFrame(ctime, level, lines, score, counts, preview, cur_piece) {
		return {
			gameid: 1,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			ctime,
			level,
			lines,
			score,
			preview,
			cur_piece,
			field: Array(200).fill(0),
			...counts,
		};
	}

	function stepPiece(game, state, piece, cleared = 0) {
		state.counts[piece]++;
		if (cleared > 0) {
			state.lines += cleared;
			const bases = [0, 40, 100, 300, 1200];
			state.score += bases[cleared] * (state.level + 1);
		}
		state.ctime += 100;
		game.setFrame(
			makeFrame(
				state.ctime,
				state.level,
				state.lines,
				state.score,
				state.counts,
				piece,
				piece
			)
		);
		state.ctime += 16;
		game.setFrame(
			makeFrame(
				state.ctime,
				state.level,
				state.lines,
				state.score,
				state.counts,
				piece,
				piece
			)
		);
		return game.getLastFrame();
	}

	const emptyConv = {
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

	it('returns empty conversion stats before game starts', () => {
		const game = createClassicGame();
		expect(game.getIConversion()).toEqual(emptyConv);
		expect(BaseGame.getIConversion(null)).toEqual(emptyConv);
	});

	it('excludes the currently falling unresolved I-piece until it resolves', () => {
		const game = createClassicGame();
		const state = {
			ctime: 1000,
			level: 18,
			lines: 0,
			score: 0,
			counts: { T: 0, J: 0, Z: 0, O: 0, S: 0, L: 0, I: 0 },
		};
		game.setFrame(makeFrame(state.ctime, 18, 0, 0, state.counts, 'I', 'T'));
		stepPiece(game, state, 'I'); // spawned, not resolved yet
		expect(game.getIConversion()).toEqual(emptyConv);

		// Once the next piece spawns, the previous I-piece counts as stacked
		stepPiece(game, state, 'T');
		expect(game.getIConversion()).toEqual({
			...emptyConv,
			stacked: 1,
			i_pieces: 1,
			rate: 0,
		});
	});

	it('counts an I-piece Tetris immediately upon clear event', () => {
		const game = createClassicGame();
		const state = {
			ctime: 1000,
			level: 18,
			lines: 0,
			score: 0,
			counts: { T: 0, J: 0, Z: 0, O: 0, S: 0, L: 0, I: 0 },
		};
		game.setFrame(makeFrame(state.ctime, 18, 0, 0, state.counts, 'I', 'T'));
		stepPiece(game, state, 'I');
		// Clear attaches to lastPiece (the active I-piece)
		state.lines += 4;
		state.score += 1200 * 19;
		state.ctime += 16;
		game.setFrame(
			makeFrame(
				state.ctime,
				18,
				state.lines,
				state.score,
				state.counts,
				'T',
				'I'
			)
		);
		state.ctime += 16;
		game.setFrame(
			makeFrame(
				state.ctime,
				18,
				state.lines,
				state.score,
				state.counts,
				'T',
				'I'
			)
		);
		expect(game.getIConversion()).toEqual({
			...emptyConv,
			tetrises: 1,
			i_pieces: 1,
			rate: 1,
		});
	});

	it('hides future piece.clear spoilers when seeking earlier frames in replays', () => {
		const game = createClassicGame();
		const state = {
			ctime: 1000,
			level: 18,
			lines: 0,
			score: 0,
			counts: { T: 0, J: 0, Z: 0, O: 0, S: 0, L: 0, I: 0 },
		};
		game.setFrame(makeFrame(state.ctime, 18, 0, 0, state.counts, 'I', 'T'));

		// Spawn frame of I before its Tetris clears
		const frameDuringFallingI = stepPiece(game, state, 'I');
		const iPiece =
			frameDuringFallingI.pieces[frameDuringFallingI.pieces.length - 1];

		// Later frame records the Tetris clear onto iPiece
		state.lines += 4;
		state.score += 1200 * 19;
		state.ctime += 16;
		game.setFrame(
			makeFrame(
				state.ctime,
				18,
				state.lines,
				state.score,
				state.counts,
				'T',
				'I'
			)
		);
		state.ctime += 16;
		game.setFrame(
			makeFrame(
				state.ctime,
				18,
				state.lines,
				state.score,
				state.counts,
				'T',
				'I'
			)
		);
		const frameAtTetris = game.getLastFrame();

		// Spawn frame of a non-I piece before its single burn clears
		const frameDuringFallingT = stepPiece(game, state, 'T');
		const tPiece =
			frameDuringFallingT.pieces[frameDuringFallingT.pieces.length - 1];
		state.lines += 1;
		state.score += 40 * 19;
		state.ctime += 16;
		game.setFrame(
			makeFrame(
				state.ctime,
				18,
				state.lines,
				state.score,
				state.counts,
				'J',
				'T'
			)
		);
		state.ctime += 16;
		game.setFrame(
			makeFrame(
				state.ctime,
				18,
				state.lines,
				state.score,
				state.counts,
				'J',
				'T'
			)
		);
		const frameAtBurn = game.getLastFrame();

		// Even after full replay parsing mutates piece.clear, earlier frames must not see future clears
		expect(iPiece.clear.cleared).toBe(4);
		expect(tPiece.clear.cleared).toBe(1);
		expect(BaseGame.getPieceClear(iPiece, frameDuringFallingI)).toBeNull();
		expect(game.getIConversion(frameDuringFallingI)).toEqual(emptyConv);
		expect(BaseGame.getPieceClear(iPiece, frameAtTetris)?.cleared).toBe(4);
		expect(game.getIConversion(frameAtTetris)).toEqual({
			...emptyConv,
			tetrises: 1,
			i_pieces: 1,
			rate: 1,
		});
		expect(BaseGame.getPieceClear(tPiece, frameDuringFallingT)).toBeNull();
		expect(BaseGame.getPieceClear(tPiece, frameAtBurn)?.cleared).toBe(1);
		expect(BaseGame.getPieceClear(iPiece, null)?.cleared).toBe(4);
	});

	it('tracks per-clear-type I-piece outcomes across seeking and game over', () => {
		const game = createClassicGame();
		const state = {
			ctime: 1000,
			level: 18,
			lines: 0,
			score: 0,
			counts: { T: 0, J: 0, Z: 0, O: 0, S: 0, L: 0, I: 0 },
		};
		game.setFrame(makeFrame(state.ctime, 18, 0, 0, state.counts, 'T', 'T'));

		// I #1 -> Tetris (clear arrives before next piece T)
		stepPiece(game, state, 'I');
		const frameDuringFallingI = game.getLastFrame();
		expect(game.getIConversion(frameDuringFallingI).i_pieces).toBe(0);

		stepPiece(game, state, 'T', 4);
		// I #2 -> Triple
		stepPiece(game, state, 'I');
		stepPiece(game, state, 'Z', 3);
		// I #3 -> Double
		stepPiece(game, state, 'I');
		stepPiece(game, state, 'O', 2);
		// I #4 -> Single
		stepPiece(game, state, 'I');
		stepPiece(game, state, 'S', 1);
		// I #5 -> Stacked
		stepPiece(game, state, 'I');
		stepPiece(game, state, 'L');
		// I #6 -> Tetris
		stepPiece(game, state, 'I');
		const frameBeforeGameOver = stepPiece(game, state, 'J', 4);
		// I #7 -> currently falling at game over
		stepPiece(game, state, 'I');

		const expectedLive = {
			...emptyConv,
			tetrises: 2,
			triples: 1,
			doubles: 1,
			singles: 1,
			burns: 3,
			stacked: 1,
			i_pieces: 6,
			rate: 2 / 6,
		};
		expect(game.getIConversion(frameBeforeGameOver)).toEqual(expectedLive);
		expect(BaseGame.getIConversion(frameBeforeGameOver)).toEqual(expectedLive);

		// While game is live, active I #7 is excluded
		expect(game.getIConversion()).toEqual(expectedLive);

		// After game over, final I #7 counts as stacked
		game.end();
		expect(game.getIConversion()).toEqual({
			...expectedLive,
			stacked: 2,
			i_pieces: 7,
			rate: 2 / 7,
		});
	});

	it('tracks drought-ending I-piece conversion without double-counting back-to-back Is', () => {
		const game = createClassicGame();
		const state = {
			ctime: 1000,
			level: 18,
			lines: 0,
			score: 0,
			counts: { T: 0, J: 0, Z: 0, O: 0, S: 0, L: 0, I: 0 },
		};
		game.setFrame(makeFrame(state.ctime, 18, 0, 0, state.counts, 'T', 'T'));

		// Opening drought: 13 non-I pieces (indices 0..12), then falling I (index 13)
		for (let i = 0; i < 13; i++) {
			stepPiece(game, state, 'T');
		}
		stepPiece(game, state, 'I');
		// Unresolved falling drought-ending I is excluded
		expect(game.getIConversion()).toEqual(emptyConv);

		// Opening drought-ending I converts into a Tetris
		stepPiece(game, state, 'T', 4);
		expect(game.getIConversion()).toEqual({
			...emptyConv,
			tetrises: 1,
			i_pieces: 1,
			rate: 1,
			drought_i_pieces: 1,
			drought_tetrises: 1,
			drought_rate: 1,
		});

		// Immediate back-to-back I does NOT count as drought-ending even though i_droughts.last is still 13
		stepPiece(game, state, 'I');
		stepPiece(game, state, 'O', 4);
		expect(game.getIConversion()).toEqual({
			...emptyConv,
			tetrises: 2,
			i_pieces: 2,
			rate: 1,
			drought_i_pieces: 1,
			drought_tetrises: 1,
			drought_rate: 1,
		});

		// Second drought: 13 non-I pieces, ending in a double burn
		for (let i = 0; i < 13; i++) {
			stepPiece(game, state, 'L');
		}
		stepPiece(game, state, 'I');
		stepPiece(game, state, 'J', 2);
		expect(game.getIConversion()).toEqual({
			...emptyConv,
			tetrises: 2,
			doubles: 1,
			burns: 1,
			i_pieces: 3,
			rate: 2 / 3,
			drought_i_pieces: 2,
			drought_tetrises: 1,
			drought_rate: 0.5,
		});
	});
});

describe('OCR pre-spawn ARE board detection', () => {
	function makeHighStack(topRow, wellCol = 9) {
		const field = Array(200).fill(0);
		for (let r = topRow; r < 20; r++) {
			for (let c = 0; c < 10; c++) {
				if (c !== wellCol) field[r * 10 + c] = 1;
			}
		}
		return field;
	}

	function withPiece(field, coords) {
		const copy = field.slice();
		for (const [r, c] of coords) {
			copy[r * 10 + c] = 2;
		}
		return copy;
	}

	it('captures exact height and strips spawned piece on high stacks via block_diff === 4', () => {
		const g = new BaseGame();
		const stackRow1 = makeHighStack(1); // height 19
		stackRow1[1 * 10 + 4] = 0; // leave notch in row 1 so T adds 4 new cells
		const stackRow1WithT = withPiece(stackRow1, [
			[0, 3],
			[0, 4],
			[0, 5],
			[1, 4],
		]);

		// Start with initial piece already on board (pending_piece resolves on frame 2)
		g.setFrame({
			gameid: 1,
			ctime: 1000,
			game_type: BinaryFrame.GAME_TYPE.DAS_TRAINER,
			level: 18,
			lines: 0,
			score: 0,
			preview: 'T',
			cur_piece: 'O',
			field: stackRow1,
		});
		g.setFrame({
			gameid: 1,
			ctime: 1016,
			game_type: BinaryFrame.GAME_TYPE.DAS_TRAINER,
			level: 18,
			lines: 0,
			score: 0,
			preview: 'T',
			cur_piece: 'O',
			field: stackRow1,
		});
		expect(g.pieces).toHaveLength(1);

		// Spawn T touching row 1 with zero empty row gap (block_diff === 4)
		g.setFrame({
			gameid: 1,
			ctime: 1033,
			game_type: BinaryFrame.GAME_TYPE.DAS_TRAINER,
			level: 18,
			lines: 0,
			score: 0,
			preview: 'O',
			cur_piece: 'T',
			field: stackRow1WithT,
		});

		expect(g.pieces).toHaveLength(2);
		expect(g.pieces[1].board.top_idx).toBe(1);
		expect(g.pieces[1].field[0 * 10 + 4]).toBe(0);
		expect(g.pieces[1].field[1 * 10 + 4]).toBe(0);
		expect(g.pieces[1].field[1 * 10 + 3]).toBe(1);

		// Height 20 (locked blocks already in row 0) where a spawned piece adds 4 cells in rows 0-1
		const stackRow0 = makeHighStack(0);
		stackRow0[0 * 10 + 4] = 0;
		stackRow0[0 * 10 + 5] = 0;
		const stackRow0Plus4 = withPiece(stackRow0, [
			[0, 4],
			[0, 5],
			[0, 9],
			[1, 9],
		]);
		const g2 = new BaseGame();
		g2.setFrame({
			gameid: 2,
			ctime: 1000,
			game_type: BinaryFrame.GAME_TYPE.DAS_TRAINER,
			level: 18,
			lines: 0,
			score: 0,
			preview: 'O',
			cur_piece: 'L',
			field: stackRow0,
		});
		g2.setFrame({
			gameid: 2,
			ctime: 1016,
			game_type: BinaryFrame.GAME_TYPE.DAS_TRAINER,
			level: 18,
			lines: 0,
			score: 0,
			preview: 'O',
			cur_piece: 'L',
			field: stackRow0,
		});
		expect(g2.pieces).toHaveLength(1);
		g2.setFrame({
			gameid: 2,
			ctime: 1033,
			game_type: BinaryFrame.GAME_TYPE.DAS_TRAINER,
			level: 18,
			lines: 0,
			score: 0,
			preview: 'L',
			cur_piece: 'O',
			field: stackRow0Plus4,
		});
		expect(g2.pieces).toHaveLength(2);
		expect(g2.pieces[1].board.top_idx).toBe(0);
		expect(g2.pieces[1].field[0 * 10 + 4]).toBe(0);
		expect(g2.pieces[1].field[0 * 10 + 9]).toBe(0);
		expect(g2.pieces[1].field[0 * 10 + 3]).toBe(1);
	});

	it('captures pure pre-spawn ARE board in usePieceStats mode (normal and 1-frame skew)', () => {
		const stack = makeHighStack(2); // height 18
		const stackWithT = withPiece(stack, [
			[0, 3],
			[0, 4],
			[0, 5],
			[1, 4],
		]);
		const baseCounts = { T: 0, J: 0, Z: 0, O: 0, S: 0, L: 0, I: 0 };

		// Normal timing: piece counter increments on the same frame the piece appears
		const g = new BaseGame({ usePieceStats: true });
		g.setFrame({
			gameid: 1,
			ctime: 1000,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			level: 18,
			lines: 0,
			score: 0,
			preview: 'T',
			cur_piece: 'T',
			field: stack,
			...baseCounts,
		});
		g.setFrame({
			gameid: 1,
			ctime: 1016,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			level: 18,
			lines: 0,
			score: 0,
			preview: 'O',
			cur_piece: 'T',
			field: stackWithT,
			...baseCounts,
			T: 1,
		});
		g.setFrame({
			gameid: 1,
			ctime: 1033,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			level: 18,
			lines: 0,
			score: 0,
			preview: 'O',
			cur_piece: 'T',
			field: stackWithT,
			...baseCounts,
			T: 1,
		});
		expect(g.pieces).toHaveLength(1);
		expect(g.pieces[0].board.top_idx).toBe(2);
		expect(g.pieces[0].field[1 * 10 + 4]).toBe(0);
		expect(
			g.pieces[0].board.stats?.tetris_ready ?? g.pieces[0].board.tetris_ready
		).toBe(true);

		// 1-frame skew: piece counter increments on frame t while board is still pure ARE
		const gSkew = new BaseGame({ usePieceStats: true });
		gSkew.setFrame({
			gameid: 2,
			ctime: 1000,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			level: 18,
			lines: 0,
			score: 0,
			preview: 'T',
			cur_piece: 'T',
			field: stack,
			...baseCounts,
		});
		gSkew.setFrame({
			gameid: 2,
			ctime: 1016,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			level: 18,
			lines: 0,
			score: 0,
			preview: 'O',
			cur_piece: 'T',
			field: stack,
			...baseCounts,
			T: 1,
		});
		gSkew.setFrame({
			gameid: 2,
			ctime: 1033,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			level: 18,
			lines: 0,
			score: 0,
			preview: 'O',
			cur_piece: 'T',
			field: stackWithT,
			...baseCounts,
			T: 1,
		});
		expect(gSkew.pieces).toHaveLength(1);
		expect(gSkew.pieces[0].board.top_idx).toBe(2);
		expect(gSkew.pieces[0].field[1 * 10 + 4]).toBe(0);
	});

	it('falls back to Board heuristic when ARE was completely dropped (removed > 0)', () => {
		const baseStack = makeHighStack(15); // height 5
		const prevWithMidAir = withPiece(baseStack, [
			[10, 2],
			[10, 3],
			[10, 4],
			[11, 3],
		]);
		const spawnAfterDrop = withPiece(
			withPiece(baseStack, [
				[14, 2],
				[14, 3],
				[14, 4],
				[15, 3],
			]),
			[
				[0, 3],
				[0, 4],
				[0, 5],
				[1, 4],
			]
		);
		// Make room at [15, 3] so previous piece really removes mid-air cells and adds locked cells
		const baseCounts = { T: 0, J: 0, Z: 0, O: 0, S: 0, L: 0, I: 0 };

		const g = new BaseGame({ usePieceStats: true });
		g.setFrame({
			gameid: 1,
			ctime: 1000,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			level: 18,
			lines: 0,
			score: 0,
			preview: 'T',
			cur_piece: 'T',
			field: prevWithMidAir,
			...baseCounts,
		});
		g.setFrame({
			gameid: 1,
			ctime: 1016,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			level: 18,
			lines: 0,
			score: 0,
			preview: 'O',
			cur_piece: 'T',
			field: spawnAfterDrop,
			...baseCounts,
			T: 1,
		});
		g.setFrame({
			gameid: 1,
			ctime: 1033,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			level: 18,
			lines: 0,
			score: 0,
			preview: 'O',
			cur_piece: 'T',
			field: spawnAfterDrop,
			...baseCounts,
			T: 1,
		});

		expect(g.pieces).toHaveLength(1);
		// Heuristic strips spawned piece in rows 0-1 and does NOT keep stale mid-air blocks at row 10
		expect(g.pieces[0].board.top_idx).toBe(14);
		expect(g.pieces[0].field[10 * 10 + 3]).toBe(0);
		expect(g.pieces[0].field[0 * 10 + 4]).toBe(0);
	});

	it('captures exact collapsed post-clear stack before the next piece spawns', () => {
		const postClearStack = makeHighStack(3); // height 17 after clear collapse
		const postClearWithI = withPiece(postClearStack, [
			[0, 3],
			[0, 4],
			[0, 5],
			[0, 6],
		]);
		const baseCounts = { T: 0, J: 0, Z: 0, O: 0, S: 0, L: 0, I: 0 };

		const g = new BaseGame({ usePieceStats: true });
		g.setFrame({
			gameid: 1,
			ctime: 1000,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			level: 18,
			lines: 4,
			score: 22800,
			preview: 'I',
			cur_piece: 'T',
			field: postClearStack,
			...baseCounts,
		});
		// Next piece spawns after clear collapse with I sitting on row 0 (still empty row 1..2 here)
		g.setFrame({
			gameid: 1,
			ctime: 1016,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			level: 18,
			lines: 4,
			score: 22800,
			preview: 'T',
			cur_piece: 'I',
			field: postClearWithI,
			...baseCounts,
			I: 1,
		});
		g.setFrame({
			gameid: 1,
			ctime: 1033,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			level: 18,
			lines: 4,
			score: 22800,
			preview: 'T',
			cur_piece: 'I',
			field: postClearWithI,
			...baseCounts,
			I: 1,
		});

		expect(g.pieces).toHaveLength(1);
		expect(g.pieces[0].board.top_idx).toBe(3);
		expect(g.pieces[0].field[0 * 10 + 4]).toBe(0);
	});

	it('detects next piece on the first ACTIVE frame after a projected V5 Tetris clear', () => {
		const g = new BaseGame({ seekableFrames: true });
		let tetrisCount = 0;
		g.onTetris = () => {
			tetrisCount++;
		};

		const projector = new MemoryFrameProjector();
		const stackBeforeI = Array(200).fill(0);
		for (let r = 16; r < 20; r++) {
			stackBeforeI.fill(1, r * 10, (r + 1) * 10 - 1);
		}
		const preClear = Array(200).fill(0);
		for (let r = 16; r < 20; r++) {
			preClear.fill(1, r * 10, (r + 1) * 10);
		}
		const collapsed = Array(200).fill(0);
		const completedRows = [16, 17, 18, 19];

		let ctime = 1000;
		const send = memoryOverrides => {
			ctime += 16;
			const raw = {
				version: 5,
				game_type: BinaryFrame.GAME_TYPE.CLASSIC,
				gameid: 1,
				ctime,
				memory: {
					is_pal: false,
					is_invisible: false,
					no_next_piece: false,
					is_ready: false,
					gameMode: GAME_MODE.PLAY,
					gameModeState: GAME_MODE_STATE.PLAYING,
					playState: PLAY_STATE.ACTIVE,
					frameCounter: Math.floor(ctime / 16),
					score: 0,
					lines: 0,
					level: 18,
					autoRepeatX: 16,
					nextPieceOrientation: 10, // O
					tetriminoOrientation: 0x13,
					tetriminoX: 255,
					tetriminoY: 255,
					completedRowXClear: 0,
					completedRows: [0, 0, 0, 0],
					heldButtons: 0,
					field: preClear,
					...memoryOverrides,
				},
			};
			g.setFrame(projector.project(raw));
		};

		// First active piece (I) over 36-block well, then lock into 40-block preClear
		send({
			playState: PLAY_STATE.ACTIVE,
			tetriminoOrientation: 17, // I vertical
			tetriminoX: 9,
			tetriminoY: 2,
			field: stackBeforeI,
		});
		send({
			playState: PLAY_STATE.LOCK,
			tetriminoOrientation: 17,
			tetriminoX: 9,
			tetriminoY: 18,
			field: stackBeforeI,
		});
		send({ playState: PLAY_STATE.CHECK_ROWS, field: preClear });
		for (const completedRowXClear of [0, 1, 2, 3, 4]) {
			send({
				playState: PLAY_STATE.CLEAR_ANIMATION,
				completedRowXClear,
				completedRows,
				field: preClear,
			});
		}
		send({
			playState: PLAY_STATE.B_TYPE_CHECK,
			completedRowXClear: 4,
			completedRows,
			field: preClear,
		});
		send({
			playState: PLAY_STATE.GARBAGE,
			completedRowXClear: 4,
			completedRows,
			field: preClear,
		});
		send({
			playState: PLAY_STATE.SPAWN,
			completedRowXClear: 4,
			completedRows,
			field: preClear,
		});
		// First ACTIVE frame after clear
		send({
			playState: PLAY_STATE.ACTIVE,
			score: 22800,
			lines: 4,
			tetriminoOrientation: 10, // O
			tetriminoX: 5,
			tetriminoY: 0,
			nextPieceOrientation: 2, // T
			completedRowXClear: 5,
			completedRows,
			field: collapsed,
		});

		const lastFrame = g.getLastFrame();
		expect(tetrisCount).toBe(1);
		expect(g.pieces).toHaveLength(2);
		expect(g.pieces[0].piece).toBe('I');
		expect(g.pieces[1].piece).toBe('O');
		expect(g.clears).toHaveLength(1);
		expect(g.pieces[0].clear?.cleared).toBe(4);
		expect(g.pieces[1].clear).toBeUndefined();
		expect(g.getIConversion()).toMatchObject({
			tetrises: 1,
			i_pieces: 1,
			rate: 1,
		});
		expect(lastFrame.in_clear_animation).toBe(false);

		// Follow-up ACTIVE frame keeps clear attribution on the clearing I-piece
		send({
			playState: PLAY_STATE.ACTIVE,
			score: 22800,
			lines: 4,
			tetriminoOrientation: 10, // O
			tetriminoX: 5,
			tetriminoY: 1,
			nextPieceOrientation: 2, // T
			completedRowXClear: 5,
			completedRows,
			field: collapsed,
		});
		expect(g.clears).toHaveLength(1);
		expect(g.pieces[0].clear?.cleared).toBe(4);
		expect(g.pieces[1].clear).toBeUndefined();
	});

	it('attributes OCR line clear to clearing piece when next piece spawns on the same frame', () => {
		const g = new BaseGame({ usePieceStats: false, seekableFrames: true });

		const emptyField = Array(200).fill(0);
		const fieldWithI = emptyField.slice();
		fieldWithI[190] = fieldWithI[191] = fieldWithI[192] = fieldWithI[193] = 1;
		const fieldWithO = fieldWithI.slice();
		fieldWithO[184] = fieldWithO[185] = fieldWithO[194] = fieldWithO[195] = 2;

		g.setFrame({
			gameid: 1,
			ctime: 1000,
			game_type: BinaryFrame.GAME_TYPE.DAS_TRAINER,
			level: 18,
			lines: 0,
			score: 0,
			cur_piece: 'I',
			preview: 'O',
			field: emptyField,
		});
		// Spawn I (pieces[0])
		g.setFrame({
			gameid: 1,
			ctime: 1016,
			game_type: BinaryFrame.GAME_TYPE.DAS_TRAINER,
			level: 18,
			lines: 0,
			score: 0,
			cur_piece: 'I',
			preview: 'O',
			field: fieldWithI,
		});
		// Next frame latches preview 'O' via pending_prior_preview
		g.setFrame({
			gameid: 1,
			ctime: 1033,
			game_type: BinaryFrame.GAME_TYPE.DAS_TRAINER,
			level: 18,
			lines: 0,
			score: 0,
			cur_piece: 'I',
			preview: 'O',
			field: fieldWithI,
		});
		// Clear score/lines update and next piece O spawn arrive on the same frame
		const clearAndSpawnFrame = {
			gameid: 1,
			ctime: 1050,
			game_type: BinaryFrame.GAME_TYPE.DAS_TRAINER,
			level: 18,
			lines: 4,
			score: 22800,
			cur_piece: 'O',
			preview: 'T',
			field: fieldWithO,
		};
		g.setFrame(clearAndSpawnFrame);
		// Follow-up frame resolves pending_score
		g.setFrame({ ...clearAndSpawnFrame, ctime: 1066 });

		expect(g.clears).toHaveLength(1);
		expect(g.pieces).toHaveLength(2);
		expect(g.pieces[0].piece).toBe('I');
		expect(g.pieces[0].clear?.cleared).toBe(4);
		expect(g.pieces[1].piece).toBe('O');
		expect(g.pieces[1].clear).toBeUndefined();
		expect(g.getIConversion()).toMatchObject({
			tetrises: 1,
			i_pieces: 1,
			rate: 1,
		});
	});
});
