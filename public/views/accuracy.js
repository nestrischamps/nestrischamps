// Teq mode (leafValue_1: STANDARD and DIG regimes)
export const ACCURACY_LOSS_CAP = 1.5;
export const ACCURACY_DECAY_SCALE = 0.5;
export const MOVE_GRADE_THRESHOLDS = [0.02, 0.1, 0.3, 0.75];

// Legacy LINEOUT fallback (slow killscreen where max5TapHeight < 4)
export const LEGACY_BOARD_SCALE_DIVISOR = 100;
export const LEGACY_BOARD_SCALE_MAX = 4;
export const LEGACY_BEST_TOLERANCE = 1;
export const LEGACY_LOSS_CAP = 30;
export const LEGACY_DECAY_SCALE = 12;
export const LEGACY_MOVE_GRADE_THRESHOLDS = [1, 5, 10, 20];

export function isLeafTeqRating(ratings) {
	return (
		Boolean(ratings) &&
		typeof ratings === 'object' &&
		Number.isFinite(ratings.playerSurvivalNoAdjustment)
	);
}

export function getBoardScaleFactor(bestValue) {
	if (!Number.isFinite(bestValue) || bestValue >= 0) {
		return 1;
	}

	return Math.min(
		LEGACY_BOARD_SCALE_MAX,
		Math.max(1, 1 - bestValue / LEGACY_BOARD_SCALE_DIVISOR)
	);
}

export function createEmptyAccuracy() {
	return {
		count: 0,
		total_loss: 0,
		total_normalized_loss: 0,
		mean_loss: null,
		overall: null,
		grades: { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0 },
	};
}

export function getMoveGrade(loss, { legacy = false } = {}) {
	const thresholds = legacy
		? LEGACY_MOVE_GRADE_THRESHOLDS
		: MOVE_GRADE_THRESHOLDS;
	if (loss <= thresholds[0]) return 4;
	if (loss <= thresholds[1]) return 3;
	if (loss <= thresholds[2]) return 2;
	if (loss <= thresholds[3]) return 1;
	return 0;
}

export function getPenalizedLoss(loss, { legacy = false } = {}) {
	if (!Number.isFinite(loss)) return null;

	if (legacy) {
		return Math.min(LEGACY_LOSS_CAP, Math.max(0, loss - LEGACY_BEST_TOLERANCE));
	}

	return Math.min(ACCURACY_LOSS_CAP, Math.max(0, loss));
}

export function getAccuracyFromNormalizedLoss(meanNormalizedLoss) {
	if (!Number.isFinite(meanNormalizedLoss)) return null;

	return Math.exp(-Math.max(0, meanNormalizedLoss));
}

export function getAccuracyFromMeanLoss(
	meanPenalizedLoss,
	{ legacy = false } = {}
) {
	if (!Number.isFinite(meanPenalizedLoss)) return null;

	const decayScale = legacy ? LEGACY_DECAY_SCALE : ACCURACY_DECAY_SCALE;
	return Math.exp(-Math.max(0, meanPenalizedLoss) / decayScale);
}

export function getMoveAccuracy(loss, { legacy = false } = {}) {
	const penalizedLoss = getPenalizedLoss(loss, { legacy });
	return penalizedLoss === null
		? null
		: getAccuracyFromMeanLoss(penalizedLoss, { legacy });
}

function evaluateTeqMoveRating(ratings) {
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
	const normalizedLoss = penalizedLoss / ACCURACY_DECAY_SCALE;

	return {
		mode: 'teq',
		evalLoss,
		lossTeq: evalLoss,
		scaleFactor: 1,
		adjustedLoss: evalLoss,
		penalizedLoss,
		normalizedLoss,
		score: getAccuracyFromNormalizedLoss(normalizedLoss),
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

function evaluateLegacyMoveRating(ratings) {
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
	const afterAdjustmentLoss =
		Number.isFinite(ratings.bestMoveAfterAdjustment) &&
		Number.isFinite(ratings.playerMoveAfterAdjustment)
			? Math.max(
					0,
					ratings.bestMoveAfterAdjustment - ratings.playerMoveAfterAdjustment
				)
			: null;

	const scaleFactor = getBoardScaleFactor(bestValue);
	const adjustedLoss = evalLoss / scaleFactor;
	const penalizedLoss = getPenalizedLoss(adjustedLoss, { legacy: true });
	const normalizedLoss = penalizedLoss / LEGACY_DECAY_SCALE;

	return {
		mode: 'legacy',
		evalLoss,
		lossTeq: null,
		scaleFactor,
		adjustedLoss,
		penalizedLoss,
		normalizedLoss,
		score: getAccuracyFromNormalizedLoss(normalizedLoss),
		grade: getMoveGrade(adjustedLoss, { legacy: true }),
		bestValue,
		playerValue,
		usedAdjustment,
		noAdjustmentLoss,
		afterAdjustmentLoss,
		bestSurvival: null,
		playerSurvival: null,
		survivalDrop: null,
		bestAdvantage: null,
		playerAdvantage: null,
		advantageDrop: null,
		ratings,
	};
}

export function evaluateMoveRating(ratings) {
	if (!ratings || typeof ratings !== 'object') return null;

	return isLeafTeqRating(ratings)
		? evaluateTeqMoveRating(ratings)
		: evaluateLegacyMoveRating(ratings);
}
