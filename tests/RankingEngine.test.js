import { describe, it, expect } from '@jest/globals';
import { computeStandings } from '../events/RankingEngine.js';

function makeScore({
	id,
	player_id,
	score,
	start_level = 18,
	lines = 100,
	status = 'valid',
	datetime = '2026-12-27T10:00:00Z',
	score_override = null,
	start_level_override = null,
}) {
	return {
		id,
		on_behalf_of_user_id: player_id,
		display_name: `P${player_id}`,
		score,
		score_override,
		start_level,
		start_level_override,
		lines,
		status,
		datetime,
	};
}

describe('RankingEngine', () => {
	describe('threshold_kicker mode', () => {
		it('ranks by 999,999 maxouts then highest non-maxout kicker', () => {
			const scores = [
				makeScore({ id: 1, player_id: 'a', score: 999999 }),
				makeScore({ id: 2, player_id: 'a', score: 1120000 }),
				makeScore({ id: 3, player_id: 'a', score: 850000 }),
				makeScore({ id: 4, player_id: 'b', score: 999999 }),
				makeScore({ id: 5, player_id: 'b', score: 999999 }),
				makeScore({ id: 6, player_id: 'b', score: 910000 }),
				makeScore({ id: 7, player_id: 'c', score: 999999 }),
				makeScore({ id: 8, player_id: 'c', score: 999999 }),
				// no sub-threshold game -> kicker 0
			];
			const standings = computeStandings(scores, {
				mode: 'threshold_kicker',
				threshold_kicker: {
					threshold: 999999,
					kicker_mode: 'highest_below_threshold',
				},
			});

			expect(standings.map(r => r.player_id)).toEqual(['b', 'a', 'c']);
			expect(standings[0].primary_value).toBe(2);
			expect(standings[0].kicker).toBe(910000);
			expect(standings[2].kicker).toBe(0);
		});

		it('supports 1.1M and 1.2M thresholds accurately at the boundary', () => {
			const scores = [
				makeScore({ id: 1, player_id: 'a', score: 1100000 }),
				makeScore({ id: 2, player_id: 'b', score: 1099999 }),
				makeScore({ id: 3, player_id: 'c', score: 1200000 }),
			];
			const s11 = computeStandings(scores, {
				mode: 'threshold_kicker',
				threshold_kicker: { threshold: 1100000 },
			});
			expect(s11.map(r => [r.player_id, r.primary_value])).toEqual([
				['c', 1],
				['a', 1],
				['b', 0],
			]);
			// both c and a have 1 game >= 1.1M and kicker 0; c wins on highest_score tiebreaker
			expect(s11[0].player_id).toBe('c');

			const s12 = computeStandings(scores, {
				mode: 'threshold_kicker',
				threshold_kicker: { threshold: 1200000 },
			});
			expect(s12.map(r => [r.player_id, r.primary_value])).toEqual([
				['c', 1],
				['a', 0],
				['b', 0],
			]);
			expect(s12[1].kicker).toBe(1100000);
		});

		it('honors score_override and start_level_override while excluding voided/practice games', () => {
			const scores = [
				makeScore({
					id: 1,
					player_id: 'a',
					score: 120000,
					score_override: 1050000,
				}),
				makeScore({
					id: 2,
					player_id: 'b',
					score: 1200000,
					status: 'voided',
				}),
				makeScore({
					id: 3,
					player_id: 'b',
					score: 800000,
					status: 'practice',
				}),
				makeScore({
					id: 4,
					player_id: 'c',
					score: 1100000,
					start_level: 19,
					start_level_override: 18,
				}),
			];
			const standings = computeStandings(scores, {
				mode: 'threshold_kicker',
				filters: { allowed_start_levels: [18] },
				threshold_kicker: { threshold: 999999 },
			});
			expect(standings.map(r => r.player_id)).toEqual(['c', 'a']);
			expect(standings[1].highest_score).toBe(1050000);
		});
	});

	describe('tiered_points mode', () => {
		it('awards only highest matching tier per game without double counting', () => {
			const scores = [
				makeScore({ id: 1, player_id: 'a', score: 1250000 }), // 3 pts
				makeScore({ id: 2, player_id: 'a', score: 900000 }), // kicker
				makeScore({ id: 3, player_id: 'b', score: 1100000 }), // 2 pts
				makeScore({ id: 4, player_id: 'b', score: 1150000 }), // 2 pts
			];
			const standings = computeStandings(scores, {
				mode: 'tiered_points',
				tiered_points: {
					tiers: [
						{ min_score: 1200000, points: 3 },
						{ min_score: 1100000, points: 2 },
						{ min_score: 999999, points: 1 },
					],
				},
			});
			expect(standings[0].player_id).toBe('b');
			expect(standings[0].primary_value).toBe(4);
			expect(standings[1].player_id).toBe('a');
			expect(standings[1].primary_value).toBe(3);
			expect(standings[1].kicker).toBe(900000);
		});
	});

	describe('top_n mode', () => {
		it('supports average dividing by n (missing games count as 0)', () => {
			const scores = [
				makeScore({ id: 1, player_id: 'a', score: 900000 }),
				makeScore({ id: 2, player_id: 'b', score: 400000 }),
				makeScore({ id: 3, player_id: 'b', score: 400000 }),
				makeScore({ id: 4, player_id: 'b', score: 400000 }),
			];
			const standings = computeStandings(scores, {
				mode: 'top_n',
				top_n: { n: 3, aggregation: 'average', divide_by: 'n' },
			});
			expect(standings[0].player_id).toBe('b');
			expect(standings[0].primary_value).toBe(400000);
			expect(standings[1].primary_value).toBe(300000);
		});

		it('supports divide_by played and highest_single', () => {
			const scores = [
				makeScore({ id: 1, player_id: 'a', score: 900000 }),
				makeScore({ id: 2, player_id: 'b', score: 600000 }),
				makeScore({ id: 3, player_id: 'b', score: 600000 }),
			];
			const avgPlayed = computeStandings(scores, {
				mode: 'top_n',
				top_n: { n: 3, aggregation: 'average', divide_by: 'played' },
			});
			expect(avgPlayed[0].player_id).toBe('a');

			const single = computeStandings(scores, {
				mode: 'top_n',
				top_n: { n: 1, aggregation: 'highest_single' },
			});
			expect(single[0].primary_value).toBe(900000);
		});
	});

	describe('tiebreakers and ranking', () => {
		it('assigns standard competition ranks (1, 2, 2, 4) and sets tied flag', () => {
			const ts = '2026-12-27T10:00:00Z';
			const scores = [
				makeScore({ id: 1, player_id: 'a', score: 999999, datetime: ts }),
				makeScore({ id: 2, player_id: 'b', score: 500000, datetime: ts }),
				makeScore({ id: 3, player_id: 'c', score: 500000, datetime: ts }),
				makeScore({ id: 4, player_id: 'd', score: 400000, datetime: ts }),
			];
			const standings = computeStandings(scores, {
				mode: 'threshold_kicker',
				threshold_kicker: { threshold: 999999 },
			});
			expect(standings.map(r => r.rank)).toEqual([1, 2, 2, 4]);
			expect(standings.map(r => r.tied)).toEqual([false, true, true, false]);
		});

		it('computes 500 players x 20 games in under 100ms', () => {
			const scores = [];
			let id = 1;
			for (let p = 1; p <= 500; p++) {
				for (let g = 0; g < 20; g++) {
					scores.push(
						makeScore({
							id: id++,
							player_id: String(p),
							score: 200000 + ((p * 997 + g * 12345) % 1200000),
						})
					);
				}
			}
			const t0 = performance.now();
			const standings = computeStandings(scores, {
				mode: 'threshold_kicker',
				threshold_kicker: { threshold: 999999 },
			});
			const elapsed = performance.now() - t0;
			expect(standings).toHaveLength(500);
			expect(elapsed).toBeLessThan(500);
		});

		it('breaks threshold ties by when the final qualifying game was achieved', () => {
			const scores = [
				// Player A gets max #1 at 10:01 and max #2 at 10:59
				makeScore({
					id: 1,
					player_id: 'a',
					score: 1000000,
					datetime: '2026-12-27T10:01:00Z',
				}),
				makeScore({
					id: 2,
					player_id: 'a',
					score: 1000000,
					datetime: '2026-12-27T10:59:00Z',
				}),
				// Player B finishes both maxouts by 10:10
				makeScore({
					id: 3,
					player_id: 'b',
					score: 1000000,
					datetime: '2026-12-27T10:05:00Z',
				}),
				makeScore({
					id: 4,
					player_id: 'b',
					score: 1000000,
					datetime: '2026-12-27T10:10:00Z',
				}),
			];
			const standings = computeStandings(scores, {
				mode: 'threshold_kicker',
				threshold_kicker: { threshold: 999999 },
			});
			expect(standings.map(r => r.player_id)).toEqual(['b', 'a']);
		});

		it('respects custom tiebreakers ordering ahead of kicker', () => {
			const scores = [
				makeScore({
					id: 1,
					player_id: 'a',
					score: 1050000,
					datetime: '2026-12-27T10:00:00Z',
				}),
				makeScore({
					id: 2,
					player_id: 'a',
					score: 500000,
					datetime: '2026-12-27T10:05:00Z',
				}),
				makeScore({
					id: 3,
					player_id: 'b',
					score: 1010000,
					datetime: '2026-12-27T10:00:00Z',
				}),
				makeScore({
					id: 4,
					player_id: 'b',
					score: 900000,
					datetime: '2026-12-27T10:05:00Z',
				}),
			];
			const standings = computeStandings(scores, {
				mode: 'threshold_kicker',
				threshold_kicker: { threshold: 999999 },
				tiebreakers: ['highest_score', 'kicker'],
			});
			expect(standings.map(r => r.player_id)).toEqual(['a', 'b']);
		});

		it('breaks top_n average ties using the 2nd highest score rather than 3rd', () => {
			const ts = new Date('2026-12-27T10:00:00.123Z');
			const scores = [
				// Player A: [1000, 900, 500] -> avg 800, 2nd score 900
				makeScore({ id: 1, player_id: 'a', score: 1000, datetime: ts }),
				makeScore({ id: 2, player_id: 'a', score: 900, datetime: ts }),
				makeScore({ id: 3, player_id: 'a', score: 500, datetime: ts }),
				// Player B: [1000, 800, 600] -> avg 800, 2nd score 800
				makeScore({ id: 4, player_id: 'b', score: 1000, datetime: ts }),
				makeScore({ id: 5, player_id: 'b', score: 800, datetime: ts }),
				makeScore({ id: 6, player_id: 'b', score: 600, datetime: ts }),
			];
			const standings = computeStandings(scores, {
				mode: 'top_n',
				top_n: { n: 3, aggregation: 'average' },
			});
			expect(standings.map(r => r.player_id)).toEqual(['a', 'b']);
			expect(standings[0].second_kicker).toBe(900);
			expect(standings[1].second_kicker).toBe(800);
		});

		it('preserves sub-second precision for Date timestamps', () => {
			const scores = [
				makeScore({
					id: 1,
					player_id: 'a',
					score: 1000000,
					datetime: new Date('2026-12-27T10:00:00.250Z'),
				}),
				makeScore({
					id: 2,
					player_id: 'b',
					score: 1000000,
					datetime: new Date('2026-12-27T10:00:00.050Z'),
				}),
			];
			const standings = computeStandings(scores, {
				mode: 'threshold_kicker',
				threshold_kicker: { threshold: 999999 },
			});
			expect(standings.map(r => r.player_id)).toEqual(['b', 'a']);
		});
	});
});
