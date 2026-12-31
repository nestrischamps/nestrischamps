export const MISTAKE_MAX_GRADE = 1;
export const MIN_PLAYBACK_SPEED = 0.25;

export function formatPlaybackSpeed(scale) {
	return `${Number(scale.toFixed(2))}x`;
}

export function getMistakePieceIndices(pieces, maxGrade = MISTAKE_MAX_GRADE) {
	if (!Array.isArray(pieces) || pieces.length === 0) return [];
	const indices = [];
	for (let i = 0; i < pieces.length; i++) {
		const piece = pieces[i];
		if (piece?.frame && piece?.rating && piece.rating.grade <= maxGrade) {
			indices.push(i);
		}
	}
	return indices;
}

export function findAdjacentMistakePieceIndex(
	pieces,
	currentPieceIndex,
	currentFrameIdx,
	direction,
	maxGrade = MISTAKE_MAX_GRADE
) {
	if (!Array.isArray(pieces) || pieces.length === 0 || !direction) return -1;

	const mistakes = getMistakePieceIndices(pieces, maxGrade);
	if (mistakes.length === 0) return -1;

	if (direction > 0) {
		for (let i = 0; i < mistakes.length; i++) {
			if (mistakes[i] > currentPieceIndex) return mistakes[i];
		}
		return -1;
	}

	// If mid-fall on a mistake or blunder, jump back to its spawn frame first.
	if (currentPieceIndex >= 0 && currentPieceIndex < pieces.length) {
		const cur = pieces[currentPieceIndex];
		if (
			cur?.frame &&
			cur?.rating &&
			cur.rating.grade <= maxGrade &&
			cur.frame.idx < currentFrameIdx
		) {
			return currentPieceIndex;
		}
	}

	for (let i = mistakes.length - 1; i >= 0; i--) {
		if (mistakes[i] < currentPieceIndex) return mistakes[i];
	}
	return -1;
}

export function buildPieceEvalOrder(totalPieces, startIndex = 0) {
	if (!Number.isInteger(totalPieces) || totalPieces <= 0) return [];

	const rawStart = Number.isFinite(startIndex) ? Math.trunc(startIndex) : 0;
	const start = Math.max(0, Math.min(totalPieces - 1, rawStart));
	const order = [start];

	for (
		let offset = 1;
		start - offset >= 0 || start + offset < totalPieces;
		offset++
	) {
		if (start - offset >= 0) order.push(start - offset);
		if (start + offset < totalPieces) order.push(start + offset);
	}

	return order;
}

export function findClearFrame(frames, clearIndex) {
	if (
		!Array.isArray(frames) ||
		frames.length === 0 ||
		!Number.isInteger(clearIndex) ||
		clearIndex < 0
	) {
		return null;
	}

	let lo = 0;
	let hi = frames.length - 1;
	let found = -1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if (frames[mid].clears.length > clearIndex) {
			found = mid;
			hi = mid - 1;
		} else {
			lo = mid + 1;
		}
	}

	return found >= 0 ? frames[found] : null;
}
