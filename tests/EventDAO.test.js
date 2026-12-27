import { jest, describe, it, expect } from '@jest/globals';
import { EventDAO } from '../events/EventDAO.js';

describe('EventDAO', () => {
	it('validates event status and rejects non-numeric ids with HTTP 400', async () => {
		const pool = { query: jest.fn() };
		const dao = new EventDAO(pool);

		await expect(
			dao.createEvent({ name: 'Test', status: 'bogus' })
		).rejects.toMatchObject({ status: 400 });
		await expect(dao.getEventById('abc')).rejects.toMatchObject({
			status: 400,
		});
		expect(pool.query).not.toHaveBeenCalled();
	});

	it('maps duplicate slug error 23505 to HTTP 409', async () => {
		const pool = {
			query: jest.fn(async () => {
				const err = new Error('duplicate key');
				err.code = '23505';
				throw err;
			}),
		};
		const dao = new EventDAO(pool);

		await expect(
			dao.createEvent({ name: 'SG Regional' })
		).rejects.toMatchObject({
			status: 409,
		});
	});

	it('pauses the previously active event in a transaction when patching status to active', async () => {
		const txQueries = [];
		const client = {
			query: jest.fn(async (sql, params) => {
				txQueries.push({ sql, params });
				if (sql.includes('RETURNING')) {
					return {
						rows: [
							{
								id: 2,
								slug: 'ev-2',
								name: 'Event 2',
								status: 'active',
								config: {},
								station_state: {},
							},
						],
					};
				}
				return { rows: [] };
			}),
			release: jest.fn(),
		};
		const pool = {
			query: jest.fn(async () => ({
				rows: [
					{
						id: 2,
						slug: 'ev-2',
						name: 'Event 2',
						status: 'draft',
						config: {},
						station_state: {},
					},
				],
			})),
			connect: jest.fn(async () => client),
		};
		const dao = new EventDAO(pool);

		const updated = await dao.updateEvent(2, { status: 'active' });
		expect(updated.status).toBe('active');
		expect(txQueries[0].sql).toBe('BEGIN');
		expect(txQueries[1].sql).toContain("SET status = 'paused'");
		expect(txQueries[3].sql).toBe('COMMIT');
		expect(client.release).toHaveBeenCalledTimes(1);
	});

	it('uses tri-state pb_approved (IS NULL pending, false ignored, true approved)', async () => {
		const calls = [];
		const pool = {
			query: jest.fn(async (sql, params) => {
				calls.push({ sql, params });
				if (sql.includes('WITH base_pbs')) {
					return { rows: [] };
				}
				if (sql.startsWith('UPDATE qual_scores')) {
					return { rows: [{ id: params[1], pb_approved: params[2] }] };
				}
				if (sql.startsWith('INSERT INTO qual_scores')) {
					return { rows: [{ id: 99 }] };
				}
				if (sql.includes('FROM qual_scores qs')) {
					return { rows: [{ id: 99, event_id: 1, score: 1000000 }] };
				}
				return { rows: [] };
			}),
		};
		const dao = new EventDAO(pool);

		await dao.getPendingPBs(1);
		expect(calls[0].sql).toContain('qs.pb_approved IS NULL');

		const ignored = await dao.setPBApproval(1, 50, false);
		expect(ignored.pb_approved).toBe(false);
		expect(calls[1].params[2]).toBe(false);
		expect(calls[1].params[3]).toBe('pb_ignored');

		await dao.recordAutoQualScore({
			eventId: 1,
			eventSlug: 'sg-regional',
			stationUserId: 1,
			scoreId: 777,
			participantId: 1001,
			displayName: 'Alice',
			pbApproved: false,
		});
		expect(calls[2].params[7]).toBeNull();
	});

	it('rejects non-numeric score override with HTTP 400', async () => {
		const pool = {
			query: jest.fn(async () => ({
				rows: [
					{
						id: 10,
						event_id: 1,
						status: 'valid',
						score_override: null,
						start_level_override: null,
						end_level_override: null,
						lines_override: null,
						raw_score: 500000,
						raw_start_level: 18,
						raw_end_level: 18,
						raw_lines: 100,
						audit_log: [],
					},
				],
			})),
		};
		const dao = new EventDAO(pool);

		await expect(
			dao.updateQualScore(1, 10, { score_override: 'not-a-number' })
		).rejects.toMatchObject({ status: 400 });
	});
});
