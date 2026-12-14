import {
	ACCURACY_BEST_TOLERANCE,
	ACCURACY_DECAY_SCALE,
	createEmptyAccuracy,
	evaluateMoveRating,
	getMoveAccuracy,
	getMoveGrade,
} from '../public/views/accuracy.js';

describe('accuracy scoring', () => {
	it('creates an empty accuracy summary', () => {
		expect(createEmptyAccuracy()).toEqual({
			count: 0,
			total_score: 0,
			overall: null,
			grades: { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0 },
		});
	});

	it('maps eval loss to discrete grades 0..4', () => {
		expect(getMoveGrade(0)).toBe(4);
		expect(getMoveGrade(1)).toBe(4);
		expect(getMoveGrade(1.01)).toBe(3);
		expect(getMoveGrade(3)).toBe(3);
		expect(getMoveGrade(3.01)).toBe(2);
		expect(getMoveGrade(6)).toBe(2);
		expect(getMoveGrade(6.01)).toBe(1);
		expect(getMoveGrade(15)).toBe(1);
		expect(getMoveGrade(15.01)).toBe(0);
	});

	it('computes continuous move accuracy with tolerance deadzone and exponential decay', () => {
		expect(getMoveAccuracy(-2)).toBe(1);
		expect(getMoveAccuracy(0)).toBe(1);
		expect(getMoveAccuracy(ACCURACY_BEST_TOLERANCE)).toBe(1);

		const atThree = getMoveAccuracy(3);
		expect(atThree).toBeCloseTo(
			Math.exp(-(3 - ACCURACY_BEST_TOLERANCE) / ACCURACY_DECAY_SCALE),
			6
		);
		expect(atThree).toBeGreaterThan(0.8);

		const atThirteen = getMoveAccuracy(13);
		expect(atThirteen).toBeCloseTo(Math.exp(-1), 6);

		const atHundred = getMoveAccuracy(100);
		expect(atHundred).toBeGreaterThan(0);
		expect(atHundred).toBeLessThan(0.01);

		expect(getMoveAccuracy(NaN)).toBeNull();
		expect(getMoveAccuracy(Infinity)).toBeNull();
	});

	it('evaluates after-adjustment ratings and falls back to no-adjustment for NNB', () => {
		const withAdj = evaluateMoveRating({
			playerMoveNoAdjustment: 20,
			bestMoveNoAdjustment: 30,
			playerMoveAfterAdjustment: 27,
			bestMoveAfterAdjustment: 30,
		});

		expect(withAdj.usedAdjustment).toBe(true);
		expect(withAdj.evalLoss).toBe(3);
		expect(withAdj.noAdjustmentLoss).toBe(10);
		expect(withAdj.grade).toBe(3);
		expect(withAdj.score).toBeCloseTo(getMoveAccuracy(3), 6);

		const playerBetterThanBest = evaluateMoveRating({
			playerMoveAfterAdjustment: 31.5,
			bestMoveAfterAdjustment: 30,
		});
		expect(playerBetterThanBest.evalLoss).toBe(0);
		expect(playerBetterThanBest.score).toBe(1);
		expect(playerBetterThanBest.grade).toBe(4);
		expect(playerBetterThanBest.noAdjustmentLoss).toBeNull();

		const nnb = evaluateMoveRating({
			playerMoveNoAdjustment: 24,
			bestMoveNoAdjustment: 30,
		});
		expect(nnb.usedAdjustment).toBe(false);
		expect(nnb.evalLoss).toBe(6);
		expect(nnb.noAdjustmentLoss).toBe(6);
		expect(nnb.grade).toBe(2);
		expect(nnb.score).toBeCloseTo(getMoveAccuracy(6), 6);
	});

	it('returns null for invalid ratings payloads', () => {
		expect(evaluateMoveRating(null)).toBeNull();
		expect(evaluateMoveRating({})).toBeNull();
		expect(
			evaluateMoveRating({
				playerMoveAfterAdjustment: NaN,
				bestMoveAfterAdjustment: 10,
			})
		).toBeNull();
	});
});
