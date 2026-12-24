import {
	ACCURACY_BEST_TOLERANCE,
	ACCURACY_DECAY_SCALE,
	ACCURACY_LOSS_CAP,
	createEmptyAccuracy,
	evaluateMoveRating,
	getAccuracyFromMeanLoss,
	getBoardScaleFactor,
	getMoveAccuracy,
	getMoveGrade,
	getPenalizedLoss,
} from '../public/views/accuracy.js';

describe('accuracy scoring', () => {
	it('creates an empty accuracy summary', () => {
		expect(createEmptyAccuracy()).toEqual({
			count: 0,
			total_loss: 0,
			mean_loss: null,
			overall: null,
			grades: { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0 },
		});
	});

	it('computes board scale factor from best move eval', () => {
		expect(getBoardScaleFactor(30)).toBe(1);
		expect(getBoardScaleFactor(0)).toBe(1);
		expect(getBoardScaleFactor(-50)).toBe(1.5);
		expect(getBoardScaleFactor(-200)).toBe(3);
		expect(getBoardScaleFactor(-300)).toBe(4);
		expect(getBoardScaleFactor(-1000)).toBe(4);
		expect(getBoardScaleFactor(NaN)).toBe(1);
	});

	it('maps adjusted eval loss to discrete grades 0..4', () => {
		expect(getMoveGrade(0)).toBe(4);
		expect(getMoveGrade(1)).toBe(4);
		expect(getMoveGrade(1.01)).toBe(3);
		expect(getMoveGrade(5)).toBe(3);
		expect(getMoveGrade(5.01)).toBe(2);
		expect(getMoveGrade(10)).toBe(2);
		expect(getMoveGrade(10.01)).toBe(1);
		expect(getMoveGrade(20)).toBe(1);
		expect(getMoveGrade(20.01)).toBe(0);
	});

	it('computes penalized loss with tolerance deadzone and cap', () => {
		expect(getPenalizedLoss(-2)).toBe(0);
		expect(getPenalizedLoss(0)).toBe(0);
		expect(getPenalizedLoss(ACCURACY_BEST_TOLERANCE)).toBe(0);
		expect(getPenalizedLoss(5)).toBe(4);
		expect(getPenalizedLoss(31)).toBe(ACCURACY_LOSS_CAP);
		expect(getPenalizedLoss(200)).toBe(ACCURACY_LOSS_CAP);
		expect(getPenalizedLoss(NaN)).toBeNull();
		expect(getPenalizedLoss(Infinity)).toBeNull();
	});

	it('maps mean penalized loss to accuracy in (0, 1]', () => {
		expect(getAccuracyFromMeanLoss(-1)).toBe(1);
		expect(getAccuracyFromMeanLoss(0)).toBe(1);
		expect(getAccuracyFromMeanLoss(12)).toBeCloseTo(Math.exp(-1), 6);
		expect(getAccuracyFromMeanLoss(30)).toBeCloseTo(
			Math.exp(-30 / ACCURACY_DECAY_SCALE),
			6
		);
		expect(getAccuracyFromMeanLoss(NaN)).toBeNull();
	});

	it('computes continuous move accuracy with tolerance deadzone, cap, and exponential decay', () => {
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
		expect(atHundred).toBeCloseTo(
			Math.exp(-ACCURACY_LOSS_CAP / ACCURACY_DECAY_SCALE),
			6
		);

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
		expect(withAdj.scaleFactor).toBe(1);
		expect(withAdj.adjustedLoss).toBe(3);
		expect(withAdj.penalizedLoss).toBe(2);
		expect(withAdj.noAdjustmentLoss).toBe(10);
		expect(withAdj.grade).toBe(3);
		expect(withAdj.score).toBeCloseTo(getMoveAccuracy(3), 6);

		const negativeBoard = evaluateMoveRating({
			playerMoveAfterAdjustment: -212,
			bestMoveAfterAdjustment: -200,
		});
		expect(negativeBoard.evalLoss).toBe(12);
		expect(negativeBoard.scaleFactor).toBe(3);
		expect(negativeBoard.adjustedLoss).toBe(4);
		expect(negativeBoard.penalizedLoss).toBe(3);
		expect(negativeBoard.grade).toBe(3);
		expect(negativeBoard.score).toBeCloseTo(getMoveAccuracy(4), 6);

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
