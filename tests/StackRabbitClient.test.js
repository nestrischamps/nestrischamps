import StackRabbit, {
	DEFAULT_EXPECTIMAX_DEPTH,
	DEFAULT_POOL_SIZE,
	DEFAULT_RATE_MOVE_PROFILE,
	MAX_WORKERS_PER_PLAYER,
	STACKRABBIT_INPUT_TIMELINES,
	StackRabbitPool,
	buildMoveParams,
	encodeBoard,
	getDefaultPoolSize,
	getSharedPoolMaxWorkers,
	getSharedStackRabbit,
	inferInputSpeedFromLevels,
	inferReplayInputSpeed,
	isValidAggressionLevel,
	isValidExpectimaxDepth,
	isValidInputSpeed,
	normalizeStackRabbitLevel,
	normalizeStackRabbitLines,
	parseExpectimaxDepth,
	parseTimeBudgetMs,
	resetSharedStackRabbit,
	resolveInputConfig,
} from '../public/views/StackRabbit.js';

describe('StackRabbit client helpers', () => {
	it('validates input speeds and aggression levels', () => {
		expect(isValidInputSpeed('12')).toBe(true);
		expect(isValidInputSpeed('13_5')).toBe(true);
		expect(isValidInputSpeed('das')).toBe(true);
		expect(isValidInputSpeed('99')).toBe(false);
		expect(isValidInputSpeed(12)).toBe(false);

		expect(isValidAggressionLevel('safe')).toBe(true);
		expect(isValidAggressionLevel('aggro')).toBe(true);
		expect(isValidAggressionLevel('hyper')).toBe(true);
		expect(isValidAggressionLevel('normal')).toBe(false);
	});

	it('clamps levels below 18 while preserving 19, 29, and higher', () => {
		expect(normalizeStackRabbitLevel(0)).toBe(18);
		expect(normalizeStackRabbitLevel(15)).toBe(18);
		expect(normalizeStackRabbitLevel(18)).toBe(18);
		expect(normalizeStackRabbitLevel(19)).toBe(19);
		expect(normalizeStackRabbitLevel(29)).toBe(29);
		expect(normalizeStackRabbitLevel(35)).toBe(35);
	});

	it('maps out-of-window low-level-start lines onto the 18/19-start window while preserving lines % 10', () => {
		// Normal 18/19-start line counts stay untouched
		expect(normalizeStackRabbitLines(18, 130)).toBe(130);
		expect(normalizeStackRabbitLines(19, 0)).toBe(0);
		expect(normalizeStackRabbitLines(19, 139)).toBe(139);
		expect(normalizeStackRabbitLines(28, 225)).toBe(225);
		expect(normalizeStackRabbitLines(29, 285)).toBe(285);

		// Low-level starts hitting L23..L28 above the 18/19-start window preserve lines % 10
		expect(normalizeStackRabbitLines(23, 230)).toBe(170);
		expect(normalizeStackRabbitLines(23, 234)).toBe(174);
		expect(normalizeStackRabbitLines(27, 278)).toBe(218);
		expect(normalizeStackRabbitLines(28, 230)).toBe(220);
		expect(normalizeStackRabbitLines(28, 285)).toBe(225);

		// Level-locked L18 trainers above 230 lines
		expect(normalizeStackRabbitLines(18, 247)).toBe(127);

		const params = buildMoveParams({
			level: 28,
			lines: 285,
			currentPiece: 'I',
			nextPiece: 'O',
			field: Array(200).fill(0),
		});
		expect(params.level).toBe(28);
		expect(params.lines).toBe(225);
	});

	it('encodes board arrays as 0/1 strings', () => {
		const field = [0, 1, 2, 0, 3];
		expect(encodeBoard(field)).toBe('01101');
	});

	it('resolves numeric and DAS input configs', () => {
		expect(resolveInputConfig('15')).toEqual({
			inputFrameTimeline: STACKRABBIT_INPUT_TIMELINES[15],
			dasCharge: -1,
		});
		expect(resolveInputConfig('invalid')).toEqual({
			inputFrameTimeline: STACKRABBIT_INPUT_TIMELINES[12],
			dasCharge: -1,
		});
		expect(resolveInputConfig('das')).toEqual({
			inputFrameTimeline: STACKRABBIT_INPUT_TIMELINES[6],
			dasCharge: 16,
		});
		expect(resolveInputConfig('das', 11)).toEqual({
			inputFrameTimeline: STACKRABBIT_INPUT_TIMELINES[6],
			dasCharge: 11,
		});
		expect(resolveInputConfig('das', -1)).toEqual({
			inputFrameTimeline: STACKRABBIT_INPUT_TIMELINES[6],
			dasCharge: 16,
		});
	});

	it('infers replay input speed from killscreen progression unless overridden', () => {
		const makeGame = (startLevel, levels, fallbackLevel = startLevel) => ({
			data: { start_level: startLevel, level: fallbackLevel },
			pieces: levels.map(level => ({ frame: { raw: { level } } })),
		});

		const l38Game = makeGame(18, [18, 29, 30, 38]);
		expect(inferReplayInputSpeed(l38Game, '30')).toBe('30');
		expect(inferReplayInputSpeed(l38Game, 'das')).toBe('das');
		expect(inferReplayInputSpeed(l38Game, '12')).toBe('12');

		expect(inferReplayInputSpeed(l38Game, '99')).toBe('20');
		expect(inferReplayInputSpeed(l38Game, null)).toBe('20');

		expect(inferReplayInputSpeed(makeGame(18, [18, 28]))).toBe('12');
		expect(inferReplayInputSpeed(makeGame(18, [18, 29]))).toBe('12');
		expect(inferReplayInputSpeed(makeGame(18, [18, 29, 30]))).toBe('20');
		expect(inferReplayInputSpeed(makeGame(29, [29]))).toBe('20');

		expect(inferReplayInputSpeed(makeGame(18, [], 31))).toBe('20');
		expect(inferReplayInputSpeed(makeGame(18, [], 28))).toBe('12');
		expect(inferReplayInputSpeed(null)).toBe('12');
	});

	it('infers input speed directly from start and max levels', () => {
		expect(inferInputSpeedFromLevels(18, 35, '30')).toBe('30');
		expect(inferInputSpeedFromLevels(18, 35, 'das')).toBe('das');
		expect(inferInputSpeedFromLevels(18, 35, '99')).toBe('20');
		expect(inferInputSpeedFromLevels(18, 28)).toBe('12');
		expect(inferInputSpeedFromLevels(18, 29)).toBe('12');
		expect(inferInputSpeedFromLevels(18, 30)).toBe('20');
		expect(inferInputSpeedFromLevels(29, 29)).toBe('20');
		expect(inferInputSpeedFromLevels(null, undefined)).toBe('12');
	});

	it('validates and parses expectimaxDepth and timeBudgetMs', () => {
		expect(isValidExpectimaxDepth(0)).toBe(true);
		expect(isValidExpectimaxDepth(4)).toBe(true);
		expect(isValidExpectimaxDepth(5)).toBe(false);
		expect(isValidExpectimaxDepth(-1)).toBe(false);

		expect(parseExpectimaxDepth('0')).toBe(0);
		expect(parseExpectimaxDepth('3')).toBe(3);
		expect(parseExpectimaxDepth('5')).toBe(DEFAULT_EXPECTIMAX_DEPTH);
		expect(parseExpectimaxDepth(null)).toBe(DEFAULT_EXPECTIMAX_DEPTH);

		expect(parseTimeBudgetMs('160')).toBe(160);
		expect(parseTimeBudgetMs(100)).toBe(100);
		expect(parseTimeBudgetMs('0')).toBeNull();
		expect(parseTimeBudgetMs(0)).toBeNull();
		expect(parseTimeBudgetMs('600001')).toBeNull();
	});

	it('builds complete move and rateMove parameters', () => {
		const field = Array(200).fill(0);
		const secondField = Array(200).fill(0);
		secondField[199] = 1;

		const params = buildMoveParams({
			level: 29,
			lines: 230,
			currentPiece: 'I',
			nextPiece: null,
			field,
			secondField,
			inputSpeed: 'das',
			expectimaxDepth: 1,
			aggressionLevel: 'aggro',
			dasCharge: 14,
		});

		expect(params).toEqual({
			level: 29,
			lines: 230,
			currentPiece: 'I',
			nextPiece: null,
			board: '0'.repeat(200),
			secondBoard: '0'.repeat(199) + '1',
			expectimaxDepth: 1,
			aggressionLevel: 'aggro',
			inputFrameTimeline: STACKRABBIT_INPUT_TIMELINES[6],
			dasCharge: 14,
		});
	});

	it('defines the default rateMove profile and forwards optional tuning fields', () => {
		expect(DEFAULT_RATE_MOVE_PROFILE).toEqual({
			expectimaxDepth: 2,
		});

		const field = Array(200).fill(0);
		const secondField = Array(200).fill(0);
		secondField[199] = 1;

		const params = buildMoveParams({
			level: 18,
			lines: 0,
			currentPiece: 'T',
			nextPiece: 'I',
			field,
			secondField,
			...DEFAULT_RATE_MOVE_PROFILE,
			stageBreadths: [12, 8],
			timeBudgetMs: 100,
		});

		expect(params).toMatchObject({
			expectimaxDepth: 2,
			stageBreadths: [12, 8],
			timeBudgetMs: 100,
		});

		// timeBudgetMs is omitted when expectimaxDepth is 0
		const depth0 = buildMoveParams({
			level: 18,
			lines: 0,
			currentPiece: 'T',
			nextPiece: 'I',
			field,
			expectimaxDepth: 0,
			timeBudgetMs: 100,
		});
		expect(depth0.expectimaxDepth).toBe(0);
		expect(depth0).not.toHaveProperty('timeBudgetMs');
	});
});

describe('StackRabbit RPC client', () => {
	it('waits for worker init before dispatching RPC messages', async () => {
		const posted = [];
		const listeners = [];
		const mockWorker = {
			addEventListener: (type, fn) => {
				if (type === 'message') listeners.push(fn);
			},
			removeEventListener: (type, fn) => {
				const idx = listeners.indexOf(fn);
				if (idx >= 0) listeners.splice(idx, 1);
			},
			postMessage: (data, ports) => {
				posted.push(data);
				ports[0].postMessage({ result: { ok: data[0] } });
				ports[0].close();
			},
		};

		const client = new StackRabbit({ worker: mockWorker });
		const pending = client.rateMove({ test: 1 });

		// Not posted yet before init
		await Promise.resolve();
		expect(posted).toHaveLength(0);

		// Simulate init handshake
		listeners.slice().forEach(fn => fn({ data: { type: 'init' } }));

		const res = await pending;
		expect(res).toEqual({ ok: 'rateMove' });
		expect(posted).toEqual([['rateMove', { test: 1 }]]);
		expect(listeners).toHaveLength(0);
	});
});

describe('StackRabbitPool', () => {
	afterEach(() => {
		resetSharedStackRabbit();
	});

	function makeFakeClients() {
		const clients = [];
		const createClient = () => {
			const pending = [];
			let terminated = false;
			const client = {
				id: clients.length,
				calls: [],
				pending,
				get terminated() {
					return terminated;
				},
				rpc: (method, args) =>
					new Promise((resolve, reject) => {
						client.calls.push([method, args]);
						pending.push({ resolve, reject });
					}),
				terminate: () => {
					terminated = true;
				},
			};
			clients.push(client);
			return client;
		};
		return { clients, createClient };
	}

	it('resolves a positive default pool size with fallback constant 4', () => {
		expect(DEFAULT_POOL_SIZE).toBe(4);
		const poolSize = getDefaultPoolSize();
		expect(Number.isInteger(poolSize)).toBe(true);
		expect(poolSize).toBeGreaterThan(0);
	});

	it('pre-warms workers via ensureSize up to maxWorkers', () => {
		const { clients, createClient } = makeFakeClients();
		const pool = new StackRabbitPool({ maxWorkers: 4, createClient });

		pool.ensureSize(4);
		expect(pool.size).toBe(4);
		expect(clients).toHaveLength(4);

		pool.ensureSize(8);
		expect(pool.size).toBe(4);
		expect(clients).toHaveLength(4);
	});

	it('spawns lazily on contention and routes overflow to the least-busy worker', async () => {
		const { clients, createClient } = makeFakeClients();
		const pool = new StackRabbitPool({ maxWorkers: 3, createClient });

		const p0 = pool.rateMove({ idx: 0 });
		const p1 = pool.rateMove({ idx: 1 });
		const p2 = pool.getMove({ idx: 2 });
		expect(pool.size).toBe(3);

		// All 3 workers have 1 in-flight; free worker 1 first so a 4th RPC picks it
		clients[1].pending.shift().resolve('r1');
		await expect(p1).resolves.toBe('r1');

		const p3 = pool.rateMove({ idx: 3 });
		expect(clients[1].calls).toHaveLength(2);
		expect(pool.size).toBe(3);

		// When all are busy again (1 in-flight each), another RPC targets worker 0 (smallest inFlight tie)
		// Free worker 2 twice scenario: add p4 while all have 1 in-flight -> worker 0 gets it
		const p4 = pool.rateMove({ idx: 4 });
		expect(clients[0].calls).toHaveLength(2);

		// Next RPC sees worker 0 has 2 in-flight, workers 1 and 2 have 1 -> picks worker 1
		const p5 = pool.rateMove({ idx: 5 });
		expect(clients[1].calls).toHaveLength(3);

		clients[0].pending.shift().resolve('r0');
		clients[0].pending.shift().resolve('r4');
		clients[1].pending.shift().resolve('r3');
		clients[1].pending.shift().resolve('r5');
		clients[2].pending.shift().resolve('r2');

		await expect(Promise.all([p0, p2, p3, p4, p5])).resolves.toEqual([
			'r0',
			'r2',
			'r3',
			'r4',
			'r5',
		]);
	});

	it('releases in-flight slots when an RPC rejects and terminates all workers', async () => {
		const { clients, createClient } = makeFakeClients();
		const pool = new StackRabbitPool({ maxWorkers: 2, createClient });

		const failing = pool.rateMove({ idx: 0 });
		expect(pool.entries[0].inFlight).toBe(1);

		clients[0].pending.shift().reject(new Error('boom'));
		await expect(failing).rejects.toThrow('boom');
		expect(pool.entries[0].inFlight).toBe(0);

		// Idle worker 0 is reused instead of spawning a second worker
		const succeeding = pool.rateMove({ idx: 1 });
		expect(pool.size).toBe(1);
		clients[0].pending.shift().resolve('ok');
		await expect(succeeding).resolves.toBe('ok');

		pool.terminate();
		expect(clients[0].terminated).toBe(true);
		expect(pool.size).toBe(0);
	});

	it('caps shared pool max workers at min(cores, consumers * 2)', () => {
		expect(MAX_WORKERS_PER_PLAYER).toBe(2);
		expect(getSharedPoolMaxWorkers(1, 16)).toBe(2);
		expect(getSharedPoolMaxWorkers(2, 16)).toBe(4);
		expect(getSharedPoolMaxWorkers(2, 2)).toBe(2);
		expect(getSharedPoolMaxWorkers(4, 4)).toBe(4);
		expect(getSharedPoolMaxWorkers(1, 1)).toBe(1);
	});

	it('raises the burst cap on an existing pool via setMaxWorkers', () => {
		const { createClient } = makeFakeClients();
		const pool = new StackRabbitPool({ maxWorkers: 2, createClient });

		pool.ensureSize(4);
		expect(pool.size).toBe(2);

		pool.setMaxWorkers(4);
		pool.ensureSize(4);
		expect(pool.size).toBe(4);
	});

	it('pre-warms one worker per player and caps burst growth on the shared pool', async () => {
		const { clients, createClient } = makeFakeClients();
		const cores = getDefaultPoolSize();
		const p1Cap = Math.min(cores, 2);
		const p2Cap = Math.min(cores, 4);

		const pool = getSharedStackRabbit({ createClient });
		expect(pool.size).toBe(1);
		expect(pool.maxWorkers).toBe(p1Cap);

		const firstBurst = [];
		for (let i = 0; i < 6; i++) {
			firstBurst.push(pool.rateMove({ idx: i }));
		}
		expect(pool.size).toBe(p1Cap);

		const samePool = getSharedStackRabbit({ createClient });
		expect(samePool).toBe(pool);
		expect(pool.size).toBe(Math.min(2, p2Cap));
		expect(pool.maxWorkers).toBe(p2Cap);

		const secondBurst = [];
		for (let i = 6; i < 12; i++) {
			secondBurst.push(pool.rateMove({ idx: i }));
		}
		expect(pool.size).toBe(p2Cap);

		for (const client of clients) {
			while (client.pending.length > 0) {
				client.pending.shift().resolve('ok');
			}
		}
		await Promise.all([...firstBurst, ...secondBurst]);
	});
});
