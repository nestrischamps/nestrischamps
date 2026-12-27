export const DEFAULT_EVENT_CONFIG = {
	wave_duration_sec: 3600,
	wave_finish_rule: 'finish_active_game', // 'finish_active_game' | 'hard_cutoff'
	pb_mode: 'ask', // 'ask' | 'auto'
	cutline: 32,
	filters: {
		allowed_start_levels: null, // null = any, or e.g. [18] / [18, 19]
		min_score: 0,
		max_games: null, // null = unlimited; otherwise first N valid chronological games
		include_statuses: ['valid'],
	},
	mode: 'threshold_kicker', // 'threshold_kicker' | 'tiered_points' | 'top_n'
	threshold_kicker: {
		threshold: 999999,
		kicker_mode: 'highest_below_threshold', // 'highest_below_threshold' | 'highest_overall' | 'highest_remaining'
	},
	tiered_points: {
		tiers: [
			{ min_score: 1200000, points: 3 },
			{ min_score: 1100000, points: 2 },
			{ min_score: 999999, points: 1 },
		],
		top_k_games: null,
		kicker_mode: 'highest_below_lowest_tier', // 'highest_below_lowest_tier' | 'highest_overall' | 'none'
	},
	top_n: {
		n: 3,
		aggregation: 'average', // 'sum' | 'average' | 'highest_single'
		divide_by: 'n', // 'n' | 'played'
	},
	tiebreakers: [
		'kicker',
		'second_kicker',
		'highest_score',
		'next_highest_scores',
		'highest_lines',
		'earliest_achieved_at',
		'manual_tiebreak',
	],
	webhook: {
		url: '',
		secret: '',
		auto_push_on_wave_end: false,
	},
};

export const RANKING_PRESETS = {
	ctwc_999k: {
		label: '999,999 Maxouts + Kicker',
		mode: 'threshold_kicker',
		threshold_kicker: {
			threshold: 999999,
			kicker_mode: 'highest_below_threshold',
		},
	},
	threshold_1_1m: {
		label: '1.1M+ Count + Kicker',
		mode: 'threshold_kicker',
		threshold_kicker: {
			threshold: 1100000,
			kicker_mode: 'highest_below_threshold',
		},
	},
	threshold_1_2m: {
		label: '1.2M+ Count + Kicker',
		mode: 'threshold_kicker',
		threshold_kicker: {
			threshold: 1200000,
			kicker_mode: 'highest_below_threshold',
		},
	},
	tiered_points: {
		label: 'Multi-Tier Points (1M/1.1M/1.2M)',
		mode: 'tiered_points',
		tiered_points: {
			tiers: [
				{ min_score: 1200000, points: 3 },
				{ min_score: 1100000, points: 2 },
				{ min_score: 999999, points: 1 },
			],
			top_k_games: null,
			kicker_mode: 'highest_below_lowest_tier',
		},
	},
	top_3_avg: {
		label: 'Top-3 Average',
		mode: 'top_n',
		top_n: {
			n: 3,
			aggregation: 'average',
			divide_by: 'n',
		},
	},
	highest_single: {
		label: 'Highest Single Score',
		mode: 'top_n',
		top_n: {
			n: 1,
			aggregation: 'highest_single',
			divide_by: 'n',
		},
	},
};

export function mergeEventConfig(rawConfig = {}) {
	const cfg = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};
	return {
		...DEFAULT_EVENT_CONFIG,
		...cfg,
		filters: {
			...DEFAULT_EVENT_CONFIG.filters,
			...(cfg.filters || {}),
		},
		threshold_kicker: {
			...DEFAULT_EVENT_CONFIG.threshold_kicker,
			...(cfg.threshold_kicker || {}),
		},
		tiered_points: {
			...DEFAULT_EVENT_CONFIG.tiered_points,
			...(cfg.tiered_points || {}),
			tiers: Array.isArray(cfg.tiered_points?.tiers)
				? cfg.tiered_points.tiers
				: DEFAULT_EVENT_CONFIG.tiered_points.tiers,
		},
		top_n: {
			...DEFAULT_EVENT_CONFIG.top_n,
			...(cfg.top_n || {}),
		},
		tiebreakers: Array.isArray(cfg.tiebreakers)
			? cfg.tiebreakers
			: DEFAULT_EVENT_CONFIG.tiebreakers,
		webhook: {
			...DEFAULT_EVENT_CONFIG.webhook,
			...(cfg.webhook || {}),
		},
	};
}

function toTimestampMs(value) {
	if (value == null) return 0;
	if (typeof value === 'number' && Number.isFinite(value)) return value;
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? ms : 0;
}

export function normalizeScoreEntry(row) {
	const rawScore = Number(row.score ?? 0);
	const effectiveScore =
		row.score_override !== null && row.score_override !== undefined
			? Number(row.score_override)
			: rawScore;
	const rawStartLevel =
		row.start_level !== null && row.start_level !== undefined
			? Number(row.start_level)
			: null;
	const effectiveStartLevel =
		row.start_level_override !== null && row.start_level_override !== undefined
			? Number(row.start_level_override)
			: rawStartLevel;
	const rawLines = Number(row.lines ?? 0);
	const effectiveLines =
		row.lines_override !== null && row.lines_override !== undefined
			? Number(row.lines_override)
			: rawLines;

	return {
		qual_score_id: row.id ?? row.qual_score_id ?? null,
		score_id: row.score_id ?? null,
		player_id: String(row.on_behalf_of_user_id ?? row.player_id ?? ''),
		display_name: row.display_name || '',
		score: Number.isFinite(effectiveScore) ? effectiveScore : 0,
		start_level:
			effectiveStartLevel !== null && Number.isFinite(effectiveStartLevel)
				? effectiveStartLevel
				: null,
		lines: Number.isFinite(effectiveLines) ? effectiveLines : 0,
		status: row.status || 'valid',
		datetime: row.datetime || null,
		ts: toTimestampMs(row.datetime),
		round_name: row.round_name || '',
		station_id: row.station_id ?? row.source_player_id ?? null,
		source: row.source || 'auto',
		flagged: Boolean(row.flagged),
	};
}

export function filterEligibleScores(entries, filters = {}) {
	const includeStatuses = Array.isArray(filters.include_statuses)
		? new Set(filters.include_statuses)
		: new Set(['valid']);
	const allowedLevels =
		Array.isArray(filters.allowed_start_levels) &&
		filters.allowed_start_levels.length > 0
			? new Set(filters.allowed_start_levels.map(Number))
			: null;
	const minScore = Number(filters.min_score ?? 0) || 0;
	const maxGames =
		filters.max_games !== null &&
		filters.max_games !== undefined &&
		Number(filters.max_games) > 0
			? Math.floor(Number(filters.max_games))
			: null;

	const filtered = entries.filter(entry => {
		if (!includeStatuses.has(entry.status)) return false;
		if (allowedLevels) {
			if (entry.start_level === null || !allowedLevels.has(entry.start_level)) {
				return false;
			}
		}
		if (entry.score < minScore) return false;
		return true;
	});

	if (!maxGames) return filtered;

	const byPlayer = new Map();
	for (const entry of filtered) {
		if (!byPlayer.has(entry.player_id)) byPlayer.set(entry.player_id, []);
		byPlayer.get(entry.player_id).push(entry);
	}

	const capped = [];
	for (const playerEntries of byPlayer.values()) {
		playerEntries.sort(
			(a, b) =>
				a.ts - b.ts ||
				String(a.qual_score_id).localeCompare(String(b.qual_score_id))
		);
		capped.push(...playerEntries.slice(0, maxGames));
	}
	return capped;
}

function getSortedTiers(tiers) {
	if (!Array.isArray(tiers)) return [];
	return tiers
		.map(t => ({
			min_score: Number(t.min_score) || 0,
			points: Number(t.points) || 0,
		}))
		.filter(t => t.min_score > 0 && t.points !== 0)
		.sort((a, b) => b.min_score - a.min_score);
}

function scoreThresholdKicker(entries, cfg) {
	const threshold = Number(cfg.threshold ?? 999999) || 999999;
	const kickerMode = cfg.kicker_mode || 'highest_below_threshold';
	const sorted = [...entries].sort((a, b) => b.score - a.score || a.ts - b.ts);

	const meeting = sorted.filter(e => e.score >= threshold);
	const below = sorted.filter(e => e.score < threshold);

	let kickers;
	if (kickerMode === 'highest_overall') {
		kickers = sorted.map(e => e.score);
	} else if (kickerMode === 'highest_remaining') {
		// Remove counted threshold games only if below is empty? No: highest remaining non-threshold game first, else top game
		kickers = below.length ? below.map(e => e.score) : [];
	} else {
		kickers = below.map(e => e.score);
	}

	const earliest = meeting.length
		? Math.min(...meeting.map(e => e.ts))
		: sorted.length
			? sorted[0].ts
			: Number.MAX_SAFE_INTEGER;

	return {
		primary_value: meeting.length,
		secondary_value: kickers[0] || 0,
		kicker: kickers[0] || 0,
		second_kicker: kickers[1] || 0,
		threshold_count: meeting.length,
		qualifying_ids: meeting.map(e => e.qual_score_id).filter(Boolean),
		earliest_achieved_at: earliest,
		tier_counts: { [threshold]: meeting.length },
	};
}

function scoreTieredPoints(entries, cfg) {
	const tiers = getSortedTiers(cfg.tiers);
	const lowestMin = tiers.length ? tiers[tiers.length - 1].min_score : Infinity;
	const kickerMode = cfg.kicker_mode || 'highest_below_lowest_tier';

	const scored = entries
		.map(entry => {
			const hit = tiers.find(t => entry.score >= t.min_score);
			return {
				entry,
				points: hit ? hit.points : 0,
				tier_min: hit ? hit.min_score : null,
			};
		})
		.sort(
			(a, b) =>
				b.points - a.points ||
				b.entry.score - a.entry.score ||
				a.entry.ts - b.entry.ts
		);

	const topK =
		cfg.top_k_games !== null &&
		cfg.top_k_games !== undefined &&
		Number(cfg.top_k_games) > 0
			? Math.floor(Number(cfg.top_k_games))
			: null;
	const counted = topK ? scored.slice(0, topK) : scored;
	const totalPoints = counted.reduce((sum, item) => sum + item.points, 0);

	const tierCounts = {};
	for (const t of tiers) tierCounts[t.min_score] = 0;
	for (const item of counted) {
		if (item.tier_min !== null) {
			tierCounts[item.tier_min] = (tierCounts[item.tier_min] || 0) + 1;
		}
	}

	const sortedAll = [...entries].sort(
		(a, b) => b.score - a.score || a.ts - b.ts
	);
	let kickers = [];
	if (kickerMode === 'highest_overall') {
		kickers = sortedAll.map(e => e.score);
	} else if (kickerMode === 'highest_below_lowest_tier') {
		kickers = sortedAll.filter(e => e.score < lowestMin).map(e => e.score);
	}

	const pointGames = counted.filter(i => i.points > 0);
	const earliest = pointGames.length
		? Math.min(...pointGames.map(i => i.entry.ts))
		: sortedAll.length
			? sortedAll[0].ts
			: Number.MAX_SAFE_INTEGER;

	return {
		primary_value: totalPoints,
		secondary_value: kickers[0] || 0,
		kicker: kickers[0] || 0,
		second_kicker: kickers[1] || 0,
		threshold_count: pointGames.length,
		qualifying_ids: pointGames.map(i => i.entry.qual_score_id).filter(Boolean),
		earliest_achieved_at: earliest,
		tier_counts: tierCounts,
	};
}

function scoreTopN(entries, cfg) {
	const n = Math.max(1, Math.floor(Number(cfg.n ?? 1) || 1));
	const aggregation = cfg.aggregation || 'average';
	const divideBy = cfg.divide_by === 'played' ? 'played' : 'n';
	const sorted = [...entries].sort((a, b) => b.score - a.score || a.ts - b.ts);
	const top = sorted.slice(0, n);
	const sum = top.reduce((acc, e) => acc + e.score, 0);

	let primaryValue;
	if (aggregation === 'highest_single' || n === 1) {
		primaryValue = top[0]?.score || 0;
	} else if (aggregation === 'sum') {
		primaryValue = sum;
	} else {
		const denom = divideBy === 'played' ? Math.max(1, top.length) : n;
		primaryValue = top.length ? sum / denom : 0;
	}

	const kickers = sorted.slice(1).map(e => e.score);
	const earliest = top.length
		? Math.max(...top.map(e => e.ts))
		: Number.MAX_SAFE_INTEGER;

	return {
		primary_value: primaryValue,
		secondary_value: top[1]?.score || 0,
		kicker:
			aggregation === 'highest_single' ? kickers[0] || 0 : top[0]?.score || 0,
		second_kicker: kickers[1] || 0,
		threshold_count: 0,
		qualifying_ids: top.map(e => e.qual_score_id).filter(Boolean),
		earliest_achieved_at: earliest,
		tier_counts: {},
	};
}

function compareByKey(a, b, key) {
	switch (key) {
		case 'kicker':
			return b.kicker - a.kicker;
		case 'second_kicker':
			return b.second_kicker - a.second_kicker;
		case 'highest_score':
			return b.highest_score - a.highest_score;
		case 'highest_lines':
			return b.highest_lines - a.highest_lines;
		case 'next_highest_scores': {
			const len = Math.max(a.all_scores_desc.length, b.all_scores_desc.length);
			for (let i = 0; i < len; i++) {
				const diff = (b.all_scores_desc[i] || 0) - (a.all_scores_desc[i] || 0);
				if (diff !== 0) return diff;
			}
			return 0;
		}
		case 'earliest_achieved_at':
			return a.earliest_achieved_at - b.earliest_achieved_at;
		case 'manual_tiebreak': {
			const ma = a.manual_tiebreak ?? Number.MAX_SAFE_INTEGER;
			const mb = b.manual_tiebreak ?? Number.MAX_SAFE_INTEGER;
			return ma - mb;
		}
		case 'player_id':
			return String(a.player_id).localeCompare(String(b.player_id), undefined, {
				numeric: true,
			});
		default:
			return 0;
	}
}

export function computeStandings(
	rawQualScores = [],
	eventConfig = {},
	playersById = {}
) {
	const cfg = mergeEventConfig(eventConfig);
	const normalized = rawQualScores.map(normalizeScoreEntry);

	const totalGamesByPlayer = new Map();
	const displayNameFallback = new Map();
	for (const entry of normalized) {
		if (!entry.player_id) continue;
		totalGamesByPlayer.set(
			entry.player_id,
			(totalGamesByPlayer.get(entry.player_id) || 0) + 1
		);
		if (entry.display_name && !displayNameFallback.has(entry.player_id)) {
			displayNameFallback.set(entry.player_id, entry.display_name);
		}
	}

	const eligible = filterEligibleScores(normalized, cfg.filters);
	const eligibleByPlayer = new Map();
	for (const entry of eligible) {
		if (!entry.player_id) continue;
		if (!eligibleByPlayer.has(entry.player_id)) {
			eligibleByPlayer.set(entry.player_id, []);
		}
		eligibleByPlayer.get(entry.player_id).push(entry);
	}

	const rows = [];
	for (const [playerId, entries] of eligibleByPlayer.entries()) {
		const player = playersById[playerId] || playersById[Number(playerId)] || {};
		const allScoresDesc = entries.map(e => e.score).sort((a, b) => b - a);
		const highestLines = entries.reduce(
			(max, e) => (e.lines > max ? e.lines : max),
			0
		);

		let scored;
		if (cfg.mode === 'tiered_points') {
			scored = scoreTieredPoints(entries, cfg.tiered_points);
		} else if (cfg.mode === 'top_n') {
			scored = scoreTopN(entries, cfg.top_n);
		} else {
			scored = scoreThresholdKicker(entries, cfg.threshold_kicker);
		}

		rows.push({
			rank: 0,
			tied: false,
			tiebreak_reason: '',
			player_id: playerId,
			login: player.login || '',
			display_name:
				player.display_name ||
				displayNameFallback.get(playerId) ||
				`Player ${playerId}`,
			country_code: player.country_code || '',
			seed: player.seed ?? null,
			manual_tiebreak: cfg.manual_tiebreaks?.[playerId] ?? null,
			primary_value: scored.primary_value,
			secondary_value: scored.secondary_value,
			kicker: scored.kicker,
			second_kicker: scored.second_kicker,
			threshold_count: scored.threshold_count,
			tier_counts: scored.tier_counts,
			highest_score: allScoresDesc[0] || 0,
			highest_lines: highestLines,
			top_scores: allScoresDesc.slice(0, 5),
			all_scores_desc: allScoresDesc,
			valid_games: entries.length,
			total_games: totalGamesByPlayer.get(playerId) || entries.length,
			qualifying_ids: scored.qualifying_ids,
			earliest_achieved_at: scored.earliest_achieved_at,
		});
	}

	const tiebreakers = cfg.tiebreakers.filter(k => k !== 'player_id');
	const preManualCompare = (a, b) => {
		if (b.primary_value !== a.primary_value) {
			return b.primary_value - a.primary_value;
		}
		if (cfg.mode !== 'top_n' && b.secondary_value !== a.secondary_value) {
			return b.secondary_value - a.secondary_value;
		}
		for (const key of tiebreakers) {
			if (key === 'manual_tiebreak') continue;
			const diff = compareByKey(a, b, key);
			if (diff !== 0) return diff;
		}
		return 0;
	};

	rows.sort((a, b) => {
		const diff = preManualCompare(a, b);
		if (diff !== 0) return diff;
		const manualDiff = compareByKey(a, b, 'manual_tiebreak');
		if (manualDiff !== 0) return manualDiff;
		return compareByKey(a, b, 'player_id');
	});

	for (let i = 0; i < rows.length; i++) {
		if (i === 0) {
			rows[i].rank = 1;
		} else {
			const prev = rows[i - 1];
			const curr = rows[i];
			const sameBeforeManual = preManualCompare(prev, curr) === 0;
			const sameManual = compareByKey(prev, curr, 'manual_tiebreak') === 0;
			if (sameBeforeManual && sameManual) {
				curr.rank = prev.rank;
				curr.tied = true;
				prev.tied = true;
			} else {
				curr.rank = i + 1;
				if (sameBeforeManual && !sameManual) {
					curr.tiebreak_reason = 'manual_tiebreak';
				}
			}
		}
	}

	return rows.map(({ all_scores_desc: _internal, ...publicRow }) => publicRow);
}
