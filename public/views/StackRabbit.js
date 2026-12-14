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

export function normalizeStackRabbitLevel(level) {
	// StackRabbit C++ only supports starts at 18, 19, and 29+
	return level <= 18 ? 18 : level;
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

export function buildMoveParams({
	level,
	lines,
	currentPiece,
	nextPiece,
	field,
	secondField = null,
	inputSpeed = '12',
	playoutLength = 2,
	aggressionLevel = 'safe',
	dasCharge = -1,
}) {
	const params = {
		level: normalizeStackRabbitLevel(level),
		lines,
		currentPiece,
		nextPiece: nextPiece ?? null,
		board: encodeBoard(field),
		playoutLength,
		aggressionLevel: isValidAggressionLevel(aggressionLevel)
			? aggressionLevel
			: 'safe',
		...resolveInputConfig(inputSpeed, dasCharge),
	};

	if (secondField) {
		params.secondBoard = encodeBoard(secondField);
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

	getMove(params) {
		return this.rpc('getMove', params);
	}

	rateMove(params) {
		return this.rpc('rateMove', params);
	}

	getTopMoves(params) {
		return this.rpc('getTopMoves', params);
	}

	terminate() {
		this.worker.terminate?.();
	}
}

let sharedClient = null;

export function getSharedStackRabbit() {
	if (!sharedClient) {
		sharedClient = new StackRabbit();
	}
	return sharedClient;
}
