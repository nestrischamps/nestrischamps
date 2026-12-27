import { describe, it, expect } from '@jest/globals';
import {
	INITIAL_STATE,
	eventsReducer,
	formatScore,
	formatCountdown,
	getDuplicateStations,
} from '../public/views/events/store.js';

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
