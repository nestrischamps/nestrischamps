import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

import express from 'express';

import { createWasmStaticMiddleware } from '../modules/wasm_static.js';
import addStackRabbitRecommendation from '../public/views/addStackRabbitRecommendation.js';
import BaseGame from '../public/views/BaseGame.js';
import BinaryFrame from '../public/js/BinaryFrame.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STACKRABBIT_DIR = path.resolve(__dirname, '../public/views/stackrabbit');

const SAMPLE_BOARD =
	'00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000010000000011000000001100000000110000001011110111101111111110111111111011111111101111111110';
const SAMPLE_SECOND_BOARD =
	'00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000010000000011001000001100100000110010001011111111101111111110111111111011111111101111111110';

function createStackRabbitWorker() {
	let context;
	const importedScripts = [];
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
				importedScripts.push(scriptRelPath);
				const [cleanPath] = scriptRelPath.split('?');
				const resolved = path.resolve(STACKRABBIT_DIR, cleanPath);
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

	return { initPromise, rpc, context, importedScripts };
}

function httpGetRaw(baseUrl, urlPath, headers = {}) {
	return new Promise((resolve, reject) => {
		const url = new URL(urlPath, baseUrl);
		const req = http.request(url, { method: 'GET', headers }, res => {
			const chunks = [];
			res.on('data', chunk => chunks.push(chunk));
			res.on('end', () => {
				resolve({
					status: res.statusCode,
					headers: res.headers,
					body: Buffer.concat(chunks),
				});
			});
		});
		req.on('error', reject);
		req.end();
	});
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
			expectimaxDepth: 2,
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

	it('supports getMove at expectimaxDepth 0 and with no next box (nextPiece: null)', async () => {
		const placement = await worker.rpc('getMove', {
			level: 18,
			lines: 50,
			inputFrameTimeline: 'X....',
			currentPiece: 'T',
			nextPiece: null,
			board: SAMPLE_BOARD,
			expectimaxDepth: 0,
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
				expectimaxDepth: 2,
			});

			expect(placement).toHaveLength(3);
			assertValidMoveTriple(placement);
		}
	});

	it('evaluates player moves with rateMove in leafValue_1 Teq mode without mutating caller args', async () => {
		const args = {
			level: 18,
			lines: 50,
			inputFrameTimeline: 'X....',
			currentPiece: 'I',
			nextPiece: 'I',
			board: SAMPLE_BOARD,
			secondBoard: SAMPLE_SECOND_BOARD,
			expectimaxDepth: 2,
		};

		const rating = await worker.rpc('rateMove', args);

		expect(args.board).toBe(SAMPLE_BOARD);
		expect(typeof rating.playerMoveNoAdjustment).toBe('number');
		expect(typeof rating.bestMoveNoAdjustment).toBe('number');
		expect(typeof rating.playerSurvivalNoAdjustment).toBe('number');
		expect(typeof rating.bestSurvivalNoAdjustment).toBe('number');
		expect(typeof rating.playerAdvantageNoAdjustment).toBe('number');
		expect(typeof rating.bestAdvantageNoAdjustment).toBe('number');
		expect(typeof rating.playerMoveAfterAdjustment).toBe('number');
		expect(typeof rating.bestMoveAfterAdjustment).toBe('number');
		expect(typeof rating.bestMoveReachableAfterAdjustment).toBe('number');
		expect(Number.isFinite(rating.bestMoveReachableAfterAdjustment)).toBe(true);
		expect(rating.bestMoveReachableAfterAdjustment).toBeLessThanOrEqual(
			rating.bestMoveAfterAdjustment + 1e-3
		);
		expect(typeof rating.playerSurvivalAfterAdjustment).toBe('number');
		expect(typeof rating.bestSurvivalAfterAdjustment).toBe('number');
		expect(typeof rating.playerAdvantageAfterAdjustment).toBe('number');
		expect(typeof rating.bestAdvantageAfterAdjustment).toBe('number');
	});

	it('supports rateMove with no next box (nextPiece: null) and omits AfterAdjustment keys', async () => {
		const rating = await worker.rpc('rateMove', {
			level: 18,
			lines: 50,
			inputFrameTimeline: 'X....',
			currentPiece: 'I',
			nextPiece: null,
			board: SAMPLE_BOARD,
			secondBoard: SAMPLE_SECOND_BOARD,
			expectimaxDepth: 2,
		});

		expect(typeof rating.playerMoveNoAdjustment).toBe('number');
		expect(typeof rating.bestMoveNoAdjustment).toBe('number');
		expect(typeof rating.playerSurvivalNoAdjustment).toBe('number');
		expect(typeof rating.playerAdvantageNoAdjustment).toBe('number');
		expect(rating).not.toHaveProperty('playerMoveAfterAdjustment');
		expect(rating).not.toHaveProperty('bestMoveAfterAdjustment');
	});

	it('falls back to legacy LINEOUT ratings on L29 10 Hz and skips them in BaseGame accuracy', async () => {
		const emptyBoard = '0'.repeat(200);
		const secondBoard = '0'.repeat(190) + '0001111000';
		const rating = await worker.rpc('rateMove', {
			level: 29,
			lines: 230,
			inputFrameTimeline: 'X.....',
			currentPiece: 'I',
			nextPiece: 'O',
			board: emptyBoard,
			secondBoard,
			expectimaxDepth: 2,
		});

		expect(typeof rating.playerMoveNoAdjustment).toBe('number');
		expect(typeof rating.bestMoveNoAdjustment).toBe('number');
		expect(typeof rating.playerMoveAfterAdjustment).toBe('number');
		expect(typeof rating.bestMoveAfterAdjustment).toBe('number');
		expect(rating).not.toHaveProperty('playerSurvivalNoAdjustment');
		expect(rating).not.toHaveProperty('playerAdvantageNoAdjustment');

		const game = new BaseGame({ seekableFrames: true });
		game.setFrame({
			gameid: 1,
			ctime: 1000,
			game_type: BinaryFrame.GAME_TYPE.DAS_TRAINER,
			level: 29,
			lines: 230,
			score: 500000,
			cur_piece: 'I',
			preview: 'O',
			field: emptyBoard.split('').map(Number),
		});
		game.setFrame({
			gameid: 1,
			ctime: 1500,
			game_type: BinaryFrame.GAME_TYPE.DAS_TRAINER,
			level: 29,
			lines: 230,
			score: 500000,
			cur_piece: 'O',
			preview: 'T',
			field: secondBoard.split('').map(Number),
		});

		expect(game.recordMoveRating(0, rating)).toBeNull();
		expect(game.getAccuracy().count).toBe(0);
	});

	it('returns structured candidates with survivalChance and advantageTeq from getTopMoves', async () => {
		const moves = await worker.rpc('getTopMoves', {
			level: 18,
			lines: 50,
			inputFrameTimeline: 'X....',
			currentPiece: 'I',
			nextPiece: 'I',
			board: SAMPLE_BOARD,
			expectimaxDepth: 2,
			stageBreadths: [12, 8],
		});

		expect(Array.isArray(moves)).toBe(true);
		expect(moves.length).toBeGreaterThan(0);
		expect(moves[0]).toHaveProperty('firstPlacement');
		expect(typeof moves[0].playoutScore).toBe('number');
		expect(typeof moves[0].survivalChance).toBe('number');
		expect(typeof moves[0].advantageTeq).toBe('number');
	});

	it('returns both noNextBox and nextBox lists from getTopMovesHybrid', async () => {
		const hybrid = await worker.rpc('getTopMovesHybrid', {
			level: 18,
			lines: 50,
			inputFrameTimeline: 'X....',
			currentPiece: 'I',
			nextPiece: 'I',
			board: SAMPLE_BOARD,
			expectimaxDepth: 2,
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
			expectimaxDepth: 2,
		});

		const entries = Object.entries(lookup);
		expect(entries.length).toBeGreaterThan(0);
		for (const [key, score] of entries) {
			expect(key).toMatch(/^\d+\|-?\d+\|-?\d+$/);
			expect(typeof score).toBe('number');
		}
	});

	it('supports precomputeJson and bfsMoveSearch through the worker', async () => {
		const precompute = await worker.rpc('precomputeJson', {
			level: 19,
			lines: 130,
			inputFrameTimeline: 'X.........',
			currentPiece: 'I',
			nextPiece: null,
			board: SAMPLE_BOARD,
			expectimaxDepth: 0,
			dasCharge: 16,
			reactionTime: 18,
		});

		expect(precompute.useTeqUnits).toBe(true);
		expect(Array.isArray(precompute.phantoms)).toBe(true);
		expect(precompute.phantoms.length).toBeGreaterThan(0);

		const bfs = await worker.rpc('bfsMoveSearch', {
			board: SAMPLE_BOARD,
			level: 18,
			currentPiece: 'T',
			dpadCooldown: 5,
			rotCooldown: 5,
			returnInputSequences: false,
		});

		const bfsEntries = Object.entries(bfs);
		expect(bfsEntries.length).toBeGreaterThan(0);
		for (const [key, seq] of bfsEntries) {
			expect(key).toMatch(/^\d+\|-?\d+\|-?\d+$/);
			expect(seq).toBeNull();
		}
	});

	it('accepts explicit stageBreadths, timeBudgetMs, aggression, and DAS charge', async () => {
		const placement = await worker.rpc('getMove', {
			level: 18,
			lines: 50,
			inputFrameTimeline: 'X....',
			currentPiece: 'I',
			nextPiece: 'O',
			board: SAMPLE_BOARD,
			expectimaxDepth: 2,
			stageBreadths: [12, 4],
			timeBudgetMs: 100,
			aggressionLevel: 'aggro',
			dasCharge: 16,
		});

		expect(placement).toHaveLength(3);
		assertValidMoveTriple(placement);
	});

	it('rejects retired legacy search parameters with an Error message', async () => {
		for (const legacyArg of [
			{ playoutLength: 2 },
			{ playoutCount: 49 },
			{ pruningBreadth: 12 },
		]) {
			await expect(
				worker.rpc('getMove', {
					level: 18,
					lines: 0,
					inputFrameTimeline: 'X....',
					currentPiece: 'I',
					nextPiece: 'O',
					board: '0'.repeat(200),
					...legacyArg,
				})
			).rejects.toThrow(/Error:.*retired/);
		}
	});

	it('rejects invalid input and timeBudgetMs=0 with a descriptive Error message', async () => {
		await expect(
			worker.rpc('getMove', {
				level: 10,
				lines: 0,
				inputFrameTimeline: 'X....',
				currentPiece: 'I',
				nextPiece: 'O',
				board: '0'.repeat(200),
				expectimaxDepth: 2,
			})
		).rejects.toThrow(/Error:/);

		await expect(
			worker.rpc('getMove', {
				level: 18,
				lines: 0,
				inputFrameTimeline: 'X....',
				currentPiece: 'I',
				nextPiece: 'O',
				board: '0'.repeat(200),
				expectimaxDepth: 2,
				timeBudgetMs: 0,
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
				expectimaxDepth: 1,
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
			expectimaxDepth: 2,
		});

		expect(Array.isArray(moves)).toBe(true);
		expect(moves.some(move => move.isPlayerMove === true)).toBe(true);
	});

	it('feeds WASM rateMove results into BaseGame.recordMoveRating cleanly', async () => {
		const field1 = SAMPLE_BOARD.split('').map(Number);
		const field2 = SAMPLE_SECOND_BOARD.split('').map(Number);

		const game = new BaseGame({ seekableFrames: true });
		game.setFrame({
			gameid: 1,
			ctime: 1000,
			game_type: BinaryFrame.GAME_TYPE.DAS_TRAINER,
			level: 18,
			lines: 50,
			score: 100000,
			cur_piece: 'I',
			preview: 'I',
			field: field1,
		});
		game.setFrame({
			gameid: 1,
			ctime: 1500,
			game_type: BinaryFrame.GAME_TYPE.DAS_TRAINER,
			level: 18,
			lines: 50,
			score: 100000,
			cur_piece: 'I',
			preview: 'T',
			field: field2,
		});

		const rating = await worker.rpc('rateMove', {
			level: 18,
			lines: 50,
			inputFrameTimeline: 'X....',
			currentPiece: 'I',
			nextPiece: 'I',
			board: SAMPLE_BOARD,
			secondBoard: SAMPLE_SECOND_BOARD,
			expectimaxDepth: 2,
		});

		const evt = game.recordMoveRating(0, rating);
		expect(evt).not.toBeNull();
		expect(evt.rating.score).toBeGreaterThan(0);
		expect(evt.rating.score).toBeLessThanOrEqual(1);
		expect(game.data.accuracy.overall).toBeCloseTo(evt.rating.score, 6);
	});

	it('wires WASM_RABBIT_VERSION into importScripts and locateFile', () => {
		const version = JSON.parse(
			fs.readFileSync(path.join(STACKRABBIT_DIR, 'version.json'), 'utf8')
		);
		const shortVer = version.commit.slice(0, 7);

		expect(worker.importedScripts).toEqual([`./wasmRabbit.js?v=${shortVer}`]);

		expect(
			worker.context.Module.locateFile(
				'wasmRabbit.wasm',
				'https://nestrischamps.io/views/stackrabbit/'
			)
		).toBe(
			`https://nestrischamps.io/views/stackrabbit/wasmRabbit.wasm?v=${shortVer}`
		);
		expect(
			worker.context.Module.locateFile('wasmRabbit.wasm', `${STACKRABBIT_DIR}/`)
		).toBe(`${STACKRABBIT_DIR}/wasmRabbit.wasm`);
	});

	it('ships .br and .gz pre-compressed WASM assets matching wasmRabbit.wasm', () => {
		const raw = fs.readFileSync(path.join(STACKRABBIT_DIR, 'wasmRabbit.wasm'));
		const brPath = path.join(STACKRABBIT_DIR, 'wasmRabbit.wasm.br');
		const gzPath = path.join(STACKRABBIT_DIR, 'wasmRabbit.wasm.gz');

		expect(fs.existsSync(brPath)).toBe(true);
		expect(fs.existsSync(gzPath)).toBe(true);

		const brDecompressed = zlib.brotliDecompressSync(fs.readFileSync(brPath));
		const gzDecompressed = zlib.gunzipSync(fs.readFileSync(gzPath));

		expect(brDecompressed.equals(raw)).toBe(true);
		expect(gzDecompressed.equals(raw)).toBe(true);
	});
});

describe('StackRabbit pre-compressed HTTP static middleware', () => {
	let server;
	let baseUrl;
	let shortVer;

	beforeAll(async () => {
		const version = JSON.parse(
			fs.readFileSync(path.join(STACKRABBIT_DIR, 'version.json'), 'utf8')
		);
		shortVer = version.commit.slice(0, 7);

		const app = express();
		app.use(createWasmStaticMiddleware());
		app.use(express.static('public'));

		await new Promise(resolve => {
			server = app.listen(0, '127.0.0.1', () => {
				const { port } = server.address();
				baseUrl = `http://127.0.0.1:${port}`;
				resolve();
			});
		});
	});

	afterAll(async () => {
		if (server) {
			await new Promise(resolve => server.close(resolve));
		}
	});

	it('serves brotli-compressed .wasm with 1-year immutable Cache-Control when ?v= is present', async () => {
		const expectedBr = fs.readFileSync(
			path.join(STACKRABBIT_DIR, 'wasmRabbit.wasm.br')
		);
		const res = await httpGetRaw(
			baseUrl,
			`/views/stackrabbit/wasmRabbit.wasm?v=${shortVer}`,
			{ 'Accept-Encoding': 'br, gzip' }
		);

		expect(res.status).toBe(200);
		expect(res.headers['content-encoding']).toBe('br');
		expect(res.headers['content-type']).toBe('application/wasm');
		expect(res.headers['vary']).toBe('Accept-Encoding');
		expect(res.headers['cache-control']).toBe(
			'public, max-age=31536000, immutable'
		);
		expect(res.body.equals(expectedBr)).toBe(true);
	});

	it('serves gzip-compressed .wasm with 1-year immutable Cache-Control when client accepts gzip', async () => {
		const expectedGz = fs.readFileSync(
			path.join(STACKRABBIT_DIR, 'wasmRabbit.wasm.gz')
		);
		const res = await httpGetRaw(
			baseUrl,
			`/views/stackrabbit/wasmRabbit.wasm?v=${shortVer}`,
			{ 'Accept-Encoding': 'gzip' }
		);

		expect(res.status).toBe(200);
		expect(res.headers['content-encoding']).toBe('gzip');
		expect(res.headers['content-type']).toBe('application/wasm');
		expect(res.headers['vary']).toBe('Accept-Encoding');
		expect(res.headers['cache-control']).toBe(
			'public, max-age=31536000, immutable'
		);
		expect(res.body.equals(expectedGz)).toBe(true);
	});

	it('serves uncompressed .wasm without immutable Cache-Control when ?v= is absent and encoding is identity', async () => {
		const expectedRaw = fs.readFileSync(
			path.join(STACKRABBIT_DIR, 'wasmRabbit.wasm')
		);
		const res = await httpGetRaw(
			baseUrl,
			'/views/stackrabbit/wasmRabbit.wasm',
			{ 'Accept-Encoding': 'identity' }
		);

		expect(res.status).toBe(200);
		expect(res.headers['content-encoding']).toBeUndefined();
		expect(res.headers['content-type']).toBe('application/wasm');
		expect(res.headers['vary']).toBe('Accept-Encoding');
		expect(res.headers['cache-control']).not.toContain('immutable');
		expect(res.body.equals(expectedRaw)).toBe(true);
	});

	it('sets 1-year immutable Cache-Control on versioned wasmRabbit.js requests', async () => {
		const res = await httpGetRaw(
			baseUrl,
			`/views/stackrabbit/wasmRabbit.js?v=${shortVer}`
		);

		expect(res.status).toBe(200);
		expect(res.headers['cache-control']).toBe(
			'public, max-age=31536000, immutable'
		);
	});
});
