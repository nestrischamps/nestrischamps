import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { StationRegistry } from '../events/StationRegistry.js';
import { mergeEventConfig } from '../events/RankingEngine.js';

function createMocks(initialEvent) {
	let clockMs = Date.parse('2026-12-27T12:00:00Z');
	const savedStates = [];
	const recorded = [];
	const events = [];

	const eventDAO = {
		listPlayers: jest.fn(async () => [
			{
				id: 1001,
				login: 'alice',
				display_name: 'Alice',
				country_code: 'US',
				seed: null,
			},
			{
				id: 1002,
				login: 'bob',
				display_name: 'Bob',
				country_code: 'FR',
				seed: null,
			},
		]),
		getActiveEvent: jest.fn(async () => initialEvent),
		getEventById: jest.fn(async () => initialEvent),
		saveStationState: jest.fn(async (eventId, state) => {
			savedStates.push({ eventId, state: JSON.parse(JSON.stringify(state)) });
		}),
		recordAutoQualScore: jest.fn(async args => {
			const row = {
				id: recorded.length + 1,
				event_id: args.eventId,
				on_behalf_of_user_id: args.participantId,
				display_name: args.displayName,
				score: 1000000,
				start_level: 18,
				status: 'valid',
				pb_approved: args.pbApproved,
				datetime: new Date(clockMs).toISOString(),
				station_id: args.stationUserId,
				score_id: args.scoreId,
			};
			recorded.push(row);
			return row;
		}),
		listQualScores: jest.fn(async () => recorded),
		getPendingPBs: jest.fn(async () => []),
	};

	const eventBus = {
		broadcast: jest.fn((name, payload) => events.push({ name, payload })),
		onClientCountChange: jest.fn(() => () => {}),
	};

	const onStationAssigned = jest.fn();

	const registry = new StationRegistry({
		eventDAO,
		eventBus,
		onStationAssigned,
		now: () => clockMs,
	});

	return {
		registry,
		eventDAO,
		eventBus,
		onStationAssigned,
		savedStates,
		recorded,
		events,
		advanceMs: ms => {
			clockMs += ms;
		},
		getNow: () => clockMs,
	};
}

describe('StationRegistry', () => {
	let activeEvent;

	beforeEach(() => {
		activeEvent = {
			id: 10,
			slug: 'regional-2026',
			name: 'Regional 2026',
			status: 'active',
			config: mergeEventConfig({
				pb_mode: 'ask',
				filters: { min_score: 50000 },
			}),
			station_state: {},
		};
	});

	it('assigns stations, detects duplicates, and moves players cleanly', async () => {
		const { registry, onStationAssigned } = createMocks(activeEvent);
		await registry.init();

		await registry.assignStation(1, { playerId: 1001 });
		await registry.assignStation(3, { playerId: 1001 });

		const dupes = registry.getDuplicatePlayerIds();
		expect(dupes['1001']).toEqual([1, 3]);

		await registry.assignStation(3, { playerId: 1001, moveFromOther: true });
		expect(registry.getAssignedParticipant(1)).toBeNull();
		expect(registry.getAssignedParticipant(3).display_name).toBe('Alice');
		expect(onStationAssigned).toHaveBeenCalledWith(1, null);
	});

	it('enforces finish_active_game grace window based on game startTs', async () => {
		const { registry, recorded, advanceMs, getNow } = createMocks(activeEvent);
		await registry.init();

		await registry.assignStation(1, { playerId: 1001 });
		await registry.startWave({ name: 'Wave 1', durationSec: 3600 });

		// Game started 2 min before wave end
		advanceMs(3480 * 1000);
		const validStartTs = getNow();

		// Wave ends in grace mode at 3600s
		advanceMs(120 * 1000);
		await registry.endWave({ mode: 'grace' });

		// Finishing game that started before cutoff still records
		const saved = await registry.handleGameRecorded({
			user: { id: 1 },
			scoreId: 501,
			report: { score: 1000000 },
			startTs: validStartTs,
		});
		expect(saved).not.toBeNull();
		expect(recorded).toHaveLength(1);
		expect(recorded[0].pb_approved).toBe(false); // ask mode

		// Game started AFTER cutoff does not record
		advanceMs(30 * 1000);
		const late = await registry.handleGameRecorded({
			user: { id: 1 },
			scoreId: 502,
			report: { score: 900000 },
			startTs: getNow(),
		});
		expect(late).toBeNull();
		expect(recorded).toHaveLength(1);
	});

	it('ignores sub-min_score games during auto recording', async () => {
		const { registry, recorded } = createMocks(activeEvent);
		await registry.init();
		await registry.assignStation(1, { playerId: 1001 });
		await registry.startWave({ name: 'Wave 1', durationSec: 3600 });

		const res = await registry.handleGameRecorded({
			user: { id: 1 },
			scoreId: 600,
			report: { score: 12000 },
			startTs: Date.parse('2026-12-27T12:05:00Z'),
		});
		expect(res).toBeNull();
		expect(recorded).toHaveLength(0);
	});

	it('hydrates assignments and paused wave timer after restart', async () => {
		activeEvent.station_state = {
			wave: {
				name: 'Wave 2',
				status: 'paused',
				duration_sec: 3600,
				remaining_sec_on_pause: 1420,
			},
			stations: {
				2: { player_id: '1002', stopped: false },
			},
		};
		const { registry } = createMocks(activeEvent);
		await registry.init();

		expect(registry.getAssignedParticipant(2).display_name).toBe('Bob');
		expect(registry.getWaveSnapshot().status).toBe('paused');
		expect(registry.getWaveSnapshot().remaining_sec).toBe(1420);
	});

	it('reports station offline when producer hasConnection() is false and emits disconnect telemetry', async () => {
		let connected = true;
		const eventBus = {
			broadcast: jest.fn(),
			onClientCountChange: () => () => {},
		};
		const { registry } = createMocks(activeEvent);
		registry.eventBus = eventBus;
		registry.userLookup = id =>
			String(id) === '1'
				? {
						getProducer: () => ({
							hasConnection: () => connected,
							game: null,
						}),
					}
				: null;
		await registry.init();

		registry._emitTelemetry();
		expect(eventBus.broadcast).toHaveBeenLastCalledWith('station:telemetry', {
			stations: [
				{
					station_id: 1,
					connected: true,
					in_game: false,
					score: null,
					level: null,
					lines: null,
				},
			],
		});

		connected = false;
		registry._emitTelemetry();
		expect(eventBus.broadcast).toHaveBeenLastCalledWith('station:telemetry', {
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
		});
	});

	it('serializes concurrent _persist() writes in order', async () => {
		const order = [];
		const { registry, eventDAO } = createMocks(activeEvent);
		eventDAO.saveStationState = jest.fn(async (_id, state) => {
			const name = state.wave.name;
			if (name === 'first') {
				await new Promise(r => setTimeout(r, 25));
			}
			order.push(name);
		});
		await registry.init();

		registry.state.wave.name = 'first';
		const p1 = registry._persist();
		registry.state.wave.name = 'second';
		const p2 = registry._persist();
		await Promise.all([p1, p2]);

		expect(order).toEqual(['first', 'second']);
	});

	it('preserves per-station time extensions across wave pause and resume', async () => {
		const { registry, advanceMs, getNow } = createMocks(activeEvent);
		await registry.init();
		await registry.assignStation(1, { playerId: '1001' });
		await registry.assignStation(2, { playerId: '1002' });
		await registry.startWave({ name: 'Wave 1', durationSec: 3600 });

		// Extend station 1 by 5 minutes
		await registry.controlStationTimer(1, { action: 'extend', deltaSec: 300 });

		// Pause 10 minutes into the wave
		advanceMs(600 * 1000);
		await registry.pauseWave();

		// Resume 5 minutes later
		advanceMs(300 * 1000);
		await registry.resumeWave();

		const snap = registry.getStationsSnapshot();
		const s1Rem = Math.round((Date.parse(snap[0].ends_at) - getNow()) / 1000);
		const s2Rem = Math.round((Date.parse(snap[1].ends_at) - getNow()) / 1000);
		expect(s1Rem).toBe(3300);
		expect(s2Rem).toBe(3000);
	});

	it('clears lastQualScoreByStation and refreshes event-scoped players on event switch', async () => {
		const { registry, eventDAO, eventBus } = createMocks(activeEvent);
		const onPlayersRefreshed = jest.fn();
		registry.onPlayersRefreshed = onPlayersRefreshed;
		eventDAO.listQualScores = jest.fn(async () => [{ id: 77, score: 888888 }]);
		eventDAO.getPendingPBs = jest.fn(async () => [{ qual_score_id: 77 }]);
		await registry.init();
		expect(eventDAO.listPlayers).toHaveBeenCalledWith('', 10);
		registry.lastQualScoreByStation.set(1, { id: 5, score: 500000 });

		await registry.setActiveEvent({
			...activeEvent,
			id: 2,
			slug: 'event-2',
			name: 'Event 2',
		});

		expect(registry.lastQualScoreByStation.size).toBe(0);
		expect(eventDAO.listPlayers).toHaveBeenLastCalledWith('', 2);
		expect(onPlayersRefreshed).toHaveBeenCalledTimes(2);
		expect(onPlayersRefreshed).toHaveBeenLastCalledWith(expect.any(Array), {
			fromEventSwitch: true,
		});
		expect(eventBus.broadcast).toHaveBeenCalledWith(
			'players:updated',
			expect.objectContaining({ players: expect.any(Array) })
		);
		expect(eventBus.broadcast).toHaveBeenCalledWith('scores:updated', {
			eventId: 2,
			scores: [{ id: 77, score: 888888 }],
		});
		expect(eventBus.broadcast).toHaveBeenCalledWith('pb:updated', {
			eventId: 2,
			pendingPBs: [{ qual_score_id: 77 }],
		});
	});

	it('clamps grace cutoff to now when ending a running or paused wave early', async () => {
		const { registry, advanceMs, getNow } = createMocks(activeEvent);
		await registry.init();
		await registry.assignStation(1, { playerId: 1001 });
		await registry.startWave({ name: 'Wave 1', durationSec: 3600 });

		advanceMs(600 * 1000);
		const endTs = getNow();
		await registry.endWave({ mode: 'grace' });

		// Game started after early grace end must NOT record
		advanceMs(10 * 1000);
		const late = await registry.handleGameRecorded({
			user: { id: 1 },
			scoreId: 901,
			report: { score: 800000 },
			startTs: getNow(),
		});
		expect(late).toBeNull();

		// Game started before early grace end still records
		const ok = await registry.handleGameRecorded({
			user: { id: 1 },
			scoreId: 902,
			report: { score: 800000 },
			startTs: endTs - 1000,
		});
		expect(ok).not.toBeNull();
	});

	it('enforces wave.ends_at after station reset and preserves extension across stop/resume', async () => {
		const { registry, advanceMs, getNow } = createMocks(activeEvent);
		await registry.init();
		await registry.assignStation(1, { playerId: 1001 });
		await registry.startWave({ name: 'Wave 1', durationSec: 600 });

		// Unassigned station timer action is a no-op
		await registry.controlStationTimer(5, { action: 'extend', deltaSec: 300 });
		expect(registry.state.stations['5']).toBeUndefined();

		// Stop/resume keeps extended ends_at
		await registry.controlStationTimer(1, { action: 'extend', deltaSec: 300 });
		const extendedEndsAt = registry.state.stations['1'].ends_at;
		await registry.controlStationTimer(1, { action: 'stop' });
		advanceMs(10 * 1000);
		await registry.controlStationTimer(1, { action: 'resume' });
		expect(registry.state.stations['1'].ends_at).toBe(extendedEndsAt);

		// Reset clears personal timer, still bounded by wave.ends_at
		await registry.controlStationTimer(1, { action: 'reset' });
		advanceMs(700 * 1000);
		expect(registry.isStationEligibleToRecord(1, getNow())).toBe(false);
	});

	it('loads target event players when computing standings for an inactive event', async () => {
		const { registry, eventDAO } = createMocks(activeEvent);
		eventDAO.listPlayers = jest.fn(async (_q, eventId) =>
			eventId === 99
				? [
						{
							id: 2001,
							login: 'other',
							display_name: 'Other Event Player',
							country_code: 'JP',
							seed: 1,
						},
					]
				: [
						{
							id: 1001,
							login: 'alice',
							display_name: 'Alice',
							country_code: 'US',
							seed: null,
						},
					]
		);
		eventDAO.getEventById = jest.fn(async id => ({
			...activeEvent,
			id,
			status: 'paused',
		}));
		eventDAO.listQualScores = jest.fn(async eventId =>
			eventId === 99
				? [
						{
							id: 1,
							event_id: 99,
							on_behalf_of_user_id: 2001,
							display_name: 'Fallback',
							score: 1000000,
							status: 'valid',
							datetime: '2026-12-27T12:00:00Z',
						},
					]
				: []
		);
		await registry.init();

		const standings = await registry.getStandings(99, { force: true });
		expect(eventDAO.listPlayers).toHaveBeenCalledWith('', 99);
		expect(standings[0].display_name).toBe('Other Event Player');
		expect(standings[0].country_code).toBe('JP');
	});
});
