const WASM_RABBIT_VERSION = 'c837ca6';

var Module = {
	initialized: false,
	locateFile: (path, scriptDirectory) => {
		const fullPath = scriptDirectory + path;
		if (
			scriptDirectory.startsWith('http://') ||
			scriptDirectory.startsWith('https://')
		) {
			return `${fullPath}?v=${WASM_RABBIT_VERSION}`;
		}
		return fullPath;
	},
	onRuntimeInitialized: () => {
		console.log('onRuntimeInitialized');
		Module.initialized = true;
		workerInit();
	},
};

const SR_PIECES_INDEXES = {
	I: 0,
	O: 1,
	L: 2,
	J: 3,
	T: 4,
	S: 5,
	Z: 6,
};

const DELIM = '|';

function getStackRabbitArgString(
	args,
	includeSecondBoard = false,
	includeRateOptions = false
) {
	// Make playouts exhaustive for small lengths
	const playoutCount =
		args.playoutLength <= 3
			? Math.pow(7, args.playoutLength)
			: args.playoutCount;
	const currentPieceIndex = SR_PIECES_INDEXES[args.currentPiece];
	// eslint-disable-next-line no-prototype-builtins -- Safe here as SR_PIECES_INDEXES is a local constant literal
	const nextPieceIndex = SR_PIECES_INDEXES.hasOwnProperty(args.nextPiece)
		? SR_PIECES_INDEXES[args.nextPiece]
		: -1;

	const fieldsToJoin = [
		args.board,
		...(includeSecondBoard && args.secondBoard ? [args.secondBoard] : []),
		args.level,
		args.lines,
		currentPieceIndex,
		nextPieceIndex,
		args.inputFrameTimeline,
		playoutCount,
		args.playoutLength,
		args.pruningBreadth ?? 12,
		args.aggressionLevel ?? 'safe',
		args.dasCharge ?? -1,
	];

	if (
		includeRateOptions &&
		(args.skipNnb !== undefined || args.playerSiblingBreadth !== undefined)
	) {
		fieldsToJoin.push(args.skipNnb ? 1 : 0);
		fieldsToJoin.push(args.playerSiblingBreadth ?? -1);
	}

	return fieldsToJoin.join(DELIM) + DELIM; // The C++ parsing requires an extra delimiter at the end.
}

function parseResult(rawRes) {
	if (typeof rawRes === 'string' && rawRes.startsWith('Error:')) {
		throw new Error(rawRes);
	}
	return JSON.parse(rawRes);
}

// supported methods
const API = {
	getLockValueLookup: args => {
		return parseResult(
			Module.getLockValueLookup(getStackRabbitArgString(args))
		);
	},
	getMove: args => {
		return parseResult(Module.getMove(getStackRabbitArgString(args)));
	},
	getTopMoves: args => {
		return parseResult(Module.getTopMoves(getStackRabbitArgString(args, true)));
	},
	getTopMovesHybrid: args => {
		return parseResult(
			Module.getTopMovesHybrid(getStackRabbitArgString(args, true))
		);
	},
	rateMove: args => {
		if (!args.secondBoard) {
			throw new Error('rateMove requires secondBoard');
		}
		return parseResult(
			Module.rateMove(getStackRabbitArgString(args, true, true))
		);
	},
};

function handle_message(e) {
	const reply_channel = e.ports[0];

	try {
		const [method, ...args] = e.data;
		const result = API[method].apply(API, args);
		reply_channel.postMessage({ result });
	} catch (err) {
		console.error(err);
		reply_channel.postMessage({ error: err.message });
	}
}

self.onmessage = () => {
	console.log('Worker not initialized');
};

function workerInit() {
	console.log('workerInit');
	postMessage({ type: 'init' });
	self.onmessage = handle_message;
}

importScripts(`./wasmRabbit.js?v=${WASM_RABBIT_VERSION}`);
