import {
	generateRandomSeedHex,
	normalizeSeedHex,
	isValidSeedHex,
	slotToPlayerTag,
} from '../public/views/admin/seedUtils.js';

describe('Admin seedUtils', () => {
	describe('generateRandomSeedHex', () => {
		it('returns a 6-character uppercase hex string', () => {
			for (let i = 0; i < 20; i++) {
				const seed = generateRandomSeedHex();
				expect(seed).toMatch(/^[0-9A-F]{6}$/);
				expect(isValidSeedHex(seed)).toBe(true);
			}
		});

		it('produces varied seeds across calls', () => {
			const samples = new Set(
				Array.from({ length: 10 }, () => generateRandomSeedHex())
			);
			expect(samples.size).toBeGreaterThan(1);
		});
	});

	describe('normalizeSeedHex', () => {
		it('trims, strips 0x or $ prefixes, removes spaces, and uppercases', () => {
			expect(normalizeSeedHex('a1b2c3')).toBe('A1B2C3');
			expect(normalizeSeedHex('  0x1a2b3c  ')).toBe('1A2B3C');
			expect(normalizeSeedHex('0Xff00aa')).toBe('FF00AA');
			expect(normalizeSeedHex('$deAdBe')).toBe('DEADBE');
			expect(normalizeSeedHex(' 12 34 ef ')).toBe('1234EF');
		});

		it('returns empty string for non-string or empty inputs', () => {
			expect(normalizeSeedHex('')).toBe('');
			expect(normalizeSeedHex('   ')).toBe('');
			expect(normalizeSeedHex(null)).toBe('');
			expect(normalizeSeedHex(undefined)).toBe('');
			expect(normalizeSeedHex(123456)).toBe('');
		});
	});

	describe('isValidSeedHex', () => {
		it('accepts valid 6-hex seeds in raw or prefixed/lowercase forms', () => {
			expect(isValidSeedHex('000000')).toBe(true);
			expect(isValidSeedHex('FFFFFF')).toBe(true);
			expect(isValidSeedHex('a1b2c3')).toBe(true);
			expect(isValidSeedHex('0x12ab34')).toBe(true);
			expect(isValidSeedHex('$9f8e7d')).toBe(true);
		});

		it('rejects wrong length, non-hex characters, and non-strings', () => {
			expect(isValidSeedHex('')).toBe(false);
			expect(isValidSeedHex('12345')).toBe(false);
			expect(isValidSeedHex('1234567')).toBe(false);
			expect(isValidSeedHex('12345G')).toBe(false);
			expect(isValidSeedHex('ZZZZZZ')).toBe(false);
			expect(isValidSeedHex(null)).toBe(false);
			expect(isValidSeedHex(undefined)).toBe(false);
		});
	});

	describe('slotToPlayerTag', () => {
		it('maps 0-based slot indices to 1..9 and A..Z single-char tags', () => {
			expect(slotToPlayerTag(0)).toBe('1');
			expect(slotToPlayerTag(1)).toBe('2');
			expect(slotToPlayerTag(8)).toBe('9');
			expect(slotToPlayerTag(9)).toBe('A');
			expect(slotToPlayerTag(15)).toBe('G');
			expect(slotToPlayerTag(34)).toBe('Z');
		});

		it('returns empty string for invalid or out-of-range slot indices', () => {
			expect(slotToPlayerTag(-1)).toBe('');
			expect(slotToPlayerTag(35)).toBe('');
			expect(slotToPlayerTag(1.5)).toBe('');
			expect(slotToPlayerTag(NaN)).toBe('');
			expect(slotToPlayerTag('0')).toBe('');
			expect(slotToPlayerTag(null)).toBe('');
			expect(slotToPlayerTag(undefined)).toBe('');
		});
	});
});
