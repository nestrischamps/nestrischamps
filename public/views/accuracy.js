// Teq mode (leafValue_1: STANDARD and DIG regimes)
export const ACCURACY_LOSS_CAP = 1.5;
export const ACCURACY_DECAY_SCALE = 0.5;
export const MOVE_GRADE_THRESHOLDS = [0.02, 0.1, 0.3, 0.75];

export function isLeafTeqRating(ratings) {
	return (
		Boolean(ratings) &&
		typeof ratings === 'object' &&
		Number.isFinite(ratings.playerSurvivalNoAdjustment)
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

export function getMoveGrade(lossTeq) {
	if (lossTeq <= MOVE_GRADE_THRESHOLDS[0]) return 4;
	if (lossTeq <= MOVE_GRADE_THRESHOLDS[1]) return 3;
	if (lossTeq <= MOVE_GRADE_THRESHOLDS[2]) return 2;
	if (lossTeq <= MOVE_GRADE_THRESHOLDS[3]) return 1;
	return 0;
}

export function getPenalizedLoss(lossTeq) {
	if (!Number.isFinite(lossTeq)) return null;

	return Math.min(ACCURACY_LOSS_CAP, Math.max(0, lossTeq));
}

export function getAccuracyFromMeanLoss(meanPenalizedLoss) {
	if (!Number.isFinite(meanPenalizedLoss)) return null;

	return Math.exp(-Math.max(0, meanPenalizedLoss) / ACCURACY_DECAY_SCALE);
}

export function getMoveAccuracy(lossTeq) {
	const penalizedLoss = getPenalizedLoss(lossTeq);
	return penalizedLoss === null ? null : getAccuracyFromMeanLoss(penalizedLoss);
}

export function evaluateMoveRating(ratings) {
	// Skip LINEOUT legacy ratings (no playerSurvivalNoAdjustment) so non-Teq
	// killscreen eval points are never mixed into Teq game accuracy.
	if (!isLeafTeqRating(ratings)) return null;

	const hasNoAdj =
		Number.isFinite(ratings.bestMoveNoAdjustment) &&
		Number.isFinite(ratings.playerMoveNoAdjustment);
	const hasAfterAdj =
		Number.isFinite(ratings.bestMoveAfterAdjustment) &&
		Number.isFinite(ratings.playerMoveAfterAdjustment);

	if (!hasNoAdj && !hasAfterAdj) return null;

	const noAdjustmentLoss = hasNoAdj
		? Math.max(0, ratings.bestMoveNoAdjustment - ratings.playerMoveNoAdjustment)
		: null;
	const afterAdjustmentLoss = hasAfterAdj
		? Math.max(
				0,
				ratings.bestMoveAfterAdjustment - ratings.playerMoveAfterAdjustment
			)
		: null;

	// Use the lower of NNB and NB loss so players are not penalized for committing
	// to the optimal NNB placement before reacting to the next box.
	const usedAdjustment =
		hasAfterAdj && (!hasNoAdj || afterAdjustmentLoss <= noAdjustmentLoss);

	const evalLoss = usedAdjustment ? afterAdjustmentLoss : noAdjustmentLoss;
	const bestValue = usedAdjustment
		? ratings.bestMoveAfterAdjustment
		: ratings.bestMoveNoAdjustment;
	const playerValue = usedAdjustment
		? ratings.playerMoveAfterAdjustment
		: ratings.playerMoveNoAdjustment;

	const bestSurvival = usedAdjustment
		? ratings.bestSurvivalAfterAdjustment
		: ratings.bestSurvivalNoAdjustment;
	const playerSurvival = usedAdjustment
		? ratings.playerSurvivalAfterAdjustment
		: ratings.playerSurvivalNoAdjustment;
	const bestAdvantage = usedAdjustment
		? ratings.bestAdvantageAfterAdjustment
		: ratings.bestAdvantageNoAdjustment;
	const playerAdvantage = usedAdjustment
		? ratings.playerAdvantageAfterAdjustment
		: ratings.playerAdvantageNoAdjustment;

	const survivalDrop =
		Number.isFinite(bestSurvival) && Number.isFinite(playerSurvival)
			? bestSurvival - playerSurvival
			: null;
	const advantageDrop =
		Number.isFinite(bestAdvantage) && Number.isFinite(playerAdvantage)
			? bestAdvantage - playerAdvantage
			: null;

	const penalizedLoss = getPenalizedLoss(evalLoss);
	if (penalizedLoss === null) return null;

	return {
		evalLoss,
		lossTeq: evalLoss,
		penalizedLoss,
		score: getAccuracyFromMeanLoss(penalizedLoss),
		grade: getMoveGrade(evalLoss),
		bestValue,
		playerValue,
		usedAdjustment,
		noAdjustmentLoss,
		afterAdjustmentLoss,
		bestSurvival: Number.isFinite(bestSurvival) ? bestSurvival : null,
		playerSurvival: Number.isFinite(playerSurvival) ? playerSurvival : null,
		survivalDrop,
		bestAdvantage: Number.isFinite(bestAdvantage) ? bestAdvantage : null,
		playerAdvantage: Number.isFinite(playerAdvantage) ? playerAdvantage : null,
		advantageDrop,
		ratings,
	};
}
