import { describe, it, expect } from '@jest/globals';
import {
	INITIAL_STATE,
	eventsReducer,
	formatScore,
	formatCountdown,
	getLiveRemainingSec,
	getDuplicateStations,
} from '../public/views/events/store.js';

describe('events/store (roster)', () => {
	it('hydrates snapshot and updates players', () => {
		const s1 = eventsReducer(INITIAL_STATE, {
			type: 'snapshot',
			payload: { players: [{ id: 1001, display_name: 'Alice' }] },
		});
		expect(s1.connected).toBe(true);
		expect(s1.players).toHaveLength(1);

		const s2 = eventsReducer(s1, {
			type: 'players:updated',
			payload: {
				players: [
					{ id: 1001, display_name: 'Alice' },
					{ id: 1002, display_name: 'Bob' },
				],
			},
		});
		expect(s2.players).toHaveLength(2);
	});

	it('tracks and clears error state', () => {
		const s1 = eventsReducer(INITIAL_STATE, {
			type: 'error',
			error: 'Invalid or missing event PIN',
		});
		expect(s1.error).toBe('Invalid or missing event PIN');

		const s2 = eventsReducer(s1, {
			type: 'snapshot',
			payload: { players: [] },
		});
		expect(s2.error).toBe('');
	});

	it('patches overflow map per player id', () => {
		const s1 = eventsReducer(INITIAL_STATE, {
			type: 'overflow:patch',
			playerId: 1001,
			result: { issues: ['Vertical overflow (+12px)'], deltaPx: 12 },
		});
		expect(s1.overflowMap['1001'].deltaPx).toBe(12);
	});
});

describe('events/store (qualifier)', () => {
	it('hydrates snapshot and handles score:recorded without duplicates', () => {
		const s1 = eventsReducer(INITIAL_STATE, {
			type: 'snapshot',
			payload: {
				activeEvent: { id: 1, name: 'Test' },
				players: [{ id: 1001, display_name: 'Alice' }],
				recentScores: [{ id: 10, score: 500000 }],
			},
		});
		expect(s1.connected).toBe(true);
		expect(s1.scores).toHaveLength(1);

		const s2 = eventsReducer(s1, {
			type: 'score:recorded',
			payload: { qualScore: { id: 11, score: 999999 } },
		});
		expect(s2.scores).toHaveLength(2);
		expect(s2.scores[0].id).toBe(11);

		const s3 = eventsReducer(s2, {
			type: 'score:recorded',
			payload: { qualScore: { id: 11, score: 1000000 } },
		});
		expect(s3.scores).toHaveLength(2);
		expect(s3.scores[0].score).toBe(1000000);
	});

	it('demotes previous active event and resets stale scores on event switch', () => {
		const s1 = {
			...INITIAL_STATE,
			events: [
				{ id: 1, name: 'Event 1', status: 'active' },
				{ id: 2, name: 'Event 2', status: 'draft' },
			],
			activeEvent: { id: 1, name: 'Event 1', status: 'active' },
			scores: [{ id: 10, score: 500000 }],
			pendingPBs: [{ qual_score_id: 10 }],
			standings: [{ player_id: '1001', rank: 1 }],
		};

		const s2 = eventsReducer(s1, {
			type: 'event:updated',
			payload: { event: { id: 2, name: 'Event 2', status: 'active' } },
		});

		expect(s2.activeEvent.id).toBe(2);
		expect(s2.events.find(e => e.id === 1).status).toBe('paused');
		expect(s2.events.find(e => e.id === 2).status).toBe('active');
		expect(s2.scores).toEqual([]);
		expect(s2.pendingPBs).toEqual([]);
		expect(s2.standings).toEqual([]);

		const s3 = eventsReducer(s2, {
			type: 'scores:updated',
			payload: { eventId: 2, scores: [{ id: 20, score: 800000 }] },
		});
		expect(s3.scores).toEqual([{ id: 20, score: 800000 }]);
	});

	it('stops countdown at 0 for stopped stations and ended or grace waves', () => {
		const pastEndsAt = new Date(Date.now() - 60000).toISOString();
		expect(
			getLiveRemainingSec(pastEndsAt, { status: 'running' }, Date.now(), {
				stopped: true,
			})
		).toBe(0);
		expect(
			getLiveRemainingSec(pastEndsAt, { status: 'ended' }, Date.now())
		).toBe(0);
		expect(
			getLiveRemainingSec(pastEndsAt, { status: 'grace' }, Date.now())
		).toBe(0);
		expect(
			getLiveRemainingSec(
				pastEndsAt,
				{ status: 'paused', remaining_sec_on_pause: 100 },
				Date.now(),
				{ remainingOnPause: 400 }
			)
		).toBe(400);
	});

	it('updates station connected state to false when disconnect telemetry arrives', () => {
		const base = {
			...INITIAL_STATE,
			stations: [
				{
					station_id: 1,
					connected: true,
					in_game: true,
					score: 400000,
					level: 19,
					lines: 80,
				},
			],
		};

		const next = eventsReducer(base, {
			type: 'station:telemetry',
			payload: {
				stations: [
					{
						station_id: 1,
						connected: false,
						in_game: false,
						score: null,
						level: null,
						lines: null,
					},
				],
			},
		});
		expect(next.stations[0].connected).toBe(false);
		expect(next.stations[0].in_game).toBe(false);
		expect(next.stations[0].score).toBeNull();
	});

	it('detects duplicate player assignments across stations', () => {
		const dupes = getDuplicateStations([
			{ station_id: 1, assigned_player: { id: 1001, display_name: 'Alice' } },
			{ station_id: 2, assigned_player: { id: 1002, display_name: 'Bob' } },
			{ station_id: 4, assigned_player: { id: 1001, display_name: 'Alice' } },
		]);
		expect(dupes).toHaveLength(1);
		expect(dupes[0].stationIds).toEqual([1, 4]);
	});

	it('formats scores and countdowns cleanly', () => {
		expect(formatScore(1234567)).toBe('1,234,567');
		expect(formatCountdown(3665)).toBe('1:01:05');
		expect(formatCountdown(-12)).toBe('-00:12');
		expect(formatCountdown(null)).toBe('--:--');
	});
});
