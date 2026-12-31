export const STACKRABBIT_INPUT_TIMELINES = {
	'2': 'X.............................',
	'6': 'X.........',
	'7': 'X.......',
	'8': 'X......',
	'10': 'X.....',
	'11': 'X.....X....X....',
	'12': 'X....',
	'13': 'X....X...',
	'13_5': 'X....X...X...',
	'14': 'X....X...X...X...',
	'15': 'X...',
	'18': 'X..X..X...',
	'20': 'X..',
	'24': 'X.X..',
	'30': 'X.',
};

export const STACKRABBIT_AGGRESSION_LEVELS = ['safe', 'aggro', 'hyper'];

export const DEFAULT_EXPECTIMAX_DEPTH = 2;

export const DEFAULT_RATE_MOVE_PROFILE = Object.freeze({
	expectimaxDepth: DEFAULT_EXPECTIMAX_DEPTH,
});

export function isValidInputSpeed(value) {
	return (
		typeof value === 'string' &&
		(value === 'das' ||
			(/^\d+(_5)?$/.test(value) && value in STACKRABBIT_INPUT_TIMELINES))
	);
}

export function isValidAggressionLevel(value) {
	return STACKRABBIT_AGGRESSION_LEVELS.includes(value);
}

export function isValidExpectimaxDepth(value) {
	return Number.isInteger(value) && value >= 0 && value <= 4;
}

export function parseExpectimaxDepth(
	value,
	fallback = DEFAULT_EXPECTIMAX_DEPTH
) {
	if (typeof value === 'number') {
		return isValidExpectimaxDepth(value) ? value : fallback;
	}
	if (typeof value === 'string' && /^[0-4]$/.test(value)) {
		return parseInt(value, 10);
	}
	return fallback;
}

export function parseTimeBudgetMs(value) {
	if (typeof value === 'number') {
		return Number.isInteger(value) && value >= 1 && value <= 600000
			? value
			: null;
	}
	if (typeof value === 'string' && /^[1-9]\d{0,5}$/.test(value)) {
		const parsed = parseInt(value, 10);
		return parsed <= 600000 ? parsed : null;
	}
	return null;
}

export function normalizeStackRabbitLevel(level) {
	// StackRabbit C++ only supports starts at 18, 19, and 29+
	return level <= 18 ? 18 : level;
}

export function normalizeStackRabbitLines(level, lines) {
	// StackRabbit treats any state with lines >= 230 under lineoutAt29 as past
	// the L29 transition (returning constant {S=1, A=0}). Low-level starts reach
	// 230 lines as early as L23, so map out-of-window L19..L28 line counts onto
	// the 18/19-start window while preserving exact lines % 10 cadence.
	if (!Number.isInteger(lines) || lines < 0) return lines;
	if (level >= 19 && level <= 28) {
		const baseLines = (level - 6) * 10;
		if (lines >= baseLines + 10) {
			return baseLines + (lines % 10);
		}
	} else if (level === 18 && lines >= 230) {
		return 120 + (lines % 10);
	}
	return lines;
}

export function encodeBoard(field) {
	return Array.from(field, cell => (cell ? 1 : 0)).join('');
}

export function resolveInputConfig(inputSpeed, dasCharge = -1) {
	if (inputSpeed === 'das') {
		const resolvedDas =
			Number.isInteger(dasCharge) && dasCharge >= 0 && dasCharge <= 16
				? dasCharge
				: 16;
		return {
			inputFrameTimeline: STACKRABBIT_INPUT_TIMELINES[6],
			dasCharge: resolvedDas,
		};
	}

	const key = isValidInputSpeed(inputSpeed) ? inputSpeed : '12';
	return {
		inputFrameTimeline: STACKRABBIT_INPUT_TIMELINES[key],
		dasCharge: -1,
	};
}

export function inferInputSpeedFromLevels(
	startLevel = 0,
	maxLevel = 0,
	explicitSpeed = null
) {
	if (isValidInputSpeed(explicitSpeed)) return explicitSpeed;

	const start = Number(startLevel) || 0;
	const max = Number(maxLevel) || 0;
	return start >= 29 || max >= 30 ? '20' : '12';
}

export function inferReplayInputSpeed(game, explicitSpeed = null) {
	if (isValidInputSpeed(explicitSpeed)) return explicitSpeed;

	const startLevel = game?.data?.start_level ?? 0;
	const pieces = game?.pieces;
	const maxLevel =
		Array.isArray(pieces) && pieces.length > 0
			? pieces.reduce(
					(max, piece) => Math.max(max, piece?.frame?.raw?.level ?? 0),
					0
				)
			: (game?.data?.level ?? 0);

	return inferInputSpeedFromLevels(startLevel, maxLevel, explicitSpeed);
}

export function buildMoveParams({
	level,
	lines,
	currentPiece,
	nextPiece,
	field,
	secondField = null,
	inputSpeed = '12',
	expectimaxDepth = DEFAULT_EXPECTIMAX_DEPTH,
	stageBreadths,
	timeBudgetMs,
	reactionTime,
	aggressionLevel = 'safe',
	dasCharge = -1,
}) {
	const resolvedLevel = normalizeStackRabbitLevel(level);
	const resolvedDepth = parseExpectimaxDepth(
		expectimaxDepth,
		DEFAULT_EXPECTIMAX_DEPTH
	);
	const params = {
		level: resolvedLevel,
		lines: normalizeStackRabbitLines(resolvedLevel, lines),
		currentPiece,
		nextPiece: nextPiece ?? null,
		board: encodeBoard(field),
		expectimaxDepth: resolvedDepth,
		aggressionLevel: isValidAggressionLevel(aggressionLevel)
			? aggressionLevel
			: 'safe',
		...resolveInputConfig(inputSpeed, dasCharge),
	};

	if (secondField) {
		params.secondBoard = encodeBoard(secondField);
	}
	if (stageBreadths !== undefined && stageBreadths !== null) {
		params.stageBreadths = stageBreadths;
	}
	if (
		resolvedDepth >= 1 &&
		timeBudgetMs !== undefined &&
		timeBudgetMs !== null
	) {
		const parsedBudget = parseTimeBudgetMs(timeBudgetMs);
		if (parsedBudget !== null) {
			params.timeBudgetMs = parsedBudget;
		}
	}
	if (reactionTime !== undefined && reactionTime !== null) {
		params.reactionTime = reactionTime;
	}

	return params;
}

export default class StackRabbit {
	constructor({
		workerUrl = '/views/stackrabbit/wasmRabbit-worker.js',
		worker = null,
	} = {}) {
		this.worker = worker || new Worker(workerUrl);
		this.ready = new Promise(resolve => {
			const handleMessage = event => {
				if (event?.data?.type !== 'init') return;

				if (typeof this.worker.removeEventListener === 'function') {
					this.worker.removeEventListener('message', handleMessage);
				} else if (this.worker.onmessage === handleMessage) {
					this.worker.onmessage = null;
				}
				resolve();
			};

			if (typeof this.worker.addEventListener === 'function') {
				this.worker.addEventListener('message', handleMessage);
			} else {
				this.worker.onmessage = handleMessage;
			}
		});
	}

	async rpc(method, args) {
		// Worker drops RPCs sent before WASM runtime initialization completes
		await this.ready;

		return new Promise((resolve, reject) => {
			const channel = new MessageChannel();
			channel.port1.onmessage = ({ data }) => {
				channel.port1.close();
				if (data.error) {
					reject(new Error(data.error));
				} else {
					resolve(data.result);
				}
			};
			this.worker.postMessage([method, args], [channel.port2]);
		});
	}

	getLockValueLookup(params) {
		return this.rpc('getLockValueLookup', params);
	}

	getMove(params) {
		return this.rpc('getMove', params);
	}

	rateMove(params) {
		return this.rpc('rateMove', params);
	}

	getTopMoves(params) {
		return this.rpc('getTopMoves', params);
	}

	getTopMovesHybrid(params) {
		return this.rpc('getTopMovesHybrid', params);
	}

	precomputeJson(params) {
		return this.rpc('precomputeJson', params);
	}

	bfsMoveSearch(params) {
		return this.rpc('bfsMoveSearch', params);
	}

	terminate() {
		this.worker.terminate?.();
	}
}

export const DEFAULT_POOL_SIZE = 4;
export const MAX_WORKERS_PER_PLAYER = 2;

export function getDefaultPoolSize() {
	const cores = globalThis.navigator?.hardwareConcurrency;
	return Number.isInteger(cores) && cores > 0 ? cores : DEFAULT_POOL_SIZE;
}

export function getSharedPoolMaxWorkers(
	consumers,
	maxCores = getDefaultPoolSize()
) {
	const coreCap = Math.max(
		1,
		Number.isInteger(maxCores) ? maxCores : DEFAULT_POOL_SIZE
	);
	const consumerCap = Math.max(1, consumers) * MAX_WORKERS_PER_PLAYER;
	return Math.min(coreCap, consumerCap);
}

// Trade extra WASM memory for multi-core throughput: multi-player views and
// sped-up replays fall behind when all RPCs serialize through a single worker.
export class StackRabbitPool {
	constructor({
		maxWorkers = getDefaultPoolSize(),
		workerUrl,
		createClient = null,
	} = {}) {
		this.setMaxWorkers(maxWorkers);
		this.createClient = createClient || (() => new StackRabbit({ workerUrl }));
		this.entries = [];
	}

	setMaxWorkers(maxWorkers) {
		this.maxWorkers = Math.max(
			1,
			Number.isInteger(maxWorkers) ? maxWorkers : DEFAULT_POOL_SIZE
		);
	}

	get size() {
		return this.entries.length;
	}

	_spawn() {
		const entry = {
			client: this.createClient(),
			inFlight: 0,
		};
		this.entries.push(entry);
		return entry;
	}

	ensureSize(count) {
		const target = Math.min(Math.max(0, count), this.maxWorkers);
		while (this.entries.length < target) {
			this._spawn();
		}
	}

	_acquireEntry() {
		const idle = this.entries.find(entry => entry.inFlight === 0);
		if (idle) return idle;

		if (this.entries.length < this.maxWorkers) {
			return this._spawn();
		}

		let best = this.entries[0];
		for (let i = 1; i < this.entries.length; i++) {
			if (this.entries[i].inFlight < best.inFlight) {
				best = this.entries[i];
			}
		}
		return best;
	}

	async rpc(method, args) {
		const entry = this._acquireEntry();
		entry.inFlight++;
		try {
			return await entry.client.rpc(method, args);
		} finally {
			entry.inFlight--;
		}
	}

	getLockValueLookup(params) {
		return this.rpc('getLockValueLookup', params);
	}

	getMove(params) {
		return this.rpc('getMove', params);
	}

	rateMove(params) {
		return this.rpc('rateMove', params);
	}

	getTopMoves(params) {
		return this.rpc('getTopMoves', params);
	}

	getTopMovesHybrid(params) {
		return this.rpc('getTopMovesHybrid', params);
	}

	precomputeJson(params) {
		return this.rpc('precomputeJson', params);
	}

	bfsMoveSearch(params) {
		return this.rpc('bfsMoveSearch', params);
	}

	terminate() {
		this.entries.forEach(entry => entry.client.terminate());
		this.entries = [];
	}
}

let sharedPool = null;
let sharedConsumers = 0;

export function getSharedStackRabbit({ createClient } = {}) {
	sharedConsumers++;
	const maxWorkers = getSharedPoolMaxWorkers(sharedConsumers);
	if (!sharedPool) {
		sharedPool = new StackRabbitPool({ maxWorkers, createClient });
	} else {
		sharedPool.setMaxWorkers(maxWorkers);
	}
	sharedPool.ensureSize(sharedConsumers);
	return sharedPool;
}

export function resetSharedStackRabbit() {
	if (sharedPool) {
		sharedPool.terminate();
		sharedPool = null;
	}
	sharedConsumers = 0;
}
