import { describe, it, expect } from '@jest/globals';
import {
	INITIAL_STATE,
	eventsReducer,
	formatCountdown,
	getDuplicateStations,
} from '../public/events/store.js';

describe('eventsReducer & helpers', () => {
	it('handles snapshot, telemetry, score recording, and updates cleanly', () => {
		let state = eventsReducer(INITIAL_STATE, {
			type: 'snapshot',
			payload: {
				events: [{ id: 1, name: 'Test', status: 'active' }],
				activeEvent: { id: 1, name: 'Test', status: 'active' },
				stations: [
					{
						station_id: 1,
						connected: true,
						in_game: false,
						assigned_player: { id: '1001', display_name: 'Alice' },
					},
					{
						station_id: 2,
						connected: false,
						in_game: false,
						assigned_player: { id: '1001', display_name: 'Alice' },
					},
				],
				recentScores: [],
				standings: [],
			},
		});

		expect(state.connected).toBe(true);
		expect(getDuplicateStations(state.stations)).toHaveLength(1);

		state = eventsReducer(state, {
			type: 'station:telemetry',
			payload: {
				stations: [
					{
						station_id: 1,
						connected: true,
						in_game: true,
						score: 420000,
						level: 18,
						lines: 90,
					},
				],
			},
		});
		expect(state.stations[0].in_game).toBe(true);
		expect(state.stations[0].score).toBe(420000);
		expect(state.stations[1].connected).toBe(false);

		state = eventsReducer(state, {
			type: 'score:recorded',
			payload: { qualScore: { id: 99, score: 999999, status: 'valid' } },
		});
		expect(state.scores).toHaveLength(1);

		state = eventsReducer(state, {
			type: 'score:updated',
			payload: { qualScore: { id: 99, score: 999999, status: 'voided' } },
		});
		expect(state.scores[0].status).toBe('voided');
	});

	it('formats countdown timers including hours and negative overtime', () => {
		expect(formatCountdown(3665)).toBe('1:01:05');
		expect(formatCountdown(125)).toBe('02:05');
		expect(formatCountdown(-45)).toBe('-00:45');
		expect(formatCountdown(null)).toBe('--:--');
	});
});
