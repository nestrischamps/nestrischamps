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
});
