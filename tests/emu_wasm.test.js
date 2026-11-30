import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

import express from 'express';

import { createWasmStaticMiddleware } from '../modules/wasm_static.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const EMU_DIR = path.resolve(__dirname, '../public/emu');
const EXPECTED_VERSION = '8605945';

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

describe('Rustico WASM pre-compressed assets and worker cache busting', () => {
	it('ships .br and .gz pre-compressed WASM assets smaller than and matching rustico_wasm_bg.wasm', () => {
		const rawPath = path.join(EMU_DIR, 'rustico_wasm_bg.wasm');
		const brPath = path.join(EMU_DIR, 'rustico_wasm_bg.wasm.br');
		const gzPath = path.join(EMU_DIR, 'rustico_wasm_bg.wasm.gz');

		expect(fs.existsSync(brPath)).toBe(true);
		expect(fs.existsSync(gzPath)).toBe(true);

		const raw = fs.readFileSync(rawPath);
		const br = fs.readFileSync(brPath);
		const gz = fs.readFileSync(gzPath);

		expect(br.length).toBeLessThan(raw.length);
		expect(gz.length).toBeLessThan(raw.length);

		expect(zlib.brotliDecompressSync(br).equals(raw)).toBe(true);
		expect(zlib.gunzipSync(gz).equals(raw)).toBe(true);
	});

	it('wires RUSTICO_WASM_VERSION into importScripts and wasm_bindgen and initializes worker', async () => {
		const workerPath = path.join(EMU_DIR, 'emu_worker.js');
		const workerCode = fs.readFileSync(workerPath, 'utf8');

		const importedScripts = [];
		const wasmBindgenCalls = [];
		const postedMessages = [];
		let wasmInitCalls = 0;

		let resolveInit;
		const initPromise = new Promise(resolve => {
			resolveInit = resolve;
		});

		const context = {
			performance,
			postMessage: msg => {
				postedMessages.push(msg);
				if (msg?.type === 'init') {
					resolveInit();
				}
			},
			importScripts: scriptRelPath => {
				importedScripts.push(scriptRelPath);
				const wasmInit = () => {
					wasmInitCalls += 1;
				};
				const noop = () => {};
				context.wasm_bindgen = Object.assign(
					wasmPath => {
						wasmBindgenCalls.push(wasmPath);
						return Promise.resolve();
					},
					{
						wasm_init: wasmInit,
						load_rom: noop,
						run_until_vblank: noop,
						set_p1_input: noop,
						set_p2_input: noop,
						set_audio_samplerate: noop,
						set_audio_buffersize: noop,
						audio_buffer_full: noop,
						get_audio_buffer: noop,
						get_ram: noop,
						get_sram: noop,
						set_sram: noop,
						has_sram: noop,
						update_windows: noop,
						draw_piano_roll_window: noop,
						draw_screen_pixels: noop,
						piano_roll_window_click: noop,
						consume_audio_samples: noop,
					}
				);
			},
		};
		context.self = context;

		vm.createContext(context);
		vm.runInContext(workerCode, context, { filename: workerPath });

		await initPromise;

		expect(importedScripts).toEqual([
			`./rustico_wasm.js?v=${EXPECTED_VERSION}`,
		]);
		expect(wasmBindgenCalls).toEqual([
			`./rustico_wasm_bg.wasm?v=${EXPECTED_VERSION}`,
		]);
		expect(wasmInitCalls).toBe(1);
		expect(postedMessages).toEqual([{ type: 'init' }]);
	});
});

describe('Rustico pre-compressed HTTP static middleware', () => {
	let server;
	let baseUrl;

	beforeAll(async () => {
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
			path.join(EMU_DIR, 'rustico_wasm_bg.wasm.br')
		);
		const res = await httpGetRaw(
			baseUrl,
			`/emu/rustico_wasm_bg.wasm?v=${EXPECTED_VERSION}`,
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
			path.join(EMU_DIR, 'rustico_wasm_bg.wasm.gz')
		);
		const res = await httpGetRaw(
			baseUrl,
			`/emu/rustico_wasm_bg.wasm?v=${EXPECTED_VERSION}`,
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
			path.join(EMU_DIR, 'rustico_wasm_bg.wasm')
		);
		const res = await httpGetRaw(baseUrl, '/emu/rustico_wasm_bg.wasm', {
			'Accept-Encoding': 'identity',
		});

		expect(res.status).toBe(200);
		expect(res.headers['content-encoding']).toBeUndefined();
		expect(res.headers['content-type']).toBe('application/wasm');
		expect(res.headers['vary']).toBe('Accept-Encoding');
		expect(res.headers['cache-control']).not.toContain('immutable');
		expect(res.body.equals(expectedRaw)).toBe(true);
	});

	it('sets 1-year immutable Cache-Control on versioned rustico_wasm.js requests', async () => {
		const res = await httpGetRaw(
			baseUrl,
			`/emu/rustico_wasm.js?v=${EXPECTED_VERSION}`
		);

		expect(res.status).toBe(200);
		expect(res.headers['cache-control']).toBe(
			'public, max-age=31536000, immutable'
		);
	});

	it('does not set immutable Cache-Control on unversioned emu_worker.js requests', async () => {
		const res = await httpGetRaw(baseUrl, '/emu/emu_worker.js');

		expect(res.status).toBe(200);
		expect(res.headers['cache-control']).not.toContain('immutable');
	});
});
