const MAX_PLAYERS = 16;

const DUAL_MATCH_LAYOUTS = new Set([
	'ctg21_2matches',
	'ctm_2matches',
	'ctm_2matches_1080',
	'ctwc1080_2matches',
	'ctwcdas22_2matches',
	'garage3_1080',
	'garage3_diff_1080',
	'league_2matches',
	'ctwc23',
	'ctwc23_demo',
	'ctwc_vn_24',
	'accuracy',
	'wsg26',
	'commentator',
]);

const GROUP_LAYOUT_DEFAULTS = {
	'compact2to4': 2,
	'tagteams': 4,
	'teamclash': 4,
	'iberiaqual': 5,
	'concurrent': 6,
	'adder': 8,
	'battleroyale': 8,
	'battleroyale_avg': 8,
	'boss': 8,
	'pairs': 8,
	'rushroyale': 8,
	'teams': 8,
	'tggc': 8,
	'vdocams': 8,
	'wars': 8,
	'3v3v3': 9,
	'4v4v4': 12,
};

const GROUP_LAYOUTS = new Set(Object.keys(GROUP_LAYOUT_DEFAULTS));

const RUNWAY_LAYOUTS = new Set([
	'ctwc23',
	'ctwc23_demo',
	'ctwc_vn_24',
	'accuracy',
	'wsg26',
	'commentator',
	'commentator2',
	'gauntlet',
]);

const FOCUS_LAYOUTS = new Set([
	'league',
	'iberiaqual',
	'concurrent',
	'vdocams',
]);

const CUSTOM_CURTAIN_LAYOUTS = new Set([
	'ctg21',
	'ctg21_2matches',
	'ctwcdas22',
	'ctwcdas22_2matches',
	'gauntlet',
	'league',
	'league25',
	'ctwc23',
	'ctwc23_demo',
	'ctwc_vn_24',
	'accuracy',
	'wsg26',
]);

function parsePositiveIntPlayers(value) {
	if (typeof value === 'number') {
		return Number.isInteger(value) && value > 0 && value <= MAX_PLAYERS
			? value
			: null;
	}
	if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
		const parsed = parseInt(value.trim(), 10);
		return parsed > 0 && parsed <= MAX_PLAYERS ? parsed : null;
	}
	return null;
}

function parseMetaBoolean(value) {
	if (typeof value === 'boolean') return value;
	if (typeof value === 'string') return value.trim().toLowerCase() === 'true';
	return false;
}

/**
 * Resolve layout topology, expected player slot count, and supported admin controls
 * for a competition view layout and its query/view_meta overrides.
 */
export function getLayoutCapabilities(layoutName, viewMeta = {}) {
	const layout = layoutName ?? viewMeta?._layout ?? null;
	const metaPlayers = parsePositiveIntPlayers(
		viewMeta?._players ?? viewMeta?.players
	);
	const metaConcurrent2Matches = parseMetaBoolean(
		viewMeta?._concurrent_2_matches
	);

	const isDualMatch = metaConcurrent2Matches || DUAL_MATCH_LAYOUTS.has(layout);

	let topology;
	if (isDualMatch) {
		topology = 'dual_match';
	} else if (
		(metaPlayers !== null && metaPlayers > 2 && !metaConcurrent2Matches) ||
		GROUP_LAYOUTS.has(layout)
	) {
		topology = 'group';
	} else {
		topology = 'single_match';
	}

	const defaultPlayers =
		topology === 'dual_match'
			? 4
			: topology === 'group'
				? (GROUP_LAYOUT_DEFAULTS[layout] ?? 4)
				: 2;

	const players = metaPlayers ?? defaultPlayers;

	const supports_hearts =
		topology === 'single_match' ||
		topology === 'dual_match' ||
		layout === 'compact2to4';

	return {
		layout,
		topology,
		players,
		concurrent_2_matches: topology === 'dual_match',
		supports_runways: RUNWAY_LAYOUTS.has(layout),
		supports_focus: FOCUS_LAYOUTS.has(layout),
		supports_hearts,
		custom_curtain: CUSTOM_CURTAIN_LAYOUTS.has(layout),
	};
}

export default getLayoutCapabilities;
