import getLayoutCapabilities from '../modules/layout_capabilities.js';
import {
	getThresholdLines,
	computeTetrisDiffForScores,
	computeRunwayComparison,
	recordScoreByLinesSample,
	recordClearByLinesSample,
	alignSeriesByLines,
	buildPieceAccuracySeries,
	computeRollingEfficiency,
	computeClearStreaks,
	evaluateMatchStoryCues,
} from '../public/views/commentator2_metrics.js';

describe('layout_capabilities for commentator2', () => {
	test('registers commentator2 as a single_match runway layout', () => {
		expect(getLayoutCapabilities('commentator2')).toEqual({
			layout: 'commentator2',
			topology: 'single_match',
			players: 2,
			concurrent_2_matches: false,
			supports_runways: true,
			supports_focus: false,
			supports_hearts: true,
			custom_curtain: false,
		});
	});
});

describe('getThresholdLines', () => {
	test('computes L18, L19, and L29 transition targets', () => {
		expect(getThresholdLines(18, 19)).toBe(130);
		expect(getThresholdLines(18, 29)).toBe(230);
		expect(getThresholdLines(18, 39)).toBe(330);

		expect(getThresholdLines(19, 19)).toBeNull();
		expect(getThresholdLines(19, 29)).toBe(230);
		expect(getThresholdLines(19, 39)).toBe(330);

		expect(getThresholdLines(29, 19)).toBeNull();
		expect(getThresholdLines(29, 29)).toBeNull();
		expect(getThresholdLines(29, 39)).toBe(290);
	});

	test('returns null for unknown or invalid start levels', () => {
		expect(getThresholdLines(99, 109)).toBeNull();
		expect(getThresholdLines(null, 29)).toBeNull();
		expect(getThresholdLines(18, NaN)).toBeNull();
	});
});

describe('computeTetrisDiffForScores', () => {
	test('returns 0 for ties, negative diffs, and missing state', () => {
		expect(
			computeTetrisDiffForScores(500000, 500000, {
				lines: 100,
				level: 18,
				startLevel: 18,
			})
		).toBe(0);
		expect(
			computeTetrisDiffForScores(400000, 500000, {
				lines: 100,
				level: 18,
				startLevel: 18,
			})
		).toBe(0);
		expect(computeTetrisDiffForScores(500000, 400000, null)).toBe(0);
		expect(
			computeTetrisDiffForScores(500000, 400000, {
				lines: 0,
				level: 99,
				startLevel: 99,
			})
		).toBe(0);
	});

	test('computes exact fractional tetrises within a level', () => {
		// On L18, a Tetris is worth 1200 * 19 = 22800.
		expect(
			computeTetrisDiffForScores(22800 * 2, 0, {
				lines: 0,
				level: 18,
				startLevel: 18,
			})
		).toBeCloseTo(2, 6);
		expect(
			computeTetrisDiffForScores(34200, 0, {
				lines: 0,
				level: 18,
				startLevel: 18,
			})
		).toBeCloseTo(1.5, 6);
	});

	test('crosses the L18 transition threshold at line 130', () => {
		// From line 128 on L18, the first Tetris clears lines 129-132 -> scores at L19 (24000).
		const diff = computeTetrisDiffForScores(24000 + 24000, 0, {
			lines: 128,
			level: 18,
			startLevel: 18,
		});
		expect(diff).toBeCloseTo(2, 6);
	});
});

describe('computeRunwayComparison', () => {
	const makePlayer = (overrides = {}) => ({
		score: 500000,
		lines: 100,
		level: 18,
		startLevel: 18,
		over: false,
		runways: { LV19: 650000, LV29: 1100000, LV39: 1300000 },
		projections: { LV19: 620000, LV29: 1020000, LV39: 1200000 },
		...overrides,
	});

	test('detects runway split when score leader differs from active runway leader', () => {
		const p1 = makePlayer({
			score: 600000,
			runways: { LV19: 680000, LV29: 1120000, LV39: 1320000 },
		});
		const p2 = makePlayer({
			score: 520000,
			lines: 80,
			runways: { LV19: 740000, LV29: 1180000, LV39: 1380000 },
		});

		const result = computeRunwayComparison(p1, p2);
		expect(result.activeThreshold).toBe(19);
		expect(result.rayThreshold).toBe(19);
		expect(result.isRunwaySplit).toBe(true);

		const lv19 = result.rows.find(r => r.threshold === 19);
		expect(lv19.leader).toBe(1);
		expect(lv19.scoreDiff).toBe(-60000);
		expect(lv19.tetrisDiff).toBeLessThan(0);
		expect(lv19.isActive).toBe(true);
	});

	test('advances rayThreshold and hides LV19 for L19 starts', () => {
		const p1 = makePlayer({ level: 22, startLevel: 19, lines: 165 });
		const p2 = makePlayer({ level: 21, startLevel: 19, lines: 155 });

		const result = computeRunwayComparison(p1, p2);
		expect(result.activeThreshold).toBe(29);
		expect(result.rayThreshold).toBe(29);
		expect(result.rows[0].visible).toBe(false);
		expect(result.rows[1].p1Locked).toBe(false);
		expect(result.rows[1].p1TargetLines).toBe(230);
	});

	test('locks future thresholds, suppresses split, and keeps live rayThreshold during chase-down', () => {
		const p1 = makePlayer({
			over: true,
			level: 29,
			lines: 232,
			score: 900000,
			runways: { LV19: 700000, LV29: 900000, LV39: 900000 },
		});
		const p2 = makePlayer({
			over: false,
			level: 23,
			lines: 170,
			score: 760000,
			runways: { LV19: 710000, LV29: 1050000, LV39: 1200000 },
		});

		const result = computeRunwayComparison(p1, p2);
		expect(result.activeThreshold).toBe(29);
		expect(result.rayThreshold).toBe(29);
		expect(result.isRunwaySplit).toBe(false);
		expect(result.rows[0].p1Locked).toBe(true);
		expect(result.rows[0].p2Locked).toBe(true);
		expect(result.rows[1].p1Locked).toBe(true);
		expect(result.rows[2].p1Locked).toBe(true);
		expect(result.rows[1].p2Locked).toBe(false);

		const bothOver = computeRunwayComparison(
			makePlayer({ over: true, level: 22, lines: 160 }),
			makePlayer({ over: true, level: 20, lines: 140 })
		);
		expect(bothOver.rayThreshold).toBeNull();
		expect(bothOver.isRunwaySplit).toBe(false);

		const late = computeRunwayComparison(
			makePlayer({ level: 39, lines: 330 }),
			makePlayer({ level: 30, lines: 240 })
		);
		expect(late.rayThreshold).toBeNull();
	});

	test('ignores meaningless LV19 runway for L19 starter in mixed start levels', () => {
		const p1 = makePlayer({
			startLevel: 18,
			level: 18,
			lines: 100,
			score: 500000,
			runways: { LV19: 650000, LV29: 1100000, LV39: 1300000 },
		});
		const p2 = makePlayer({
			startLevel: 19,
			level: 19,
			lines: 80,
			score: 480000,
			runways: { LV19: 480000, LV29: 1150000, LV39: 1350000 },
		});

		const result = computeRunwayComparison(p1, p2);
		expect(result.rows[0].visible).toBe(true);
		expect(result.rows[0].p1Runway).toBe(650000);
		expect(result.rows[0].p2Runway).toBeNull();
		expect(result.rows[0].scoreDiff).toBeNull();
		expect(result.rows[0].leader).toBeNull();

		expect(result.rows[1].p1Runway).toBe(1100000);
		expect(result.rows[1].p2Runway).toBe(1150000);
		expect(result.rows[1].leader).toBe(1);
	});
});

describe('series recording and alignment', () => {
	test('updates last sample in-place when lines match and ignores regressive lines', () => {
		const series = [];
		recordScoreByLinesSample(series, { lines: 0, score: 0 });
		recordScoreByLinesSample(series, { lines: 0, score: 12 });
		recordScoreByLinesSample(series, { lines: 4, score: 22812 });
		recordScoreByLinesSample(series, { lines: 4, score: 22820 });
		recordScoreByLinesSample(series, { lines: 2, score: 99999 });

		expect(series).toEqual([
			{ lines: 0, score: 12 },
			{ lines: 4, score: 22820 },
		]);

		const clears = [];
		recordClearByLinesSample(clears, { lines: 4, trt: 1, eff: 1 });
		recordClearByLinesSample(clears, { lines: 4, trt: 1, eff: 0.99 });
		expect(clears).toEqual([{ lines: 4, trt: 1, eff: 0.99 }]);
	});

	test('aligns series by step-hold strictly within shared line range', () => {
		const p1 = [
			{ lines: 0, score: 0 },
			{ lines: 4, score: 22800 },
			{ lines: 12, score: 68400 },
		];
		const p2 = [
			{ lines: 0, score: 0 },
			{ lines: 8, score: 45600 },
		];

		const aligned = alignSeriesByLines(p1, p2, s => s.score);
		expect(aligned.p1MaxLines).toBe(12);
		expect(aligned.p2MaxLines).toBe(8);
		expect(aligned.sharedMaxLines).toBe(8);
		expect(aligned.maxLines).toBe(12);
		expect(aligned.unionLines).toEqual([0, 4, 8, 12]);
		expect(aligned.deltaPoints).toEqual([
			{ lines: 0, p1Value: 0, p2Value: 0, delta: 0 },
			{ lines: 4, p1Value: 22800, p2Value: 0, delta: 22800 },
			{ lines: 8, p1Value: 22800, p2Value: 45600, delta: -22800 },
		]);
	});
});

describe('buildPieceAccuracySeries', () => {
	test('excludes falling piece, computes running stats, and flags blunders', () => {
		const pieces = [
			{ rating: { evalLoss: 0.01, penalizedLoss: 0, grade: 4 } },
			{ rating_skipped: true },
			{ rating: { evalLoss: 0.7, penalizedLoss: 0.65, grade: 0 } },
			{ rating: { evalLoss: 0.04, penalizedLoss: 0, grade: 4 } },
			// Falling piece (must be excluded)
			{ rating: { evalLoss: 1.2, penalizedLoss: 1.15, grade: 0 } },
		];

		const result = buildPieceAccuracySeries(pieces, 314);
		expect(result.ratedCount).toBe(3);
		expect(result.skippedCount).toBe(1);
		expect(result.blunders).toBe(1);
		expect(result.grades[4]).toBe(2);
		expect(result.grades[0]).toBe(1);
		expect(result.bestPct).toBeCloseTo(2 / 3, 6);
		expect(result.points).toHaveLength(3);
		expect(result.points[1].isBlunder).toBe(true);
		expect(result.points[0].isBlunder).toBe(false);
		expect(result.meanLoss).toBeCloseTo(0.65 / 3, 6);
		expect(result.overall).toBeCloseTo(Math.exp(-(0.65 / 3) / 0.18), 6);
		expect(result.l20).toBeCloseTo(result.overall, 6);
		expect(result.l50).toBeCloseTo(result.overall, 6);
	});

	test('computes exact rolling l20 and l50 over more than 50 rated pieces', () => {
		const pieces = [];
		// First 20 rated pieces: high loss (1.0)
		for (let i = 0; i < 20; i++) {
			pieces.push({ rating: { evalLoss: 1.0, penalizedLoss: 1.0, grade: 0 } });
		}
		// Next 30 rated pieces: medium loss (0.2)
		for (let i = 0; i < 30; i++) {
			pieces.push({ rating: { evalLoss: 0.2, penalizedLoss: 0.2, grade: 2 } });
		}
		// Final 20 rated pieces: zero loss (0.0)
		for (let i = 0; i < 20; i++) {
			pieces.push({ rating: { evalLoss: 0.0, penalizedLoss: 0.0, grade: 4 } });
		}
		// Falling piece (excluded)
		pieces.push({ rating: { evalLoss: 2.0, penalizedLoss: 2.0, grade: 0 } });

		const result = buildPieceAccuracySeries(pieces, 314);
		expect(result.ratedCount).toBe(70);
		// l50 = 30 * 0.2 + 20 * 0.0 = 6 / 50 = 0.12
		expect(result.l50).toBeCloseTo(Math.exp(-0.12 / 0.18), 6);
		// l20 = 20 * 0.0 = 0.0 -> 1.0
		expect(result.l20).toBeCloseTo(1, 6);
	});
});

describe('computeRollingEfficiency and computeClearStreaks', () => {
	test('computes exact line-weighted rolling efficiency across boundaries', () => {
		const clears = [
			{ cleared: 1 },
			{ cleared: 1 },
			{ cleared: 4 },
			{ cleared: 4 },
			{ cleared: 4 },
			{ cleared: 4 },
			{ cleared: 3 },
		];
		const eff = computeRollingEfficiency(clears);
		// Last 20 lines: triple(3*100) + 4 tetrises(16*300) + 1 single(1*40) = 5140 / 20 = 257
		expect(eff.last20.raw).toBeCloseTo(257, 6);
		expect(eff.last20.ratio).toBeCloseTo((257 - 40) / 260, 6);
		// All 21 lines: 5140 + 40 = 5180 / 21
		expect(eff.all.raw).toBeCloseTo(5180 / 21, 6);
		expect(eff.last50.raw).toBeCloseTo(5180 / 21, 6);
	});

	test('tracks tetris and burn streaks accurately', () => {
		const clears = [
			{ cleared: 4 },
			{ cleared: 4 },
			{ cleared: 1 },
			{ cleared: 2 },
			{ cleared: 4 },
			{ cleared: 4 },
			{ cleared: 4 },
		];
		expect(computeClearStreaks(clears)).toEqual({
			currentTetrisStreak: 3,
			maxTetrisStreak: 3,
			currentBurn: 0,
			maxBurn: 3,
		});
	});
});

describe('evaluateMatchStoryCues', () => {
	const base = (overrides = {}) => ({
		name: 'Alice',
		score: 500000,
		lines: 100,
		level: 18,
		startLevel: 18,
		over: false,
		runways: { LV19: 650000, LV29: 1100000, LV39: 1300000 },
		projections: { LV19: 620000, LV29: 1050000, LV39: 1200000 },
		droughtCur: 0,
		droughtMax: 0,
		currentTetrisStreak: 0,
		accuracy: 0.9,
		ratedCount: 25,
		iConvRate: 0.75,
		iPieces: 10,
		...overrides,
	});

	test('emits CHASE_DOWN without RUNWAY_SPLIT and caps at 3 cues', () => {
		const p1 = base({
			name: 'Alice',
			over: true,
			score: 700000,
			runways: { LV19: 700000, LV29: 700000, LV39: 700000 },
			droughtCur: 15,
			droughtMax: 15,
			currentTetrisStreak: 4,
			accuracy: 0.95,
			iConvRate: 0.9,
		});
		const p2 = base({
			name: 'Bob',
			over: false,
			score: 600000,
			lines: 90,
			runways: { LV19: 760000, LV29: 1200000, LV39: 1400000 },
			accuracy: 0.8,
			iConvRate: 0.5,
		});

		const cues = evaluateMatchStoryCues({
			p1,
			p2,
			simulTetrisActive: true,
		});
		expect(cues).toHaveLength(3);
		expect(cues.map(c => c.id)).toEqual([
			'CHASE_DOWN',
			'SIMUL_TETRIS',
			'DROUGHT_PANIC',
		]);
		expect(cues[0].detail).toContain('100\u202F001');
		expect(cues[0].detail).toContain('ALICE');
		expect(cues[0].detail).toContain('L19 covers');
		expect(cues[0].segments).toEqual(
			expect.arrayContaining([
				{ type: 'player', player: 1, text: 'BOB' },
				{ type: 'player', player: 0, text: 'ALICE' },
			])
		);
		expect(cues[1].segments).toEqual([
			{ type: 'text', text: 'Simultaneous Tetris' },
		]);
		expect(cues[2].label).toBe('MAX DROUGHT');
		expect(cues[2].segments).toEqual([
			{ type: 'player', player: 0, text: 'ALICE' },
			{ type: 'text', text: ' 15 pieces without I' },
		]);
	});

	test('emits PACE SPLIT with both players attributed in segments', () => {
		const cues = evaluateMatchStoryCues({
			p1: base({
				name: 'Alice',
				score: 600000,
				runways: { LV19: 680000, LV29: 1120000, LV39: 1320000 },
			}),
			p2: base({
				name: 'Bob',
				score: 546400,
				lines: 80,
				runways: { LV19: 740000, LV29: 1180000, LV39: 1380000 },
			}),
		});
		expect(cues.map(c => c.id)).toEqual(['RUNWAY_SPLIT']);
		expect(cues[0].label).toBe('PACE SPLIT');
		expect(cues[0].segments[0]).toEqual({
			type: 'player',
			player: 0,
			text: 'ALICE',
		});
		expect(cues[0].segments[1]).toEqual({
			type: 'text',
			text: ' +53.6k score · ',
		});
		expect(cues[0].segments[2]).toEqual({
			type: 'player',
			player: 1,
			text: 'BOB',
		});
		expect(cues[0].segments[3].text).toMatch(/^ \+\d+\.\d{2}T L19 rwy$/);
	});

	test('emits LAST 20 ACC swing when overall gap is small', () => {
		const cues = evaluateMatchStoryCues({
			p1: base({
				name: 'Alice',
				accuracy: 0.89,
				l20Accuracy: 0.9,
				ratedCount: 30,
			}),
			p2: base({
				name: 'Bob',
				accuracy: 0.85,
				l20Accuracy: 0.63,
				ratedCount: 30,
			}),
		});
		expect(cues.map(c => c.id)).toEqual(['ACCURACY_GAP']);
		expect(cues[0].label).toBe('LAST 20 ACC');
		expect(cues[0].detail).toBe('ALICE 90% vs BOB 63%');
		expect(cues[0].segments).toEqual([
			{ type: 'player', player: 0, text: 'ALICE 90%' },
			{ type: 'text', text: ' vs ' },
			{ type: 'player', player: 1, text: 'BOB 63%' },
		]);
	});

	test('emits DROUGHT_PANIC, HOT_STREAK, ACCURACY_GAP, and ICONV_GAP when active', () => {
		const p1 = base({
			droughtCur: 14,
			droughtMax: 14,
			currentTetrisStreak: 3,
			accuracy: 0.92,
			ratedCount: 20,
			iConvRate: 0.8,
			iPieces: 10,
		});
		const p2 = base({
			name: 'Bob',
			accuracy: 0.85,
			ratedCount: 20,
			iConvRate: 0.5,
			iPieces: 10,
		});

		const cues = evaluateMatchStoryCues({ p1, p2 });
		expect(cues.map(c => c.id)).toEqual([
			'DROUGHT_PANIC',
			'HOT_STREAK',
			'ACCURACY_GAP',
		]);
		expect(cues[0].label).toBe('MAX DROUGHT');
		expect(cues[1].segments).toEqual([
			{ type: 'player', player: 0, text: 'ALICE' },
			{ type: 'text', text: ' 3x Tetris streak' },
		]);

		const onlyIConv = evaluateMatchStoryCues({
			p1: base({ iConvRate: 0.8, iPieces: 10, accuracy: 0.9 }),
			p2: base({ name: 'Bob', iConvRate: 0.5, iPieces: 10, accuracy: 0.88 }),
		});
		expect(onlyIConv.map(c => c.id)).toEqual(['ICONV_GAP']);
		expect(onlyIConv[0].segments).toEqual([
			{ type: 'player', player: 0, text: 'ALICE' },
			{ type: 'text', text: ' +30%' },
		]);
	});

	test('suppresses CHASE_DOWN when opponent has not started a game', () => {
		const cues = evaluateMatchStoryCues({
			p1: base({
				name: 'Alice',
				over: true,
				score: 700000,
				hasGame: true,
				runways: { LV19: 700000, LV29: 700000, LV39: 700000 },
			}),
			p2: base({
				name: 'Bob',
				over: false,
				score: 0,
				hasGame: false,
				runways: { LV19: null, LV29: null, LV39: null },
				projections: { LV19: null, LV29: null, LV39: null },
			}),
		});
		expect(cues.map(c => c.id)).not.toContain('CHASE_DOWN');
	});

	test('returns null diffs when one player has null runways', () => {
		const runway = computeRunwayComparison(
			base({
				score: 500000,
				runways: { LV19: 650000, LV29: 1100000, LV39: 1300000 },
			}),
			base({
				score: 0,
				runways: { LV19: null, LV29: null, LV39: null },
				projections: { LV19: null, LV29: null, LV39: null },
			})
		);
		expect(runway.rows[0].leader).toBeNull();
		expect(runway.rows[0].tetrisDiff).toBeNull();
	});
});
