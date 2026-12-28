import { describe, it, expect } from '@jest/globals';
import {
	INITIAL_STATE,
	eventsReducer,
	formatScore,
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

	it('formats scores safely', () => {
		expect(formatScore(1234567)).toBe('1,234,567');
		expect(formatScore(null)).toBe('0');
	});
});
