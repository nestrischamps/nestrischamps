import {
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
		expect(getMoveGrade(0.02)).toBe(4);
		expect(getMoveGrade(0.021)).toBe(3);
		expect(getMoveGrade(0.1)).toBe(3);
		expect(getMoveGrade(0.101)).toBe(2);
		expect(getMoveGrade(0.3)).toBe(2);
		expect(getMoveGrade(0.301)).toBe(1);
		expect(getMoveGrade(0.75)).toBe(1);
		expect(getMoveGrade(0.751)).toBe(0);
	});

	it('caps penalized Teq loss to [0, ACCURACY_LOSS_CAP]', () => {
		expect(getPenalizedLoss(-0.1)).toBe(0);
		expect(getPenalizedLoss(0)).toBe(0);
		expect(getPenalizedLoss(0.3)).toBe(0.3);
		expect(getPenalizedLoss(2.5)).toBe(ACCURACY_LOSS_CAP);
		expect(getPenalizedLoss(NaN)).toBeNull();
		expect(getPenalizedLoss(Infinity)).toBeNull();
	});

	it('maps mean Teq loss to accuracy in (0, 1]', () => {
		expect(getAccuracyFromMeanLoss(-1)).toBe(1);
		expect(getAccuracyFromMeanLoss(0)).toBe(1);
		expect(getAccuracyFromMeanLoss(0.1)).toBeCloseTo(Math.exp(-0.1 / 0.5), 6);
		expect(getAccuracyFromMeanLoss(0.5)).toBeCloseTo(Math.exp(-1), 6);
		expect(getAccuracyFromMeanLoss(NaN)).toBeNull();
	});

	it('computes continuous move accuracy with cap and exponential decay', () => {
		expect(getMoveAccuracy(0)).toBe(1);
		expect(getMoveAccuracy(0.1)).toBeCloseTo(
			Math.exp(-0.1 / ACCURACY_DECAY_SCALE),
			6
		);
		expect(getMoveAccuracy(0.75)).toBeCloseTo(
			Math.exp(-0.75 / ACCURACY_DECAY_SCALE),
			6
		);
		expect(getMoveAccuracy(10)).toBeCloseTo(
			Math.exp(-ACCURACY_LOSS_CAP / ACCURACY_DECAY_SCALE),
			6
		);
		expect(getMoveAccuracy(NaN)).toBeNull();
	});

	it('evaluates leafValue_1 Teq ratings using min(lossNoAdj, lossAfterAdj) and exposes (S, A) drops', () => {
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
		expect(nbBetter.score).toBeCloseTo(Math.exp(-0.15 / 0.5), 6);

		// When NNB loss is smaller than NB loss, pick NNB loss and NNB (S, A)
		const nnbBetter = evaluateMoveRating({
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

		expect(nnbBetter.usedAdjustment).toBe(false);
		expect(nnbBetter.evalLoss).toBeCloseTo(0.01, 6);
		expect(nnbBetter.grade).toBe(4);
		expect(nnbBetter.survivalDrop).toBeCloseTo(0.001, 6);
		expect(nnbBetter.advantageDrop).toBeCloseTo(0.01, 6);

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
		expect(nnbOnly.evalLoss).toBeCloseTo(0.4, 6);
		expect(nnbOnly.afterAdjustmentLoss).toBeNull();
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
