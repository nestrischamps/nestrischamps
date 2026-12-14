export const ACCURACY_BEST_TOLERANCE = 1;
export const ACCURACY_DECAY_SCALE = 12;
export const MOVE_GRADE_THRESHOLDS = [1, 3, 6, 15];

export function createEmptyAccuracy() {
	return {
		count: 0,
		total_score: 0,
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

export function getMoveAccuracy(evalLoss) {
	if (!Number.isFinite(evalLoss)) return null;

	const penalizedLoss = Math.max(0, evalLoss - ACCURACY_BEST_TOLERANCE);
	return Math.exp(-penalizedLoss / ACCURACY_DECAY_SCALE);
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

	return {
		evalLoss,
		score: getMoveAccuracy(evalLoss),
		grade: getMoveGrade(evalLoss),
		bestValue,
		playerValue,
		usedAdjustment,
		noAdjustmentLoss,
		ratings,
	};
}
