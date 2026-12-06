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

describe('GameTracker.dumpGame', () => {
	it('resets active game tracking and starts a new gameid reading updated level and score', () => {
		const tracker = new GameTracker({
			tasks: { T: true },
		});

		const emitted = [];
		tracker.addEventListener('frame', e => emitted.push(e.detail));

		// Start game on misread level 29 (buffered 3 frames + 1 dispatch frame)
		for (let i = 0; i < 4; i++) {
			tracker.processFrame(
				makeRawOcrFrame({
					score: [0, 0, 0, 0, 0, 0],
					lines: [0, 0, 0],
					level: [2, 9],
				})
			);
		}

		expect(emitted).toHaveLength(1);
		const firstGameId = emitted[0].gameid;
		expect(emitted[0].level).toBe(29);
		expect(tracker.in_game).toBe(true);
		expect(tracker.frame_buffer).toHaveLength(3);

		// Simulate mid-game pending delays before dumpGame()
		tracker.score_frame_delay = 2;
		tracker.lines_frame_delay = 1;
		tracker.piece_frame_delay = 2;
		const fixerResetSpy = jest.spyOn(tracker.score_fixer, 'reset');

		tracker.dumpGame();

		expect(tracker.in_game).toBe(false);
		expect(tracker.cur_lines).toBeUndefined();
		expect(tracker.frame_buffer).toHaveLength(0);
		expect(tracker.score_frame_delay).toBe(0);
		expect(tracker.lines_frame_delay).toBe(0);
		expect(tracker.piece_frame_delay).toBe(0);
		expect(fixerResetSpy).toHaveBeenCalledTimes(1);

		// Next frames with corrected level 18 mid-game must assign a brand new gameid and level 18
		for (let i = 0; i < 4; i++) {
			tracker.processFrame(
				makeRawOcrFrame({
					score: [1, 2, 3, 4, 0, 0],
					lines: [0, 2, 4],
					level: [1, 8],
				})
			);
		}

		expect(emitted).toHaveLength(2);
		expect(emitted[1].gameid).toBe(firstGameId + 1);
		expect(emitted[1].level).toBe(18);
		expect(emitted[1].lines).toBe(24);
		expect(emitted[1].score).toBe(123400);
	});
});
