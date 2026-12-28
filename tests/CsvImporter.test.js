import { jest, describe, it, expect } from '@jest/globals';
import {
	parseCsvPlayers,
	diffPlayers,
	upsertImportedPlayers,
} from '../events/CsvImporter.js';

const HEADER =
	'Seed,Display Name,Full Name,Twitch,Country Code,State Code,Age,Profession,Achievements,Num of Maxouts,Playstyle,18 PB,19 PB,29 PB,Rival,Interests1,Interests2,Interests3,Interests4,Pronouns,Controller';

describe('CsvImporter', () => {
	it('parses headers, strips seed prefixes from display_name, and flags warnings', () => {
		const csv = [
			HEADER,
			'1,Alice,Alice Smith,alice_nes,US,CA,24,Engineer,Won Local,12,roll,1100000,900000,500000,Bob because rivalry,Cats,Coffee,,,she/her,nes',
			',VeryLongDisplayNameHere,Bob Jones,bob_t,FR,,28,Chef,,0,das,abc,700000,,None,,,,,he/him,hyperkin',
			',Carol,Carol K,carol_p,SG,,22,,,0,roll,1000000,,,,,,,,she/her,Padless',
		].join('\n');

		const parsed = parseCsvPlayers(csv);
		expect(parsed.map_mode).toBe('header');
		expect(parsed.players).toHaveLength(3);
		expect(parsed.players[0].external_id).toBe('twitch:alice_nes');
		expect(parsed.players[0].ntc.seed).toBe(1);
		expect(parsed.players[0].ntc.display_name).toBe('Alice');
		expect(parsed.players[0].ntc.style).toBe('roll');
		expect(parsed.players[0].ntc.controller).toBe('nes');
		expect(parsed.players[2].ntc.controller).toBe('padless');
		expect(parsed.players[0].ntc.rival).toBe('Bob');
		expect(parsed.players[0].ntc.rival_reason).toBe('because rivalry');
		expect(parsed.errors.some(e => e.err.includes('display_name longer'))).toBe(
			true
		);
		expect(
			parsed.errors.some(e => e.err.includes('pb18 is not a valid number'))
		).toBe(true);
	});

	it('detects duplicate keys inside CSV', () => {
		const csv = [
			HEADER,
			',Alice,Alice A,alice_nes,US,,24,,,0,roll,900000,,,,,,,,she/her,nes',
			',Alice2,Alice B,alice_nes,US,,24,,,0,roll,950000,,,,,,,,she/her,nes',
		].join('\n');
		const parsed = parseCsvPlayers(csv);
		const diff = diffPlayers(parsed.players, []);
		expect(diff.errors).toHaveLength(1);
		expect(diff.errors[0].errors.join(' ')).toContain('duplicate key');
	});

	it('does not overwrite non-empty fields with blank CSV cells by default', () => {
		const csv = [
			HEADER,
			',Alice,Alice Smith,alice_nes,US,,24,,,0,roll,1100000,,,,,,,,she/her,nes',
		].join('\n');
		const parsed = parseCsvPlayers(csv);
		const existing = [
			{
				id: 1001,
				external_id: 'twitch:alice_nes',
				login: 'alice_nes',
				display_name: 'Alice',
				full_name: 'Alice Smith',
				pronouns: 'she/her',
				country_code: 'US',
				city: 'CA',
				dob: parsed.players[0].ntc.dob,
				description: 'Old bio',
				interests: 'Cats',
				style: 'roll',
				controller: 'nes',
				rival: 'Bob',
				rival_reason: '',
				seed: 3,
				pb18: 1100000,
			},
		];

		const safeDiff = diffPlayers(parsed.players, existing, {
			allowBlankOverwrite: false,
		});
		expect(safeDiff.updated).toHaveLength(0);
		expect(safeDiff.unchanged).toHaveLength(1);

		const clearDiff = diffPlayers(parsed.players, existing, {
			allowBlankOverwrite: true,
		});
		expect(clearDiff.updated).toHaveLength(1);
		expect(
			clearDiff.updated[0].changes.some(c => c.field === 'city' && c.to === '')
		).toBe(true);
	});

	it('matches "Twitch Stream" and "# of Max" aliases, preserves login casing, and reports unmapped headers', () => {
		const csv = [
			'Seed,display_name,full_name,Twitch Stream,Country,State,Age,Profession,Achievements,# of Max,Playstyle,18 PB,19 PB,29 PB,Rival,Interests1,Notes',
			'1,ALEX THACH,Alex Thach,TetrisAlexT,US,CA,16,,CTWC 2024,50,Roll,1200000,1100000,900000,,Music,Extra',
		].join('\n');

		const parsed = parseCsvPlayers(csv);
		expect(parsed.map_mode).toBe('header');
		expect(parsed.players[0].external_id).toBe('twitch:tetrisalext');
		expect(parsed.players[0].fallback_external_id).toBe(
			'name:alex_thach:alex_thach'
		);
		expect(parsed.players[0].ntc.login).toBe('TetrisAlexT');
		expect(parsed.players[0].ntc.description).toContain('50 maxouts');
		expect(parsed.unmapped_headers.map(h => h.header)).toEqual(['Notes']);
	});

	it('upgrades existing name-keyed placeholder users in place when Twitch login arrives', () => {
		const csv = [
			'Seed,display_name,full_name,Twitch Stream,Country',
			'1,ALEX THACH,Alex Thach,TetrisAlexT,US',
		].join('\n');
		const parsed = parseCsvPlayers(csv);
		const existing = [
			{
				id: 1003,
				external_id: 'name:alex_thach:alex_thach',
				login: '__user_name_alex_thach_alex_fprkae',
				seed: 1,
				display_name: 'ALEX THACH',
				full_name: 'Alex Thach',
				country_code: 'US',
			},
		];

		const diff = diffPlayers(parsed.players, existing);
		expect(diff.added).toHaveLength(0);
		expect(diff.updated).toHaveLength(1);
		expect(diff.updated[0].id).toBe(1003);
		expect(diff.updated[0].external_id).toBe('twitch:tetrisalext');
		expect(diff.updated[0].changes).toEqual([
			{
				field: 'login',
				from: '__user_name_alex_thach_alex_fprkae',
				to: 'TetrisAlexT',
			},
		]);
	});

	it('diffs dob changes accurately and matches unique full_name fallback when display_name changes', () => {
		const csv = [
			'Seed,display_name,full_name,Age,Country',
			'5,ALEX T,Alex Thach,20,US',
		].join('\n');
		const parsed = parseCsvPlayers(csv);
		const expectedDob = parsed.players[0].ntc.dob;

		const existing = [
			{
				id: 1010,
				external_id: 'name:alex_thach:alex_thach',
				login: '__user_alex',
				seed: 1,
				display_name: 'ALEX THACH',
				full_name: 'Alex Thach',
				dob: new Date(2000, 0, 1),
				country_code: 'US',
			},
		];

		const diff = diffPlayers(parsed.players, existing);
		expect(diff.added).toHaveLength(0);
		expect(diff.updated).toHaveLength(1);
		expect(diff.updated[0].id).toBe(1010);
		expect(diff.updated[0].changes).toEqual(
			expect.arrayContaining([
				{ field: 'seed', from: '1', to: '5' },
				{ field: 'display_name', from: 'ALEX THACH', to: 'ALEX T' },
				{ field: 'dob', from: '2000-01-01', to: expectedDob },
			])
		);

		// Ambiguous duplicate full_name in existing users must NOT false-match
		const ambiguous = [
			existing[0],
			{ ...existing[0], id: 1011, external_id: 'name:alex_thach:other' },
		];
		const ambDiff = diffPlayers(parsed.players, ambiguous);
		expect(ambDiff.added).toHaveLength(1);
		expect(ambDiff.updated).toHaveLength(0);
	});

	it('upserts without deleting existing users or scores', async () => {
		const csv = [
			HEADER,
			',Alice,Alice Smith,alice_nes,US,NY,25,,,0,roll,1150000,,,,,,,,she/her,nes',
			',Charlie,Charlie D,charlie_t,JP,,22,,,0,tap,980000,,,,,,,,he/him,nes',
		].join('\n');
		const parsed = parseCsvPlayers(csv);

		const queries = [];
		const dbClient = {
			query: jest.fn(async (sql, params) => {
				queries.push({ sql, params });
				if (sql.includes('FROM event_players ep')) {
					return {
						rows: [
							{
								id: 1001,
								external_id: 'twitch:alice_nes',
								login: 'alice_nes',
								display_name: 'Alice',
								full_name: 'Alice Smith',
								pronouns: 'she/her',
								country_code: 'US',
								city: 'CA',
								description: '',
								interests: '',
								style: 'roll',
								controller: 'nes',
								rival: '',
								rival_reason: '',
								seed: null,
								pb18: 1100000,
							},
						],
					};
				}
				if (sql.startsWith('INSERT INTO users')) {
					return { rows: [{ id: 1002 }] };
				}
				return { rows: [], rowCount: 1 };
			}),
		};
		const setPB = jest.fn(async () => true);

		const res = await upsertImportedPlayers(dbClient, parsed.players, {
			eventId: 1,
			setPB,
		});
		expect(res.inserted).toBe(1);
		expect(res.updated).toBe(1);
		expect(queries.some(q => /DELETE\s+FROM\s+users/i.test(q.sql))).toBe(false);
		expect(queries.some(q => /INSERT INTO event_players/i.test(q.sql))).toBe(
			true
		);
		expect(setPB).toHaveBeenCalledWith(
			{ id: 1001 },
			{ start_level: 18, end_level: 18, score: 1150000 },
			dbClient
		);
		expect(setPB).toHaveBeenCalledWith(
			{ id: 1002 },
			{ start_level: 18, end_level: 18, score: 980000 },
			dbClient
		);
		expect(queries[0].sql).toBe('BEGIN');
		expect(queries[queries.length - 1].sql).toBe('COMMIT');
	});

	it('reuses an existing global user when enrolling a returning player into a new event', async () => {
		const csv = [
			HEADER,
			'4,Alice,Alice Smith,alice_nes,US,NY,25,,,0,roll,1150000,,,,,,,,she/her,nes',
		].join('\n');
		const parsed = parseCsvPlayers(csv);

		const queries = [];
		const dbClient = {
			query: jest.fn(async (sql, params) => {
				queries.push({ sql, params });
				if (sql.includes('FROM event_players ep')) {
					return { rows: [] };
				}
				if (sql.includes('SELECT id, login, full_name FROM users')) {
					return {
						rows: [{ id: 1001, login: 'alice_nes', full_name: 'Alice Smith' }],
					};
				}
				if (sql.includes('SELECT id, login FROM users')) {
					return { rows: [{ id: 1001, login: 'alice_nes' }] };
				}
				return { rows: [], rowCount: 1 };
			}),
		};

		const res = await upsertImportedPlayers(dbClient, parsed.players, {
			eventId: 2,
			setPB: jest.fn(async () => true),
		});

		expect(res.inserted).toBe(0);
		expect(res.updated).toBe(1);
		expect(queries.some(q => q.sql.startsWith('INSERT INTO users'))).toBe(
			false
		);
		const enroll = queries.find(q =>
			q.sql.includes('INSERT INTO event_players')
		);
		expect(enroll.params.slice(0, 3)).toEqual([2, 1001, 4]);
	});

	it('truncates overlong VARCHAR fields during CSV parse', () => {
		const longCity = 'C'.repeat(150);
		const longInterest = 'I'.repeat(360);
		const longRival = 'R'.repeat(200);
		const longPronouns = 'P'.repeat(160);
		const csv = [
			HEADER,
			`,Bob,Bob B,bob_nes,USA,${longCity},20,,,0,das,900000,,,${longRival},${longInterest},,,,${longPronouns},nes`,
		].join('\n');

		const parsed = parseCsvPlayers(csv);
		expect(parsed.players).toHaveLength(1);
		const ntc = parsed.players[0].ntc;
		expect(ntc.city.length).toBeLessThanOrEqual(100);
		expect(ntc.interests.length).toBeLessThanOrEqual(300);
		expect(ntc.rival.length).toBeLessThanOrEqual(128);
		expect(ntc.pronouns.length).toBeLessThanOrEqual(128);
		expect(ntc.country_code).toBe('US');
	});

	it('avoids login collision with station accounts player1..32', async () => {
		const csv = [
			HEADER,
			',StationOne,Station One,player1,US,NY,25,,,0,das,900000,,,,,,,,he/him,nes',
		].join('\n');
		const parsed = parseCsvPlayers(csv);

		let insertedLogin = null;
		const dbClient = {
			query: jest.fn(async (sql, params) => {
				if (sql.includes('FROM event_players ep')) {
					return { rows: [] };
				}
				if (sql.includes('SELECT id, login FROM users')) {
					return { rows: [{ id: 1, login: 'player1' }] };
				}
				if (sql.startsWith('INSERT INTO users')) {
					insertedLogin = params[0];
					return { rows: [{ id: 1005 }] };
				}
				return { rows: [], rowCount: 1 };
			}),
		};

		const res = await upsertImportedPlayers(dbClient, parsed.players, {
			eventId: 1,
			setPB: jest.fn(async () => true),
		});

		expect(res.inserted).toBe(1);
		expect(insertedLogin).not.toBe('player1');
		expect(insertedLogin).toMatch(/^__user_/);
		expect(res.errors.some(e => e.err.includes('already in use'))).toBe(true);
	});

	it('rolls back transaction if upsert fails mid-import', async () => {
		const csv = [
			HEADER,
			',Alice,Alice A,alice_nes,US,NY,25,,,0,roll,1000000,,,,,,,,she/her,nes',
		].join('\n');
		const parsed = parseCsvPlayers(csv);

		const txCommands = [];
		const dbClient = {
			query: jest.fn(async sql => {
				if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
					txCommands.push(sql);
					return { rows: [] };
				}
				if (sql.includes('FROM event_players ep')) return { rows: [] };
				if (sql.includes('SELECT id, login FROM users')) return { rows: [] };
				if (sql.startsWith('INSERT INTO users')) {
					throw new Error('simulated DB failure');
				}
				return { rows: [], rowCount: 1 };
			}),
		};

		await expect(
			upsertImportedPlayers(dbClient, parsed.players, {
				eventId: 1,
				setPB: jest.fn(async () => true),
			})
		).rejects.toThrow('simulated DB failure');
		expect(txCommands).toEqual(['BEGIN', 'ROLLBACK']);
	});

	it('parses comma-formatted PBs and does not alias exported ID to external_id', () => {
		const csv = [
			'ID,Display Name,Twitch,18 PB',
			'1001,Alice,alice_nes,"1,100,000"',
		].join('\n');
		const parsed = parseCsvPlayers(csv);
		expect(parsed.players[0].external_id).toBe('twitch:alice_nes');
		expect(parsed.players[0].ntc.pb18).toBe(1100000);
		expect(parsed.errors).toHaveLength(0);
	});

	it('flags returning global user reuse in preview diff', () => {
		const csv = [
			HEADER,
			'3,Alice,Alice Smith,alice_nes,US,NY,25,,,0,roll,1100000,,,,,,,,she/her,nes',
		].join('\n');
		const parsed = parseCsvPlayers(csv);
		const diff = diffPlayers(parsed.players, [], {
			globalUsers: [{ id: 1001, login: 'alice_nes', full_name: 'Alice Smith' }],
		});
		expect(diff.added).toHaveLength(1);
		expect(diff.added[0].reuses_user_id).toBe(1001);
		expect(diff.added[0].warnings.join(' ')).toContain('Reuses existing user');
	});

	it('skips duplicate returning players matching the same global user in one batch', async () => {
		const csv = [
			HEADER,
			'1,Alice,Alice Smith,alice_nes,US,NY,25,,,0,roll,1100000,,,,,,,,she/her,nes',
			'2,Alice2,Alice Smith,other_login,US,NY,25,,,0,roll,1100000,,,,,,,,she/her,nes',
		].join('\n');
		const parsed = parseCsvPlayers(csv);
		const enrollCalls = [];
		const dbClient = {
			query: jest.fn(async (sql, params) => {
				if (sql.includes('FROM event_players ep')) return { rows: [] };
				if (sql.includes('SELECT id, login, full_name FROM users')) {
					return {
						rows: [{ id: 1001, login: 'alice_nes', full_name: 'Alice Smith' }],
					};
				}
				if (sql.includes('SELECT id, login FROM users')) {
					return { rows: [{ id: 1001, login: 'alice_nes' }] };
				}
				if (sql.startsWith('INSERT INTO event_players')) {
					enrollCalls.push(params);
				}
				return { rows: [], rowCount: 1 };
			}),
		};
		const res = await upsertImportedPlayers(dbClient, parsed.players, {
			eventId: 2,
			setPB: jest.fn(async () => true),
		});
		expect(enrollCalls).toHaveLength(1);
		expect(res.errors.some(e => e.err.includes('duplicate returning'))).toBe(
			true
		);
	});
});
