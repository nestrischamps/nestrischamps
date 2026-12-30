import {
	ACCURACY_DEADZONE,
	ACCURACY_DECAY_SCALE,
	ACCURACY_LOSS_CAP,
	createEmptyAccuracy,
	evaluateMoveRating,
	getAccuracyFromMeanLoss,
	getMoveAccuracy,
	getMoveGrade,
	getPenalizedLoss,
	isLeafTeqRating,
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

	it('detects leafValue_1 Teq ratings vs legacy LINEOUT ratings', () => {
		expect(
			isLeafTeqRating({
				playerMoveNoAdjustment: 33.4,
				bestMoveNoAdjustment: 33.8,
				playerSurvivalNoAdjustment: 0.99,
			})
		).toBe(true);
		expect(
			isLeafTeqRating({
				playerMoveNoAdjustment: 20,
				bestMoveNoAdjustment: 30,
			})
		).toBe(false);
		expect(isLeafTeqRating(null)).toBe(false);
	});

	it('maps Teq loss to discrete grades 0..4', () => {
		expect(getMoveGrade(0)).toBe(4);
		expect(getMoveGrade(0.05)).toBe(4);
		expect(getMoveGrade(0.051)).toBe(3);
		expect(getMoveGrade(0.12)).toBe(3);
		expect(getMoveGrade(0.121)).toBe(2);
		expect(getMoveGrade(0.25)).toBe(2);
		expect(getMoveGrade(0.251)).toBe(1);
		expect(getMoveGrade(0.5)).toBe(1);
		expect(getMoveGrade(0.501)).toBe(0);
	});

	it('subtracts deadzone and caps penalized Teq loss to [0, ACCURACY_LOSS_CAP]', () => {
		expect(getPenalizedLoss(-0.1)).toBe(0);
		expect(getPenalizedLoss(0)).toBe(0);
		expect(getPenalizedLoss(ACCURACY_DEADZONE)).toBe(0);
		expect(getPenalizedLoss(0.3)).toBeCloseTo(0.3 - ACCURACY_DEADZONE, 6);
		expect(getPenalizedLoss(2.5)).toBe(ACCURACY_LOSS_CAP);
		expect(getPenalizedLoss(NaN)).toBeNull();
		expect(getPenalizedLoss(Infinity)).toBeNull();
	});

	it('maps mean Teq loss to accuracy in (0, 1]', () => {
		expect(getAccuracyFromMeanLoss(-1)).toBe(1);
		expect(getAccuracyFromMeanLoss(0)).toBe(1);
		expect(getAccuracyFromMeanLoss(0.1)).toBeCloseTo(
			Math.exp(-0.1 / ACCURACY_DECAY_SCALE),
			6
		);
		expect(getAccuracyFromMeanLoss(0.5)).toBeCloseTo(
			Math.exp(-0.5 / ACCURACY_DECAY_SCALE),
			6
		);
		expect(getAccuracyFromMeanLoss(NaN)).toBeNull();
	});

	it('computes continuous move accuracy with deadzone, cap, and exponential decay', () => {
		expect(getMoveAccuracy(0)).toBe(1);
		expect(getMoveAccuracy(ACCURACY_DEADZONE)).toBe(1);
		expect(getMoveAccuracy(0.1)).toBeCloseTo(
			Math.exp(-(0.1 - ACCURACY_DEADZONE) / ACCURACY_DECAY_SCALE),
			6
		);
		expect(getMoveAccuracy(0.75)).toBeCloseTo(
			Math.exp(-(0.75 - ACCURACY_DEADZONE) / ACCURACY_DECAY_SCALE),
			6
		);
		expect(getMoveAccuracy(10)).toBeCloseTo(
			Math.exp(-ACCURACY_LOSS_CAP / ACCURACY_DECAY_SCALE),
			6
		);
		expect(getMoveAccuracy(NaN)).toBeNull();
	});

	it('uses afterAdjustmentLoss when present and falls back to noAdjustmentLoss for NNB', () => {
		const nbBetter = evaluateMoveRating({
			playerMoveNoAdjustment: 33.4,
			bestMoveNoAdjustment: 33.9,
			playerSurvivalNoAdjustment: 0.985,
			bestSurvivalNoAdjustment: 0.996,
			playerAdvantageNoAdjustment: 0.05,
			bestAdvantageNoAdjustment: 0.28,
			playerMoveAfterAdjustment: 9.6,
			bestMoveAfterAdjustment: 9.75,
			playerSurvivalAfterAdjustment: 0.99,
			bestSurvivalAfterAdjustment: 0.996,
			playerAdvantageAfterAdjustment: 0.2,
			bestAdvantageAfterAdjustment: 0.3,
		});

		expect(nbBetter.usedAdjustment).toBe(true);
		expect(nbBetter.evalLoss).toBeCloseTo(0.15, 6);
		expect(nbBetter.lossTeq).toBeCloseTo(0.15, 6);
		expect(nbBetter.noAdjustmentLoss).toBeCloseTo(0.5, 6);
		expect(nbBetter.afterAdjustmentLoss).toBeCloseTo(0.15, 6);
		expect(nbBetter.survivalDrop).toBeCloseTo(0.006, 6);
		expect(nbBetter.advantageDrop).toBeCloseTo(0.1, 6);
		expect(nbBetter.grade).toBe(2);
		expect(nbBetter.score).toBeCloseTo(
			Math.exp(-(0.15 - ACCURACY_DEADZONE) / ACCURACY_DECAY_SCALE),
			6
		);

		// When AfterAdjustment exists, a smaller NoAdjustment loss must not mask a missed next box
		const missedNextBox = evaluateMoveRating({
			playerMoveNoAdjustment: 33.89,
			bestMoveNoAdjustment: 33.9,
			playerSurvivalNoAdjustment: 0.995,
			bestSurvivalNoAdjustment: 0.996,
			playerAdvantageNoAdjustment: 0.27,
			bestAdvantageNoAdjustment: 0.28,
			playerMoveAfterAdjustment: 9.3,
			bestMoveAfterAdjustment: 9.75,
			playerSurvivalAfterAdjustment: 0.98,
			bestSurvivalAfterAdjustment: 0.996,
			playerAdvantageAfterAdjustment: 0.0,
			bestAdvantageAfterAdjustment: 0.35,
		});

		expect(missedNextBox.usedAdjustment).toBe(true);
		expect(missedNextBox.isAdjustmentMiss).toBe(true);
		expect(missedNextBox.evalLoss).toBeCloseTo(0.45, 6);
		expect(missedNextBox.noAdjustmentLoss).toBeCloseTo(0.01, 6);
		expect(missedNextBox.afterAdjustmentLoss).toBeCloseTo(0.45, 6);
		expect(missedNextBox.rawAfterAdjustmentLoss).toBeCloseTo(0.45, 6);
		expect(missedNextBox.grade).toBe(1);
		expect(missedNextBox.survivalDrop).toBeCloseTo(0.016, 6);
		expect(missedNextBox.advantageDrop).toBeCloseTo(0.35, 6);

		// Reachable AfterAdjustment replaces raw AfterAdjustment when present
		const unreachableSpared = evaluateMoveRating({
			playerMoveNoAdjustment: 33.9,
			bestMoveNoAdjustment: 33.9,
			playerSurvivalNoAdjustment: 0.996,
			bestSurvivalNoAdjustment: 0.996,
			playerAdvantageNoAdjustment: 0.25,
			bestAdvantageNoAdjustment: 0.25,
			playerMoveAfterAdjustment: 9.2,
			bestMoveAfterAdjustment: 9.8,
			bestMoveReachableAfterAdjustment: 9.25,
			playerSurvivalAfterAdjustment: 0.99,
			bestSurvivalAfterAdjustment: 0.999,
			bestSurvivalReachableAfterAdjustment: 0.992,
			playerAdvantageAfterAdjustment: 0.1,
			bestAdvantageAfterAdjustment: 0.5,
			bestAdvantageReachableAfterAdjustment: 0.15,
		});

		expect(unreachableSpared.usedAdjustment).toBe(true);
		expect(unreachableSpared.evalLoss).toBeCloseTo(0.05, 6);
		expect(unreachableSpared.afterAdjustmentLoss).toBeCloseTo(0.05, 6);
		expect(unreachableSpared.rawAfterAdjustmentLoss).toBeCloseTo(0.6, 6);
		expect(unreachableSpared.bestValue).toBeCloseTo(9.25, 6);
		expect(unreachableSpared.bestSurvival).toBeCloseTo(0.992, 6);
		expect(unreachableSpared.survivalDrop).toBeCloseTo(0.002, 6);
		expect(unreachableSpared.bestAdvantage).toBeCloseTo(0.15, 6);
		expect(unreachableSpared.advantageDrop).toBeCloseTo(0.05, 6);
		expect(unreachableSpared.isAdjustmentMiss).toBe(false);

		// Pure NNB rating (no AfterAdjustment keys)
		const nnbOnly = evaluateMoveRating({
			playerMoveNoAdjustment: 33.5,
			bestMoveNoAdjustment: 33.9,
			playerSurvivalNoAdjustment: 0.98,
			bestSurvivalNoAdjustment: 0.99,
			playerAdvantageNoAdjustment: 0.1,
			bestAdvantageNoAdjustment: 0.2,
		});

		expect(nnbOnly.usedAdjustment).toBe(false);
		expect(nnbOnly.isAdjustmentMiss).toBe(false);
		expect(nnbOnly.evalLoss).toBeCloseTo(0.4, 6);
		expect(nnbOnly.afterAdjustmentLoss).toBeNull();
		expect(nnbOnly.rawAfterAdjustmentLoss).toBeNull();
		expect(nnbOnly.grade).toBe(1);
	});

	it('skips legacy LINEOUT ratings and invalid payloads by returning null', () => {
		expect(
			evaluateMoveRating({
				playerMoveNoAdjustment: -6.98,
				bestMoveNoAdjustment: 6.71,
				playerMoveAfterAdjustment: -12.6,
				bestMoveAfterAdjustment: 3.35,
			})
		).toBeNull();
		expect(evaluateMoveRating(null)).toBeNull();
		expect(evaluateMoveRating({})).toBeNull();
		expect(
			evaluateMoveRating({
				playerSurvivalNoAdjustment: 0.99,
				playerMoveAfterAdjustment: NaN,
				bestMoveAfterAdjustment: 9.7,
			})
		).toBeNull();
	});
});
