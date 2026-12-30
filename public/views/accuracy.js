// Teq mode (leafValue_1: STANDARD and DIG regimes)
export const ACCURACY_DEADZONE = 0.05;
export const ACCURACY_LOSS_CAP = 1.5;
export const ACCURACY_DECAY_SCALE = 0.18;
export const MOVE_GRADE_THRESHOLDS = [0.05, 0.12, 0.25, 0.5];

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

	return Math.min(ACCURACY_LOSS_CAP, Math.max(0, lossTeq - ACCURACY_DEADZONE));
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
	const hasReachableAfterAdj =
		hasAfterAdj && Number.isFinite(ratings.bestMoveReachableAfterAdjustment);

	if (!hasNoAdj && !hasAfterAdj) return null;

	const noAdjustmentLoss = hasNoAdj
		? Math.max(0, ratings.bestMoveNoAdjustment - ratings.playerMoveNoAdjustment)
		: null;
	const rawAfterAdjustmentLoss = hasAfterAdj
		? Math.max(
				0,
				ratings.bestMoveAfterAdjustment - ratings.playerMoveAfterAdjustment
			)
		: null;
	const afterAdjustmentLoss = hasReachableAfterAdj
		? Math.max(
				0,
				ratings.bestMoveReachableAfterAdjustment -
					ratings.playerMoveAfterAdjustment
			)
		: rawAfterAdjustmentLoss;

	// Judge against reachable AfterAdjustment when available so missed
	// next-box reads count without penalizing physically unreachable moves.
	const usedAdjustment = hasAfterAdj;

	const evalLoss = usedAdjustment ? afterAdjustmentLoss : noAdjustmentLoss;
	const bestValue = usedAdjustment
		? hasReachableAfterAdj
			? ratings.bestMoveReachableAfterAdjustment
			: ratings.bestMoveAfterAdjustment
		: ratings.bestMoveNoAdjustment;
	const playerValue = usedAdjustment
		? ratings.playerMoveAfterAdjustment
		: ratings.playerMoveNoAdjustment;

	const bestSurvival = usedAdjustment
		? hasReachableAfterAdj &&
			Number.isFinite(ratings.bestSurvivalReachableAfterAdjustment)
			? ratings.bestSurvivalReachableAfterAdjustment
			: ratings.bestSurvivalAfterAdjustment
		: ratings.bestSurvivalNoAdjustment;
	const playerSurvival = usedAdjustment
		? ratings.playerSurvivalAfterAdjustment
		: ratings.playerSurvivalNoAdjustment;
	const bestAdvantage = usedAdjustment
		? hasReachableAfterAdj &&
			Number.isFinite(ratings.bestAdvantageReachableAfterAdjustment)
			? ratings.bestAdvantageReachableAfterAdjustment
			: ratings.bestAdvantageAfterAdjustment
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

	const isAdjustmentMiss = Boolean(
		usedAdjustment &&
		noAdjustmentLoss !== null &&
		evalLoss > MOVE_GRADE_THRESHOLDS[1] &&
		noAdjustmentLoss <= MOVE_GRADE_THRESHOLDS[1]
	);

	return {
		evalLoss,
		lossTeq: evalLoss,
		penalizedLoss,
		score: getAccuracyFromMeanLoss(penalizedLoss),
		grade: getMoveGrade(evalLoss),
		bestValue,
		playerValue,
		usedAdjustment,
		isAdjustmentMiss,
		noAdjustmentLoss,
		afterAdjustmentLoss,
		rawAfterAdjustmentLoss,
		bestSurvival: Number.isFinite(bestSurvival) ? bestSurvival : null,
		playerSurvival: Number.isFinite(playerSurvival) ? playerSurvival : null,
		survivalDrop,
		bestAdvantage: Number.isFinite(bestAdvantage) ? bestAdvantage : null,
		playerAdvantage: Number.isFinite(playerAdvantage) ? playerAdvantage : null,
		advantageDrop,
		ratings,
	};
}
