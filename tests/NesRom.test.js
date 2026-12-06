import fs from 'node:fs';
import { describe, it, expect, jest } from '@jest/globals';
import {
	TETRIS_ROM_STORAGE_KEY,
	bytesToBase64,
	base64ToBytes,
	hasStoredTetrisRom,
	loadStoredTetrisRom,
	saveStoredTetrisRom,
	clearStoredTetrisRom,
	applyBpsPatch,
	fetchAndApplyBpsPatch,
} from '../public/js/NesRom.js';

function crc32(bytes) {
	let crc = 0xffffffff;
	for (let i = 0; i < bytes.length; i++) {
		crc ^= bytes[i];
		for (let b = 0; b < 8; b++) {
			crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
		}
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function writeVlv(out, value) {
	let v = value;
	while (true) {
		const x = v & 0x7f;
		v >>= 7;
		if (v === 0) {
			out.push(0x80 | x);
			return;
		}
		out.push(x);
		v -= 1;
	}
}

function writeU32LE(out, value) {
	out.push(
		value & 0xff,
		(value >>> 8) & 0xff,
		(value >>> 16) & 0xff,
		(value >>> 24) & 0xff
	);
}

// Build a minimal valid BPS1 patch transforming `src` into `dst` (both < 128B)
function buildSyntheticBpsPatch(src, dst) {
	const out = [0x42, 0x50, 0x53, 0x31]; // "BPS1"
	writeVlv(out, src.length);
	writeVlv(out, dst.length);
	writeVlv(out, 0); // metadata length
	// Single BPS_ACTION_TARGET_READ (type=1): ((length - 1) << 2) | 1
	writeVlv(out, ((dst.length - 1) << 2) | 1);
	for (const b of dst) out.push(b);
	writeU32LE(out, crc32(src));
	writeU32LE(out, crc32(dst));
	writeU32LE(out, crc32(new Uint8Array(out)));
	return new Uint8Array(out);
}

function createMemoryStorage() {
	const map = new Map();
	return {
		getItem: key => (map.has(key) ? map.get(key) : null),
		setItem: (key, val) => map.set(key, String(val)),
		removeItem: key => map.delete(key),
		map,
	};
}

describe('NesRom shared helpers', () => {
	it('round-trips large byte buffers cleanly through base64 without stack overflow', () => {
		const buf = new Uint8Array(80_000);
		for (let i = 0; i < buf.length; i++) {
			buf[i] = (i * 31 + 7) & 0xff;
		}
		const encoded = bytesToBase64(buf);
		const decoded = base64ToBytes(encoded);
		expect(decoded).toEqual(buf);
	});

	it('stores, loads, and clears vanilla tetris ROM under the shared "tetris.nes" key', () => {
		const storage = createMemoryStorage();
		expect(TETRIS_ROM_STORAGE_KEY).toBe('tetris.nes');
		expect(hasStoredTetrisRom(storage)).toBe(false);
		expect(loadStoredTetrisRom(storage)).toBeNull();

		const rom = new Uint8Array([0x4e, 0x45, 0x53, 0x1a, 1, 2, 3, 4]);
		expect(saveStoredTetrisRom(rom, storage)).toBe(true);
		expect(storage.map.has('tetris.nes')).toBe(true);
		expect(hasStoredTetrisRom(storage)).toBe(true);
		expect(loadStoredTetrisRom(storage)).toEqual(rom);

		clearStoredTetrisRom(storage);
		expect(hasStoredTetrisRom(storage)).toBe(false);
		expect(loadStoredTetrisRom(storage)).toBeNull();
	});

	it('handles storage errors gracefully without throwing', () => {
		const brokenStorage = {
			getItem: () => {
				throw new Error('blocked');
			},
			setItem: () => {
				throw new Error('QuotaExceededError');
			},
			removeItem: () => {
				throw new Error('blocked');
			},
		};
		const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
		try {
			expect(hasStoredTetrisRom(brokenStorage)).toBe(false);
			expect(loadStoredTetrisRom(brokenStorage)).toBeNull();
			expect(saveStoredTetrisRom(new Uint8Array([1, 2]), brokenStorage)).toBe(
				false
			);
			expect(() => clearStoredTetrisRom(brokenStorage)).not.toThrow();
		} finally {
			warnSpy.mockRestore();
		}
	});

	it('applies valid BPS patches cleanly and rejects mismatched input ROMs with CRC_MISMATCH', async () => {
		const src = new Uint8Array([0x10, 0x20, 0x30, 0x40]);
		const dst = new Uint8Array([0x10, 0x99, 0x30, 0xfe]);
		const patch = buildSyntheticBpsPatch(src, dst);

		const patched = applyBpsPatch(src, patch);
		expect(patched).toEqual(dst);

		const fetched = await fetchAndApplyBpsPatch(src, '/fake.bps', {
			fetchImpl: async () => ({
				ok: true,
				arrayBuffer: async () => patch.buffer,
			}),
		});
		expect(fetched).toEqual(dst);

		const realPatch = fs.readFileSync(
			new URL('../public/producer/ed2ntc261206.bps', import.meta.url)
		);
		const wrongRom = new Uint8Array(49168);
		let caught = null;
		try {
			applyBpsPatch(wrongRom, new Uint8Array(realPatch));
		} catch (err) {
			caught = err;
		}
		expect(caught).toBeTruthy();
		expect(caught.code).toBe('CRC_MISMATCH');
	});
});
