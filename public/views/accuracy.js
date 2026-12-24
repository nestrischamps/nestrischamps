export const ACCURACY_BOARD_SCALE_DIVISOR = 100;
export const ACCURACY_BOARD_SCALE_MAX = 4;
export const ACCURACY_BEST_TOLERANCE = 1;
export const ACCURACY_LOSS_CAP = 30;
export const ACCURACY_DECAY_SCALE = 12;
export const MOVE_GRADE_THRESHOLDS = [1, 5, 10, 20];

export function getBoardScaleFactor(bestValue) {
	if (!Number.isFinite(bestValue) || bestValue >= 0) {
		return 1;
	}

	return Math.min(
		ACCURACY_BOARD_SCALE_MAX,
		Math.max(1, 1 - bestValue / ACCURACY_BOARD_SCALE_DIVISOR)
	);
}

export function createEmptyAccuracy() {
	return {
		count: 0,
		total_loss: 0,
		mean_loss: null,
		overall: null,
		grades: { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0 },
	};
}

export function getMoveGrade(evalLoss) {
	if (evalLoss <= MOVE_GRADE_THRESHOLDS[0]) return 4;
	if (evalLoss <= MOVE_GRADE_THRESHOLDS[1]) return 3;
	if (evalLoss <= MOVE_GRADE_THRESHOLDS[2]) return 2;
	if (evalLoss <= MOVE_GRADE_THRESHOLDS[3]) return 1;
	return 0;
}

export function getPenalizedLoss(evalLoss) {
	if (!Number.isFinite(evalLoss)) return null;

	return Math.min(
		ACCURACY_LOSS_CAP,
		Math.max(0, evalLoss - ACCURACY_BEST_TOLERANCE)
	);
}

export function getAccuracyFromMeanLoss(meanPenalizedLoss) {
	if (!Number.isFinite(meanPenalizedLoss)) return null;

	return Math.exp(-Math.max(0, meanPenalizedLoss) / ACCURACY_DECAY_SCALE);
}

export function getMoveAccuracy(evalLoss) {
	const penalizedLoss = getPenalizedLoss(evalLoss);
	return penalizedLoss === null ? null : getAccuracyFromMeanLoss(penalizedLoss);
}

export function evaluateMoveRating(ratings) {
	if (!ratings || typeof ratings !== 'object') return null;

	let bestValue, playerValue, usedAdjustment;

	if (
		Number.isFinite(ratings.bestMoveAfterAdjustment) &&
		Number.isFinite(ratings.playerMoveAfterAdjustment)
	) {
		bestValue = ratings.bestMoveAfterAdjustment;
		playerValue = ratings.playerMoveAfterAdjustment;
		usedAdjustment = true;
	} else if (
		Number.isFinite(ratings.bestMoveNoAdjustment) &&
		Number.isFinite(ratings.playerMoveNoAdjustment)
	) {
		bestValue = ratings.bestMoveNoAdjustment;
		playerValue = ratings.playerMoveNoAdjustment;
		usedAdjustment = false;
	} else {
		return null;
	}

	const evalLoss = Math.max(0, bestValue - playerValue);
	const noAdjustmentLoss =
		Number.isFinite(ratings.bestMoveNoAdjustment) &&
		Number.isFinite(ratings.playerMoveNoAdjustment)
			? Math.max(
					0,
					ratings.bestMoveNoAdjustment - ratings.playerMoveNoAdjustment
				)
			: null;

	const scaleFactor = getBoardScaleFactor(bestValue);
	const adjustedLoss = evalLoss / scaleFactor;
	const penalizedLoss = getPenalizedLoss(adjustedLoss);

	return {
		evalLoss,
		scaleFactor,
		adjustedLoss,
		penalizedLoss,
		score: getAccuracyFromMeanLoss(penalizedLoss),
		grade: getMoveGrade(adjustedLoss),
		bestValue,
		playerValue,
		usedAdjustment,
		noAdjustmentLoss,
		ratings,
	};
}
