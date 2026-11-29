import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import addStackRabbitRecommendation from '../public/views/addStackRabbitRecommendation.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STACKRABBIT_DIR = path.resolve(__dirname, '../public/views/stackrabbit');

const SAMPLE_BOARD =
	'00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000010000000011000000001100000000110000001011110111101111111110111111111011111111101111111110';
const SAMPLE_SECOND_BOARD =
	'00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000010000000011001000001100100000110010001011111111101111111110111111111011111111101111111110';

function createStackRabbitWorker() {
	let context;
	const workerJsPath = path.join(STACKRABBIT_DIR, 'wasmRabbit-worker.js');
	const workerCode = fs.readFileSync(workerJsPath, 'utf8');

	const initPromise = new Promise(resolve => {
		const wasmJsPath = path.join(STACKRABBIT_DIR, 'wasmRabbit.js');
		context = {
			console,
			process,
			Buffer,
			URL,
			WebAssembly,
			TextDecoder,
			TextEncoder,
			setTimeout,
			clearTimeout,
			performance,
			require: createRequire(wasmJsPath),
			__dirname: STACKRABBIT_DIR,
			__filename: wasmJsPath,
			module: { exports: {} },
			postMessage: msg => {
				if (msg?.type === 'init') {
					resolve();
				}
			},
			importScripts: scriptRelPath => {
				const resolved = path.resolve(STACKRABBIT_DIR, scriptRelPath);
				const code = fs.readFileSync(resolved, 'utf8');
				vm.runInContext(code, context, { filename: resolved });
			},
		};
		context.self = context;
		context.globalThis = context;
	});

	vm.createContext(context);
	vm.runInContext(workerCode, context, { filename: workerJsPath });

	const rpc = (method, args) => {
		return new Promise((resolve, reject) => {
			const port = {
				postMessage: data => {
					if (data.error) {
						reject(new Error(data.error));
					} else {
						resolve(data.result);
					}
				},
			};
			context.self.onmessage({
				data: [method, args],
				ports: [port],
			});
		});
	};

	return { initPromise, rpc };
}

function assertValidMoveTriple(move) {
	expect(Array.isArray(move)).toBe(true);
	expect(move).toHaveLength(3);
	const [rot, xOffset, yOffset] = move;
	expect(Number.isInteger(rot)).toBe(true);
	expect(rot).toBeGreaterThanOrEqual(0);
	expect(rot).toBeLessThanOrEqual(3);
	expect(Number.isInteger(xOffset)).toBe(true);
	expect(xOffset).toBeGreaterThanOrEqual(-8);
	expect(xOffset).toBeLessThanOrEqual(8);
	expect(Number.isInteger(yOffset)).toBe(true);
	expect(yOffset).toBeGreaterThanOrEqual(0);
	expect(yOffset).toBeLessThanOrEqual(21);
}

describe('StackRabbit WASM worker integration', () => {
	let worker;

	beforeAll(async () => {
		worker = createStackRabbitWorker();
		await worker.initPromise;
	});

	it('tracks an up-to-date version.json manifest', () => {
		const versionPath = path.join(STACKRABBIT_DIR, 'version.json');
		expect(fs.existsSync(versionPath)).toBe(true);

		const version = JSON.parse(fs.readFileSync(versionPath, 'utf8'));
		expect(typeof version.repo).toBe('string');
		expect(version.repo.length).toBeGreaterThan(0);
		expect(typeof version.branch).toBe('string');
		expect(version.branch.length).toBeGreaterThan(0);
		expect(version.commit).toMatch(/^[0-9a-f]{40}$/i);
	});

	it('returns a valid placement from getMove on an empty board and renders via addStackRabbitRecommendation', async () => {
		const emptyBoard = '0'.repeat(200);
		const placement = await worker.rpc('getMove', {
			level: 18,
			lines: 0,
			inputFrameTimeline: 'X....',
			currentPiece: 'I',
			nextPiece: 'O',
			board: emptyBoard,
			playoutLength: 2,
		});

		assertValidMoveTriple(placement);

		const updatedField = addStackRabbitRecommendation(
			Array(200).fill(0),
			'I',
			placement,
			true
		);
		const placedCells = updatedField.filter(Boolean);
		expect(placedCells).toHaveLength(4);
	});

	it('supports getMove with no next box (nextPiece: null)', async () => {
		const placement = await worker.rpc('getMove', {
			level: 18,
			lines: 50,
			inputFrameTimeline: 'X....',
			currentPiece: 'T',
			nextPiece: null,
			board: SAMPLE_BOARD,
			playoutLength: 1,
		});

		expect(placement).toHaveLength(3);
		assertValidMoveTriple(placement);
	});

	it('returns valid getMove placements on a mid-game board at levels 19 and 29', async () => {
		for (const level of [19, 29]) {
			const placement = await worker.rpc('getMove', {
				level,
				lines: level === 19 ? 130 : 230,
				inputFrameTimeline: 'X..',
				currentPiece: 'I',
				nextPiece: 'I',
				board: SAMPLE_BOARD,
				playoutLength: 2,
			});

			expect(placement).toHaveLength(3);
			assertValidMoveTriple(placement);
		}
	});

	it('evaluates player moves with rateMove without mutating caller args', async () => {
		const args = {
			level: 18,
			lines: 50,
			inputFrameTimeline: 'X....',
			currentPiece: 'I',
			nextPiece: 'I',
			board: SAMPLE_BOARD,
			secondBoard: SAMPLE_SECOND_BOARD,
			playoutLength: 1,
		};

		const rating = await worker.rpc('rateMove', args);

		expect(args.board).toBe(SAMPLE_BOARD);
		expect(typeof rating.playerMoveNoAdjustment).toBe('number');
		expect(typeof rating.bestMoveNoAdjustment).toBe('number');
		expect(typeof rating.playerMoveAfterAdjustment).toBe('number');
		expect(typeof rating.bestMoveAfterAdjustment).toBe('number');
	});

	it('returns structured candidates from getTopMoves', async () => {
		const moves = await worker.rpc('getTopMoves', {
			level: 18,
			lines: 50,
			inputFrameTimeline: 'X....',
			currentPiece: 'I',
			nextPiece: 'I',
			board: SAMPLE_BOARD,
			playoutLength: 2,
		});

		expect(Array.isArray(moves)).toBe(true);
		expect(moves.length).toBeGreaterThan(0);
		expect(moves[0]).toHaveProperty('firstPlacement');
		expect(typeof moves[0].playoutScore).toBe('number');
	});

	it('returns both noNextBox and nextBox lists from getTopMovesHybrid', async () => {
		const hybrid = await worker.rpc('getTopMovesHybrid', {
			level: 18,
			lines: 50,
			inputFrameTimeline: 'X....',
			currentPiece: 'I',
			nextPiece: 'I',
			board: SAMPLE_BOARD,
			playoutLength: 2,
		});

		expect(Array.isArray(hybrid.noNextBox)).toBe(true);
		expect(Array.isArray(hybrid.nextBox)).toBe(true);
		expect(hybrid.noNextBox.length).toBeGreaterThan(0);
		expect(hybrid.nextBox.length).toBeGreaterThan(0);
	});

	it('returns a lock-position score map from getLockValueLookup', async () => {
		const lookup = await worker.rpc('getLockValueLookup', {
			level: 18,
			lines: 50,
			inputFrameTimeline: 'X....',
			currentPiece: 'I',
			nextPiece: 'I',
			board: SAMPLE_BOARD,
			playoutLength: 2,
		});

		const entries = Object.entries(lookup);
		expect(entries.length).toBeGreaterThan(0);
		for (const [key, score] of entries) {
			expect(key).toMatch(/^\d+\|-?\d+\|-?\d+$/);
			expect(typeof score).toBe('number');
		}
	});

	it('accepts explicit breadth, aggression, and DAS charge', async () => {
		const placement = await worker.rpc('getMove', {
			level: 18,
			lines: 50,
			inputFrameTimeline: 'X....',
			currentPiece: 'I',
			nextPiece: 'O',
			board: SAMPLE_BOARD,
			playoutLength: 2,
			pruningBreadth: 12,
			aggressionLevel: 'aggro',
			dasCharge: 16,
		});

		expect(placement).toHaveLength(3);
		assertValidMoveTriple(placement);
	});

	it('rejects invalid input with a descriptive Error message', async () => {
		await expect(
			worker.rpc('getMove', {
				level: 10,
				lines: 0,
				inputFrameTimeline: 'X....',
				currentPiece: 'I',
				nextPiece: 'O',
				board: '0'.repeat(200),
				playoutLength: 2,
			})
		).rejects.toThrow(/Error:/);
	});

	it('rejects rateMove when secondBoard is omitted', async () => {
		await expect(
			worker.rpc('rateMove', {
				level: 18,
				lines: 50,
				inputFrameTimeline: 'X....',
				currentPiece: 'I',
				nextPiece: 'I',
				board: SAMPLE_BOARD,
				playoutLength: 1,
			})
		).rejects.toThrow(/secondBoard/);
	});

	it('includes the player move in getTopMoves when secondBoard is provided', async () => {
		const moves = await worker.rpc('getTopMoves', {
			level: 18,
			lines: 50,
			inputFrameTimeline: 'X....',
			currentPiece: 'I',
			nextPiece: 'I',
			board: SAMPLE_BOARD,
			secondBoard: SAMPLE_SECOND_BOARD,
			playoutLength: 2,
		});

		expect(Array.isArray(moves)).toBe(true);
		expect(moves.some(move => move.isPlayerMove === true)).toBe(true);
	});
});
