import {
	DROUGHT_PANIC_THRESHOLD,
	EFF_LINE_VALUES,
	SCORE_BASES,
	TRANSITIONS,
	getEfficiencyRatio,
} from './constants.js';
import {
	MOVE_GRADE_THRESHOLDS,
	getAccuracyFromMeanLoss,
	getMoveGrade,
	getPenalizedLoss,
} from './accuracy.js';

export const RUNWAY_THRESHOLDS = [19, 29, 39];
const BLUNDER_THRESHOLD = MOVE_GRADE_THRESHOLDS[3];
const MAX_STORY_CUES = 3;

function getTetrisValue(level) {
	return SCORE_BASES[4] * (level + 1);
}

function getScoreLeader(p1, p2) {
	const s1 = p1?.score;
	const s2 = p2?.score;
	if (!Number.isFinite(s1) || !Number.isFinite(s2)) return null;
	if (s1 > s2) return 0;
	if (s2 > s1) return 1;
	return null;
}

export function getThresholdLines(startLevel, targetLevel) {
	if (!Number.isFinite(startLevel) || !Number.isFinite(targetLevel)) {
		return null;
	}
	if (startLevel >= targetLevel) return null;

	const transition = TRANSITIONS[startLevel];
	if (!Number.isFinite(transition)) return null;

	return transition + (targetLevel - startLevel - 1) * 10;
}

export function computeTetrisDiffForScores(leaderScore, laggardScore, state) {
	if (!Number.isFinite(leaderScore) || !Number.isFinite(laggardScore)) {
		return 0;
	}
	let diff = leaderScore - laggardScore;
	if (diff <= 0) return 0;

	if (
		!state ||
		!Number.isFinite(state.lines) ||
		!Number.isFinite(state.level) ||
		!Number.isFinite(state.startLevel)
	) {
		return 0;
	}

	const transition = TRANSITIONS[state.startLevel];
	if (!Number.isFinite(transition)) return 0;

	let lines = state.lines;
	let level = Math.max(0, state.level);
	let tetrises = 0;

	while (diff > 0) {
		if (lines >= transition - 4 && lines % 10 >= 6) {
			level += 1;
		}
		lines += 4;
		tetrises += 1;
		diff -= getTetrisValue(level);
	}

	tetrises += diff / getTetrisValue(level);
	return tetrises;
}

function getRunwayValue(player, threshold) {
	if (!player || player.startLevel >= threshold) return null;
	const key = `LV${threshold}`;
	const val = player?.runways?.[key];
	return Number.isFinite(val) ? val : null;
}

function getProjectionValue(player, threshold) {
	if (!player || player.startLevel >= threshold) return null;
	const key = `LV${threshold}`;
	const val = player?.projections?.[key];
	return Number.isFinite(val) ? val : null;
}

function isThresholdLocked(player, threshold) {
	if (!player) return false;
	return (
		Boolean(player.over) ||
		player.level >= threshold ||
		player.startLevel >= threshold
	);
}

export function computeRunwayComparison(p1, p2) {
	const p1Live = Boolean(p1 && !p1.over);
	const p2Live = Boolean(p2 && !p2.over);

	let activeThreshold = null;
	for (const threshold of RUNWAY_THRESHOLDS) {
		const visible = Boolean(
			(p1 && p1.startLevel < threshold) || (p2 && p2.startLevel < threshold)
		);
		if (!visible) continue;
		if ((p1Live && p1.level < threshold) || (p2Live && p2.level < threshold)) {
			activeThreshold = threshold;
			break;
		}
	}

	let rayThreshold = null;
	const livePlayers = [p1, p2].filter(p => p && !p.over);
	if (livePlayers.length === 2) {
		const maxLevel = Math.max(livePlayers[0].level, livePlayers[1].level);
		const maxStart = Math.max(
			livePlayers[0].startLevel,
			livePlayers[1].startLevel
		);
		for (const threshold of RUNWAY_THRESHOLDS) {
			if (maxLevel < threshold && maxStart < threshold) {
				rayThreshold = threshold;
				break;
			}
		}
	} else if (livePlayers.length === 1) {
		const live = livePlayers[0];
		for (const threshold of RUNWAY_THRESHOLDS) {
			if (live.level < threshold && live.startLevel < threshold) {
				rayThreshold = threshold;
				break;
			}
		}
	}

	const rows = RUNWAY_THRESHOLDS.map(threshold => {
		const visible = Boolean(
			(p1 && p1.startLevel < threshold) || (p2 && p2.startLevel < threshold)
		);
		const p1Runway = getRunwayValue(p1, threshold);
		const p2Runway = getRunwayValue(p2, threshold);
		const p1Projection = getProjectionValue(p1, threshold);
		const p2Projection = getProjectionValue(p2, threshold);
		const p1Locked = isThresholdLocked(p1, threshold);
		const p2Locked = isThresholdLocked(p2, threshold);
		const p1TargetLines = p1
			? getThresholdLines(p1.startLevel, threshold)
			: null;
		const p2TargetLines = p2
			? getThresholdLines(p2.startLevel, threshold)
			: null;

		let scoreDiff = null;
		let tetrisDiff = null;
		let leader = null;

		if (p1Runway !== null && p2Runway !== null) {
			scoreDiff = p1Runway - p2Runway;
			if (scoreDiff > 0) {
				leader = 0;
				const laggardState =
					p2.level >= threshold
						? {
								lines: p2TargetLines ?? p2.lines,
								level: threshold,
								startLevel: p2.startLevel,
							}
						: {
								lines: p2.lines,
								level: p2.level,
								startLevel: p2.startLevel,
							};
				tetrisDiff = computeTetrisDiffForScores(
					p1Runway,
					p2Runway,
					laggardState
				);
			} else if (scoreDiff < 0) {
				leader = 1;
				const laggardState =
					p1.level >= threshold
						? {
								lines: p1TargetLines ?? p1.lines,
								level: threshold,
								startLevel: p1.startLevel,
							}
						: {
								lines: p1.lines,
								level: p1.level,
								startLevel: p1.startLevel,
							};
				tetrisDiff = -computeTetrisDiffForScores(
					p2Runway,
					p1Runway,
					laggardState
				);
			} else {
				tetrisDiff = 0;
			}
		}

		return {
			threshold,
			visible,
			p1Runway,
			p2Runway,
			p1Projection,
			p2Projection,
			p1Locked,
			p2Locked,
			p1TargetLines,
			p2TargetLines,
			scoreDiff,
			tetrisDiff,
			leader,
			isActive: threshold === activeThreshold,
		};
	});

	const scoreLeader = getScoreLeader(p1, p2);
	const activeRow = rows.find(row => row.threshold === activeThreshold) || null;
	const isRunwaySplit = Boolean(
		p1Live &&
		p2Live &&
		activeRow &&
		activeRow.leader !== null &&
		scoreLeader !== null &&
		scoreLeader !== activeRow.leader
	);

	return {
		activeThreshold,
		rayThreshold,
		rows,
		isRunwaySplit,
	};
}

function recordMonotonicByLines(series, sample) {
	if (!Array.isArray(series) || !sample || !Number.isFinite(sample.lines)) {
		return series;
	}

	const copy = { ...sample };
	const last = series[series.length - 1];

	if (!last) {
		series.push(copy);
		return series;
	}

	if (copy.lines === last.lines) {
		series[series.length - 1] = copy;
		return series;
	}

	if (copy.lines > last.lines) {
		series.push(copy);
	}

	return series;
}

export function recordScoreByLinesSample(series, sample) {
	return recordMonotonicByLines(series, sample);
}

export function recordClearByLinesSample(series, sample) {
	return recordMonotonicByLines(series, sample);
}

export function alignSeriesByLines(p1Series, p2Series, valueAccessor) {
	const s1 = Array.isArray(p1Series) ? p1Series : [];
	const s2 = Array.isArray(p2Series) ? p2Series : [];
	const accessor =
		typeof valueAccessor === 'function' ? valueAccessor : entry => entry?.value;

	const p1MaxLines = s1.length ? s1[s1.length - 1].lines : null;
	const p2MaxLines = s2.length ? s2[s2.length - 1].lines : null;
	const sharedMaxLines =
		p1MaxLines !== null && p2MaxLines !== null
			? Math.min(p1MaxLines, p2MaxLines)
			: null;
	const maxLines = Math.max(p1MaxLines ?? 0, p2MaxLines ?? 0);

	const unionLines = [];
	const deltaPoints = [];

	let i = 0;
	let j = 0;
	let p1Val = null;
	let p2Val = null;
	let hasP1 = false;
	let hasP2 = false;

	while (i < s1.length || j < s2.length) {
		const next1 = i < s1.length ? s1[i].lines : Infinity;
		const next2 = j < s2.length ? s2[j].lines : Infinity;
		const lines = Math.min(next1, next2);

		if (next1 === lines) {
			p1Val = accessor(s1[i]);
			hasP1 = true;
			i += 1;
		}
		if (next2 === lines) {
			p2Val = accessor(s2[j]);
			hasP2 = true;
			j += 1;
		}

		unionLines.push(lines);

		if (
			sharedMaxLines !== null &&
			lines <= sharedMaxLines &&
			hasP1 &&
			hasP2 &&
			Number.isFinite(p1Val) &&
			Number.isFinite(p2Val)
		) {
			deltaPoints.push({
				lines,
				p1Value: p1Val,
				p2Value: p2Val,
				delta: p1Val - p2Val,
			});
		}
	}

	return {
		p1MaxLines,
		p2MaxLines,
		sharedMaxLines,
		maxLines,
		unionLines,
		deltaPoints,
	};
}

export function buildPieceAccuracySeries(pieces, maxWindow = 314) {
	const list = Array.isArray(pieces) ? pieces : [];
	// Exclude the currently falling piece so ratings never spoil the active drop.
	const end = Math.max(0, list.length - 1);
	const drawStart = Math.max(0, end - Math.max(1, maxWindow));

	const grades = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0 };
	const lossWindow = new Float64Array(50);
	let winPos = 0;
	let winCount = 0;
	const points = [];

	let ratedCount = 0;
	let skippedCount = 0;
	let totalLoss = 0;
	let lastRating = null;

	for (let idx = 0; idx < end; idx++) {
		const piece = list[idx];
		if (!piece) continue;

		if (piece.rating_skipped) {
			skippedCount += 1;
		}

		const rating = piece.rating;
		if (!rating) continue;

		const evalLoss = Number.isFinite(rating.evalLoss)
			? rating.evalLoss
			: Number.isFinite(rating.lossTeq)
				? rating.lossTeq
				: null;
		const penalizedLoss = Number.isFinite(rating.penalizedLoss)
			? rating.penalizedLoss
			: getPenalizedLoss(evalLoss);
		if (penalizedLoss === null) continue;

		const grade = Number.isInteger(rating.grade)
			? rating.grade
			: getMoveGrade(evalLoss ?? 0);
		const isBlunder =
			grade === 0 || (evalLoss !== null && evalLoss > BLUNDER_THRESHOLD);

		ratedCount += 1;
		totalLoss += penalizedLoss;
		lossWindow[winPos] = penalizedLoss;
		winPos = (winPos + 1) % 50;
		if (winCount < 50) {
			winCount += 1;
		}
		grades[grade] = (grades[grade] ?? 0) + 1;
		lastRating = rating;

		if (idx >= drawStart) {
			points.push({
				slot: idx - drawStart,
				accuracy: getAccuracyFromMeanLoss(totalLoss / ratedCount),
				grade,
				evalLoss: evalLoss ?? penalizedLoss,
				isBlunder,
			});
		}
	}

	const meanLoss = ratedCount > 0 ? totalLoss / ratedCount : null;
	const overall = ratedCount > 0 ? getAccuracyFromMeanLoss(meanLoss) : null;

	let l50 = null;
	let l20 = null;
	if (winCount > 0) {
		let sum50 = 0;
		let sum20 = 0;
		const count20 = Math.min(20, winCount);
		const startIdx = winCount < 50 ? 0 : winPos;
		const start20 = winCount - count20;
		for (let i = 0; i < winCount; i++) {
			const val = lossWindow[(startIdx + i) % 50];
			sum50 += val;
			if (i >= start20) {
				sum20 += val;
			}
		}
		l50 = getAccuracyFromMeanLoss(sum50 / winCount);
		l20 = getAccuracyFromMeanLoss(sum20 / count20);
	}

	return {
		ratedCount,
		skippedCount,
		overall,
		meanLoss,
		l20,
		l50,
		grades,
		bestPct: ratedCount > 0 ? grades[4] / ratedCount : null,
		blunders: grades[0],
		lastRating,
		drawStart,
		points,
	};
}

export function computeRollingEfficiency(clears) {
	const list = Array.isArray(clears) ? clears : [];

	let allLines = 0;
	let allValue = 0;
	let lines50 = 0;
	let value50 = 0;
	let lines20 = 0;
	let value20 = 0;

	for (let i = list.length - 1; i >= 0; i--) {
		const cleared = list[i]?.cleared || 0;
		if (cleared <= 0 || cleared > 4) continue;

		const lineVal = EFF_LINE_VALUES[cleared];
		allLines += cleared;
		allValue += cleared * lineVal;

		if (lines50 < 50) {
			const take = Math.min(cleared, 50 - lines50);
			lines50 += take;
			value50 += take * lineVal;
		}

		if (lines20 < 20) {
			const take = Math.min(cleared, 20 - lines20);
			lines20 += take;
			value20 += take * lineVal;
		}
	}

	const formatBucket = (lines, value) => {
		if (lines <= 0) return { raw: null, ratio: 0 };
		const raw = value / lines;
		return { raw, ratio: getEfficiencyRatio(raw) };
	};

	return {
		all: formatBucket(allLines, allValue),
		last50: formatBucket(lines50, value50),
		last20: formatBucket(lines20, value20),
	};
}

export function computeClearStreaks(clears) {
	const list = Array.isArray(clears) ? clears : [];

	let currentTetrisStreak = 0;
	let maxTetrisStreak = 0;
	let currentBurn = 0;
	let maxBurn = 0;

	for (let i = 0; i < list.length; i++) {
		const cleared = list[i]?.cleared || 0;
		if (cleared === 4) {
			currentTetrisStreak += 1;
			if (currentTetrisStreak > maxTetrisStreak) {
				maxTetrisStreak = currentTetrisStreak;
			}
			currentBurn = 0;
		} else if (cleared > 0 && cleared < 4) {
			currentTetrisStreak = 0;
			currentBurn += cleared;
			if (currentBurn > maxBurn) {
				maxBurn = currentBurn;
			}
		}
	}

	return {
		currentTetrisStreak,
		maxTetrisStreak,
		currentBurn,
		maxBurn,
	};
}

function formatScoreCompact(value) {
	const abs = Math.abs(Math.round(value));
	return abs.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '\u202F');
}

function formatTetrisCount(value) {
	const abs = Math.abs(value);
	if (abs >= 100) return `${Math.round(abs)}`;
	if (abs >= 10) return abs.toFixed(1);
	return abs.toFixed(2);
}

function getShortName(player, fallback) {
	const name = (player?.name || '').trim();
	return name ? name.toUpperCase() : fallback;
}

function pushCue(cues, cue) {
	cues.push({
		...cue,
		detail: cue.segments.map(seg => seg.text).join(''),
	});
}

export function evaluateMatchStoryCues(matchState) {
	if (!matchState) return [];

	const p1 = matchState.p1 || matchState.players?.[0] || null;
	const p2 = matchState.p2 || matchState.players?.[1] || null;
	if (!p1 || !p2) return [];

	const runway = matchState.runway || computeRunwayComparison(p1, p2);
	const cues = [];

	// 1. CHASE_DOWN
	const bothStarted = p1.hasGame !== false && p2.hasGame !== false;
	const oneOver = Boolean(p1.over) !== Boolean(p2.over);
	if (
		bothStarted &&
		oneOver &&
		Number.isFinite(p1.score) &&
		Number.isFinite(p2.score)
	) {
		const leaderIdx = p1.over ? 0 : 1;
		const chaserIdx = leaderIdx === 0 ? 1 : 0;
		const leader = leaderIdx === 0 ? p1 : p2;
		const chaser = chaserIdx === 0 ? p1 : p2;

		if (leader.score > chaser.score) {
			const targetScore = leader.score + 1;
			const neededPts = targetScore - chaser.score;
			const neededT = computeTetrisDiffForScores(targetScore, chaser.score, {
				lines: chaser.lines,
				level: chaser.level,
				startLevel: chaser.startLevel,
			});

			let coverage = '';
			const activeRow =
				runway.rows.find(row => row.threshold === runway.activeThreshold) ||
				runway.rows.find(row => row.visible && row.threshold === 29) ||
				runway.rows.find(row => row.visible);
			if (activeRow) {
				const chaserRunway =
					chaserIdx === 0 ? activeRow.p1Runway : activeRow.p2Runway;
				if (Number.isFinite(chaserRunway)) {
					coverage =
						chaserRunway >= targetScore
							? ` · L${activeRow.threshold} covers`
							: ` · L${activeRow.threshold} short`;
				}
			}

			pushCue(cues, {
				id: 'CHASE_DOWN',
				priority: 1,
				severity: 'critical',
				kind: 'CHASE_DOWN',
				label: 'CHASE DOWN',
				segments: [
					{
						type: 'player',
						player: chaserIdx,
						text: getShortName(chaser, `P${chaserIdx + 1}`),
					},
					{
						type: 'text',
						text: ` needs ${formatScoreCompact(neededPts)} (${formatTetrisCount(neededT)}T) to catch `,
					},
					{
						type: 'player',
						player: leaderIdx,
						text: getShortName(leader, `P${leaderIdx + 1}`),
					},
					...(coverage ? [{ type: 'text', text: coverage }] : []),
				],
				player: chaserIdx,
			});
		}
	}

	// 2. RUNWAY_SPLIT
	if (runway.isRunwaySplit) {
		const activeRow = runway.rows.find(
			row => row.threshold === runway.activeThreshold
		);
		const runwayLeaderIdx = activeRow?.leader ?? null;
		const scoreLeaderIdx = getScoreLeader(p1, p2);
		if (runwayLeaderIdx !== null && scoreLeaderIdx !== null) {
			const scoreLeader = scoreLeaderIdx === 0 ? p1 : p2;
			const runwayLeader = runwayLeaderIdx === 0 ? p1 : p2;
			const scoreDiffK = `${(Math.abs(p1.score - p2.score) / 1000).toFixed(1)}k`;
			const rwyDiffT = Number.isFinite(activeRow.tetrisDiff)
				? `${formatTetrisCount(activeRow.tetrisDiff)}T `
				: '';
			pushCue(cues, {
				id: 'RUNWAY_SPLIT',
				priority: 2,
				severity: 'warn',
				kind: 'RUNWAY_SPLIT',
				label: 'PACE SPLIT',
				segments: [
					{
						type: 'player',
						player: scoreLeaderIdx,
						text: getShortName(scoreLeader, `P${scoreLeaderIdx + 1}`),
					},
					{ type: 'text', text: ` +${scoreDiffK} score · ` },
					{
						type: 'player',
						player: runwayLeaderIdx,
						text: getShortName(runwayLeader, `P${runwayLeaderIdx + 1}`),
					},
					{ type: 'text', text: ` +${rwyDiffT}L${activeRow.threshold} rwy` },
				],
				player: runwayLeaderIdx,
			});
		}
	}

	// 3. SIMUL_TETRIS
	if (matchState.simulTetrisActive) {
		pushCue(cues, {
			id: 'SIMUL_TETRIS',
			priority: 3,
			severity: 'highlight',
			kind: 'SIMUL_TETRIS',
			label: 'SIMUL TETRIS',
			segments: [{ type: 'text', text: 'Simultaneous Tetris' }],
			player: null,
		});
	}

	// 4. DROUGHT_PANIC
	const d1 = p1.droughtCur || 0;
	const d2 = p2.droughtCur || 0;
	const maxCur = Math.max(d1, d2);
	if (maxCur >= DROUGHT_PANIC_THRESHOLD) {
		const idx = d1 >= d2 ? 0 : 1;
		const player = idx === 0 ? p1 : p2;
		const cur = idx === 0 ? d1 : d2;
		const max = player.droughtMax || 0;
		const isNewMax = max > 0 && cur >= max;
		pushCue(cues, {
			id: 'DROUGHT_PANIC',
			priority: 4,
			severity: isNewMax ? 'critical' : 'warn',
			kind: 'DROUGHT_PANIC',
			label: isNewMax ? 'MAX DROUGHT' : 'DROUGHT',
			segments: [
				{
					type: 'player',
					player: idx,
					text: getShortName(player, `P${idx + 1}`),
				},
				{ type: 'text', text: ` ${cur} pieces without I` },
			],
			player: idx,
		});
	}

	// 5. HOT_STREAK
	const s1 = p1.currentTetrisStreak || 0;
	const s2 = p2.currentTetrisStreak || 0;
	const maxStreak = Math.max(s1, s2);
	if (maxStreak >= 3) {
		const idx = s1 >= s2 ? 0 : 1;
		const player = idx === 0 ? p1 : p2;
		const streak = idx === 0 ? s1 : s2;
		pushCue(cues, {
			id: 'HOT_STREAK',
			priority: 5,
			severity: 'highlight',
			kind: 'HOT_STREAK',
			label: 'HOT STREAK',
			segments: [
				{
					type: 'player',
					player: idx,
					text: getShortName(player, `P${idx + 1}`),
				},
				{ type: 'text', text: ` ${streak}x Tetris streak` },
			],
			player: idx,
		});
	}

	// 6. ACCURACY_GAP
	if (
		(p1.ratedCount || 0) >= 20 &&
		(p2.ratedCount || 0) >= 20 &&
		Number.isFinite(p1.accuracy) &&
		Number.isFinite(p2.accuracy)
	) {
		const overallDiff = p1.accuracy - p2.accuracy;
		const hasL20 =
			Number.isFinite(p1.l20Accuracy) && Number.isFinite(p2.l20Accuracy);
		const l20Diff = hasL20 ? p1.l20Accuracy - p2.l20Accuracy : 0;

		if (Math.abs(l20Diff) >= 0.15) {
			const idx = l20Diff > 0 ? 0 : 1;
			const otherIdx = idx === 0 ? 1 : 0;
			const leader = idx === 0 ? p1 : p2;
			const laggard = idx === 0 ? p2 : p1;
			pushCue(cues, {
				id: 'ACCURACY_GAP',
				priority: 6,
				severity: 'info',
				kind: 'ACCURACY_GAP',
				label: 'LAST 20 ACC',
				segments: [
					{
						type: 'player',
						player: idx,
						text: `${getShortName(leader, `P${idx + 1}`)} ${Math.round(leader.l20Accuracy * 100)}%`,
					},
					{ type: 'text', text: ' vs ' },
					{
						type: 'player',
						player: otherIdx,
						text: `${getShortName(laggard, `P${otherIdx + 1}`)} ${Math.round(laggard.l20Accuracy * 100)}%`,
					},
				],
				player: idx,
			});
		} else if (Math.abs(overallDiff) >= 0.06) {
			const idx = overallDiff > 0 ? 0 : 1;
			const player = idx === 0 ? p1 : p2;
			pushCue(cues, {
				id: 'ACCURACY_GAP',
				priority: 6,
				severity: 'info',
				kind: 'ACCURACY_GAP',
				label: 'ACC GAP',
				segments: [
					{
						type: 'player',
						player: idx,
						text: getShortName(player, `P${idx + 1}`),
					},
					{
						type: 'text',
						text: ` +${Math.round(Math.abs(overallDiff) * 100)}%`,
					},
				],
				player: idx,
			});
		}
	}

	// 7. ICONV_GAP
	if (
		(p1.iPieces || 0) >= 8 &&
		(p2.iPieces || 0) >= 8 &&
		Number.isFinite(p1.iConvRate) &&
		Number.isFinite(p2.iConvRate)
	) {
		const diff = p1.iConvRate - p2.iConvRate;
		if (Math.abs(diff) >= 0.2) {
			const idx = diff > 0 ? 0 : 1;
			const player = idx === 0 ? p1 : p2;
			pushCue(cues, {
				id: 'ICONV_GAP',
				priority: 7,
				severity: 'info',
				kind: 'ICONV_GAP',
				label: 'I-CONV GAP',
				segments: [
					{
						type: 'player',
						player: idx,
						text: getShortName(player, `P${idx + 1}`),
					},
					{ type: 'text', text: ` +${Math.round(Math.abs(diff) * 100)}%` },
				],
				player: idx,
			});
		}
	}

	return cues.slice(0, MAX_STORY_CUES);
}
