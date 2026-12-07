import { jest } from '@jest/globals';

const store = new Map();
globalThis.localStorage = {
	getItem: key => (store.has(key) ? store.get(key) : null),
	setItem: (key, val) => store.set(key, String(val)),
};

const { default: GameTracker } =
	await import('../public/producer/GameTracker.js');

function makeRawOcrFrame({
	score = [0, 0, 0, 0, 0, 0],
	lines = [0, 0, 0],
	level = [1, 8],
	preview = 'T',
	field = new Uint32Array(200),
} = {}) {
	return {
		score,
		lines,
		level,
		preview,
		field,
		color1: [0xff, 0xff, 0xff],
		color2: [0x00, 0x70, 0xec],
		color3: [0x3c, 0xbc, 0xfc],
		gym_pause: [false, false],
		T: [0, 0, 0],
		J: [0, 0, 0],
		Z: [0, 0, 0],
		O: [0, 0, 0],
		S: [0, 0, 0],
		L: [0, 0, 0],
		I: [0, 0, 0],
	};
}

function feedFrames(tracker, count, frameOpts) {
	for (let i = 0; i < count; i++) {
		tracker.processFrame(makeRawOcrFrame(frameOpts));
	}
}

describe('GameTracker.dumpGame', () => {
	it('resets active game tracking across an in-flight delay and assigns a new gameid', () => {
		const tracker = new GameTracker({
			tasks: { T: true },
		});

		const emitted = [];
		tracker.addEventListener('frame', e => emitted.push(e.detail));

		// Start game on misread level 29 (3 buffered frames + 1 dispatch frame)
		feedFrames(tracker, 4, {
			score: [0, 0, 0, 0, 0, 0],
			lines: [0, 0, 0],
			level: [2, 9],
		});

		expect(emitted).toHaveLength(1);
		const firstGameId = emitted[0].gameid;
		expect(emitted[0].level).toBe(29);
		expect(tracker.in_game).toBe(true);

		// Start an in-flight score/lines change (sets score_frame_delay & lines_frame_delay > 0 organically)
		feedFrames(tracker, 1, {
			score: [0, 0, 1, 9, 0, 0],
			lines: [0, 0, 2],
			level: [2, 9],
		});
		expect(tracker.score_frame_delay).toBeGreaterThan(0);

		const fixerResetSpy = jest.spyOn(tracker.score_fixer, 'reset');
		tracker.dumpGame();

		expect(tracker.in_game).toBe(false);
		expect(tracker.force_new_game).toBe(true);
		expect(tracker.cur_lines).toBeUndefined();
		expect(tracker.transition).toBeUndefined();
		expect(tracker.start_level).toBe(0);
		expect(tracker.cur_T).toBeUndefined();
		expect(tracker.frame_buffer).toHaveLength(0);
		expect(tracker.score_frame_delay).toBe(0);
		expect(tracker.lines_frame_delay).toBe(0);
		expect(tracker.piece_frame_delay).toBe(0);
		expect(fixerResetSpy).toHaveBeenCalledTimes(1);

		// Partial-null frame (lines readable, score/level null) before re-init must NOT block new gameid
		tracker.processFrame(
			makeRawOcrFrame({
				score: null,
				lines: [0, 2, 4],
				level: null,
			})
		);
		expect(tracker.in_game).toBe(false);
		expect(tracker.force_new_game).toBe(true);
		expect(tracker.cur_lines).toBeUndefined();

		// Valid mid-game frames on corrected level 18 must now assign a brand new gameid and level 18
		feedFrames(tracker, 4, {
			score: [1, 2, 3, 4, 0, 0],
			lines: [0, 2, 4],
			level: [1, 8],
		});

		const last = emitted.at(-1);
		expect(last.gameid).toBe(firstGameId + 1);
		expect(last.level).toBe(18);
		expect(last.lines).toBe(24);
		expect(last.score).toBe(123400);
	});

	it('computes accurate level and 10-line transitions after post-transition mid-game dumpGame', () => {
		const cases = [
			{
				start: [2, 6],
				linesBefore: [2, 0, 0],
				expectedLv: 26,
				linesNext: [2, 1, 0],
				expectedNextLv: 27,
			},
			{
				start: [2, 9],
				linesBefore: [2, 3, 0],
				expectedLv: 29,
				linesNext: [2, 4, 0],
				expectedNextLv: 30,
			},
			{
				start: [1, 2],
				linesBefore: [1, 2, 0],
				expectedLv: 12,
				linesNext: [1, 3, 0],
				expectedNextLv: 13,
			},
			{
				start: [3, 0],
				linesBefore: [2, 0, 0],
				expectedLv: 30,
				linesNext: [2, 1, 0],
				expectedNextLv: 31,
			},
		];

		for (const c of cases) {
			const tracker = new GameTracker({ tasks: { T: true } });
			const emitted = [];
			tracker.addEventListener('frame', e => emitted.push(e.detail));

			feedFrames(tracker, 4, {
				score: [4, 0, 0, 0, 0, 0],
				lines: c.linesBefore,
				level: c.start,
			});
			expect(emitted.at(-1).level).toBe(c.expectedLv);

			const prevGameId = emitted.at(-1).gameid;
			tracker.dumpGame();

			feedFrames(tracker, 4, {
				score: [4, 0, 0, 0, 0, 0],
				lines: c.linesBefore,
				level: c.start,
			});
			expect(emitted.at(-1).gameid).toBe(prevGameId + 1);
			expect(emitted.at(-1).level).toBe(c.expectedLv);

			feedFrames(tracker, 4, {
				score: [4, 5, 0, 0, 0, 0],
				lines: c.linesNext,
				level: c.start,
			});
			expect(emitted.at(-1).level).toBe(c.expectedNextLv);
		}
	});
});
