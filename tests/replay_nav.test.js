import {
	MIN_PLAYBACK_SPEED,
	buildPieceEvalOrder,
	findAdjacentMistakePieceIndex,
	findClearFrame,
	formatPlaybackSpeed,
	getMistakePieceIndices,
} from '../public/views/replay_nav.js';

function makePiece(frameIdx, grade) {
	return {
		frame: { idx: frameIdx },
		rating: grade === null ? null : { grade },
	};
}

describe('replay navigation helpers', () => {
	it('formats playback speed labels cleanly', () => {
		expect(MIN_PLAYBACK_SPEED).toBe(0.25);
		expect(formatPlaybackSpeed(MIN_PLAYBACK_SPEED)).toBe('0.25x');
		expect(formatPlaybackSpeed(0.5)).toBe('0.5x');
		expect(formatPlaybackSpeed(1)).toBe('1x');
		expect(formatPlaybackSpeed(2)).toBe('2x');
		expect(formatPlaybackSpeed(3)).toBe('3x');
	});

	it('collects only rated Mistake (1) and Blunder (0) piece indices', () => {
		const pieces = [
			makePiece(10, 4), // Best
			makePiece(20, 3), // Good
			makePiece(30, 2), // Inaccuracy
			makePiece(40, 1), // Mistake
			makePiece(50, null), // Unrated
			makePiece(60, 0), // Blunder
			{ rating: { grade: 0 } }, // Missing frame
		];

		expect(getMistakePieceIndices(pieces)).toEqual([3, 5]);
		expect(getMistakePieceIndices(pieces, 0)).toEqual([5]);
		expect(getMistakePieceIndices([])).toEqual([]);
		expect(getMistakePieceIndices(null)).toEqual([]);
	});

	it('finds next and previous Mistake/Blunder indices accurately', () => {
		const pieces = [
			makePiece(10, 4),
			makePiece(20, 1), // Mistake #1
			makePiece(30, 2),
			makePiece(40, 0), // Blunder #2
			makePiece(50, 3),
		];

		// Forward navigation
		expect(findAdjacentMistakePieceIndex(pieces, -1, 0, 1)).toBe(1);
		expect(findAdjacentMistakePieceIndex(pieces, 0, 10, 1)).toBe(1);
		expect(findAdjacentMistakePieceIndex(pieces, 1, 20, 1)).toBe(3);
		expect(findAdjacentMistakePieceIndex(pieces, 3, 40, 1)).toBe(-1);

		// Backward from spawn jumps to the previous Mistake/Blunder
		expect(findAdjacentMistakePieceIndex(pieces, 3, 40, -1)).toBe(1);
		expect(findAdjacentMistakePieceIndex(pieces, 1, 20, -1)).toBe(-1);
		expect(findAdjacentMistakePieceIndex(pieces, -1, 0, -1)).toBe(-1);

		// Backward mid-fall on a Mistake/Blunder returns its own spawn frame first
		expect(findAdjacentMistakePieceIndex(pieces, 3, 45, -1)).toBe(3);
		expect(findAdjacentMistakePieceIndex(pieces, 1, 25, -1)).toBe(1);

		// Backward from a later non-mistake piece jumps to the prior mistake
		expect(findAdjacentMistakePieceIndex(pieces, 4, 52, -1)).toBe(3);
	});

	it('builds outward alternating evaluation order from a seek index', () => {
		expect(buildPieceEvalOrder(5, 0)).toEqual([0, 1, 2, 3, 4]);
		expect(buildPieceEvalOrder(5, 2)).toEqual([2, 1, 3, 0, 4]);
		expect(buildPieceEvalOrder(5, 1)).toEqual([1, 0, 2, 3, 4]);
		expect(buildPieceEvalOrder(5, 4)).toEqual([4, 3, 2, 1, 0]);
		expect(buildPieceEvalOrder(1, 0)).toEqual([0]);
		expect(buildPieceEvalOrder(0, 0)).toEqual([]);
		expect(buildPieceEvalOrder(5, -3)).toEqual([0, 1, 2, 3, 4]);
		expect(buildPieceEvalOrder(5, 99)).toEqual([4, 3, 2, 1, 0]);
	});

	it('binary-searches the first frame containing a clear index', () => {
		const frames = [
			{ idx: 0, clears: [] },
			{ idx: 1, clears: [] },
			{ idx: 2, clears: [{ cleared: 1 }] },
			{ idx: 3, clears: [{ cleared: 1 }] },
			{ idx: 4, clears: [{ cleared: 1 }, { cleared: 4 }] },
			{ idx: 5, clears: [{ cleared: 1 }, { cleared: 4 }] },
		];

		expect(findClearFrame(frames, 0)).toBe(frames[2]);
		expect(findClearFrame(frames, 1)).toBe(frames[4]);
		expect(findClearFrame(frames, 2)).toBeNull();
		expect(findClearFrame(frames, -1)).toBeNull();
		expect(findClearFrame([], 0)).toBeNull();
	});
});
