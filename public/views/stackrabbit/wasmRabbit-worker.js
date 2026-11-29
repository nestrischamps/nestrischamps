var Module = {
	initialized: false,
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

function getStackRabbitArgString(args) {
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

	// Optional second board (player's resulting board), e.g. for rateMove or
	// getTopMoves to include the player's move even if outside the top N.
	const boardPrefix = args.secondBoard
		? args.board + DELIM + args.secondBoard
		: args.board;

	const fieldsToJoin = [
		boardPrefix,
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
		return parseResult(Module.getTopMoves(getStackRabbitArgString(args)));
	},
	getTopMovesHybrid: args => {
		return parseResult(Module.getTopMovesHybrid(getStackRabbitArgString(args)));
	},
	rateMove: args => {
		return parseResult(Module.rateMove(getStackRabbitArgString(args)));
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

importScripts('./wasmRabbit.js');
