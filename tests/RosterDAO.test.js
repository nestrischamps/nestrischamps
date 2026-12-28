import { jest, describe, it, expect, afterEach } from '@jest/globals';
import ScoreDAO from '../daos/ScoreDAO.js';
import UserDAO from '../daos/UserDAO.js';
import { RosterDAO } from '../events/RosterDAO.js';

describe('RosterDAO', () => {
	afterEach(() => {
		jest.restoreAllMocks();
	});

	it('rejects non-numeric player id and seed with HTTP 400', async () => {
		const pool = { query: jest.fn() };
		const dao = new RosterDAO(pool);

		await expect(dao.getPlayerById('abc')).rejects.toMatchObject({
			status: 400,
		});
		await expect(
			dao.createPlayer({ display_name: 'Alice', seed: 'notanumber' })
		).rejects.toMatchObject({ status: 400 });
		expect(pool.query).not.toHaveBeenCalled();
	});

	it('clears manual PB when pb18 is explicitly set to empty string or null', async () => {
		const clearSpy = jest.spyOn(ScoreDAO, 'clearManualPB').mockResolvedValue(1);
		const setSpy = jest.spyOn(ScoreDAO, 'setPB').mockResolvedValue(true);
		const syncSpy = jest.spyOn(UserDAO, 'syncCachedUser').mockReturnValue(null);

		const existingRow = {
			id: 1001,
			login: 'alice',
			display_name: 'Alice',
			full_name: 'Alice Smith',
			country_code: 'US',
			dob: null,
			pb18: 1000000,
			pb19: null,
			pb29: null,
		};

		const pool = {
			query: jest.fn(async sql => {
				if (sql.includes('FROM events')) return { rows: [{ id: 1 }] };
				if (sql.startsWith('SELECT')) return { rows: [existingRow] };
				if (sql.startsWith('UPDATE users')) {
					return { rows: [{ ...existingRow, city: '' }] };
				}
				return { rows: [] };
			}),
		};
		const dao = new RosterDAO(pool);

		await dao.updatePlayer(
			1001,
			{ city: 'NYC', pb18: '', pb19: null, pb29: 750000, seed: 7 },
			1
		);

		expect(clearSpy).toHaveBeenCalledWith({ id: 1001 }, 18, {}, pool);
		expect(clearSpy).toHaveBeenCalledWith({ id: 1001 }, 19, {}, pool);
		expect(setSpy).toHaveBeenCalledWith(
			{ id: 1001 },
			{ start_level: 29, end_level: 29, score: 750000 },
			pool
		);
		expect(pool.query).toHaveBeenCalledWith(
			expect.stringContaining('UPDATE event_players'),
			[1, 1001, 7]
		);
		expect(syncSpy).toHaveBeenCalledWith(
			expect.objectContaining({ id: 1001 }),
			'alice'
		);
	});

	it('generates a fallback login instead of saving empty login string', async () => {
		jest.spyOn(ScoreDAO, 'clearManualPB').mockResolvedValue(0);
		jest.spyOn(UserDAO, 'syncCachedUser').mockReturnValue(null);

		let savedLogin = null;
		const existingRow = {
			id: 1002,
			login: 'old_twitch',
			display_name: 'Bob',
			country_code: 'US',
			dob: null,
		};

		const pool = {
			query: jest.fn(async (sql, params) => {
				if (sql.startsWith('SELECT')) return { rows: [existingRow] };
				if (sql.startsWith('UPDATE users')) {
					savedLogin = params[1];
					return { rows: [{ ...existingRow, login: savedLogin }] };
				}
				return { rows: [] };
			}),
		};
		const dao = new RosterDAO(pool);

		await dao.updatePlayer(1002, { login: '' }, 1);
		expect(savedLogin).toMatch(/^__user_bob_/);
	});

	it('maps duplicate login error 23505 to HTTP 409', async () => {
		const existingRow = {
			id: 1003,
			login: 'carol',
			display_name: 'Carol',
			country_code: 'SG',
			dob: null,
		};
		const pool = {
			query: jest.fn(async sql => {
				if (sql.startsWith('SELECT')) return { rows: [existingRow] };
				if (sql.startsWith('UPDATE users')) {
					const err = new Error('duplicate key');
					err.code = '23505';
					throw err;
				}
				return { rows: [] };
			}),
		};
		const dao = new RosterDAO(pool);

		await expect(
			dao.updatePlayer(1003, { login: 'player1' }, 1)
		).rejects.toMatchObject({ status: 409 });
	});

	it('rejects editing station accounts (id <= 32)', async () => {
		const pool = { query: jest.fn() };
		const dao = new RosterDAO(pool);

		await expect(
			dao.updatePlayer(1, { display_name: 'Nope' }, 1)
		).rejects.toMatchObject({ status: 400 });
		expect(pool.query).not.toHaveBeenCalled();
	});

	it('reports idx_event_players_external_id collisions accurately', async () => {
		const pool = {
			query: jest.fn(async sql => {
				if (sql.startsWith('INSERT INTO users'))
					return { rows: [{ id: 1010 }] };
				if (sql.startsWith('INSERT INTO event_players')) {
					const err = new Error('dup external_id');
					err.code = '23505';
					err.constraint = 'idx_event_players_external_id';
					throw err;
				}
				return { rows: [] };
			}),
		};
		const dao = new RosterDAO(pool);

		await expect(
			dao.createPlayer({ display_name: 'Dup', external_id: 'ext:1' }, 1)
		).rejects.toThrow(/External ID/);
	});
});
