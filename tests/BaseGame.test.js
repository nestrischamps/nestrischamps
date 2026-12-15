import BaseGame from '../public/views/BaseGame.js';
import Board from '../public/views/Board.js';
import BinaryFrame from '../public/js/BinaryFrame.js';
import { GAME_MODE_STATE, PLAY_STATE } from '../public/js/MemoryFrame.js';
import {
	getEfficiencyRatio,
	getRunway,
	RUNWAY,
} from '../public/views/constants.js';
import { getPercent } from '../public/views/utils.js';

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
