import { jest } from '@jest/globals';
import dbPool from '../modules/db.js';
import UserDAO from '../daos/UserDAO.js';

describe('UserDAO.createUser identity upsert transaction', () => {
	let fakeClient;

	beforeEach(() => {
		fakeClient = {
			query: jest.fn(),
			release: jest.fn(),
		};
		jest.spyOn(dbPool, 'connect').mockResolvedValue(fakeClient);
		jest.spyOn(dbPool, 'query').mockResolvedValue({ rows: [] });
		jest.spyOn(UserDAO, 'getUserById').mockResolvedValue({ id: 99 });
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	it('clears stale login inside a transaction before upserting user_identities', async () => {
		fakeClient.query.mockImplementation(async sql => {
			if (sql.includes('INSERT INTO user_identities')) {
				return { rows: [{ user_id: 99 }] };
			}
			return { rows: [] };
		});

		const user = await UserDAO.createUser(
			{
				id: '222',
				login: 'recycled_handle',
				email: 'new@example.com',
				profile_image_url: '',
			},
			{ provider: 'twitch' }
		);

		expect(user).toEqual({ id: 99 });
		expect(fakeClient.query).toHaveBeenNthCalledWith(1, 'BEGIN');
		expect(fakeClient.query.mock.calls[1][0]).toContain(
			'UPDATE user_identities'
		);
		expect(fakeClient.query.mock.calls[1][0]).toContain('SET login=NULL');
		expect(fakeClient.query.mock.calls[1][1]).toEqual([
			'twitch',
			'recycled_handle',
			'222',
		]);
		expect(fakeClient.query.mock.calls[2][0]).toContain(
			'INSERT INTO user_identities'
		);
		expect(fakeClient.query.mock.calls[2][1]).toEqual([
			'twitch',
			'222',
			'recycled_handle',
			'new@example.com',
		]);
		expect(fakeClient.query).toHaveBeenNthCalledWith(4, 'COMMIT');
		expect(fakeClient.release).toHaveBeenCalledTimes(1);
		expect(UserDAO.getUserById).toHaveBeenCalledWith(99, true);
	});

	it('rolls back and releases client if upsert fails', async () => {
		const boom = new Error('upsert failed');
		fakeClient.query.mockImplementation(async sql => {
			if (sql.includes('INSERT INTO user_identities')) {
				throw boom;
			}
			return { rows: [] };
		});

		await expect(
			UserDAO.createUser(
				{
					id: '222',
					login: 'recycled_handle',
					email: '',
					profile_image_url: '',
				},
				{ provider: 'twitch' }
			)
		).rejects.toThrow('upsert failed');

		expect(fakeClient.query).toHaveBeenNthCalledWith(1, 'BEGIN');
		expect(fakeClient.query).toHaveBeenLastCalledWith('ROLLBACK');
		expect(fakeClient.release).toHaveBeenCalledTimes(1);
	});
});
