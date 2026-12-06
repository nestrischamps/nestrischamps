export const NES_INPUT_START = 0x10;

/**
 * Generates a random 24-bit NES Tetris RNG seed formatted as 6 uppercase hex characters.
 * @returns {string}
 */
export function generateRandomSeedHex() {
	const bytes = new Uint8Array(3);
	if (globalThis.crypto?.getRandomValues) {
		globalThis.crypto.getRandomValues(bytes);
	} else {
		for (let i = 0; i < 3; i++) {
			bytes[i] = Math.floor(Math.random() * 256);
		}
	}

	return Array.from(bytes, b =>
		b.toString(16).padStart(2, '0').toUpperCase()
	).join('');
}

/**
 * Normalizes a user-entered seed string by trimming whitespace, stripping an
 * optional `0x` or `$` prefix, removing inner whitespace, and uppercasing.
 * @param {unknown} input
 * @returns {string}
 */
export function normalizeSeedHex(input) {
	if (typeof input !== 'string') return '';
	return input
		.trim()
		.replace(/^(?:0x|\$)/i, '')
		.replace(/\s+/g, '')
		.toUpperCase();
}

/**
 * Checks whether an input normalizes to a valid 6-character hex seed.
 * @param {unknown} input
 * @returns {boolean}
 */
export function isValidSeedHex(input) {
	return /^[0-9A-F]{6}$/.test(normalizeSeedHex(input));
}

/**
 * Maps a 0-based player slot index to the single-character console player tag
 * expected by EverDrive `$51` (`1`..`9`, then `A`..`Z`).
 * Returns empty string for invalid or out-of-range indices.
 * @param {number} slotIndex
 * @returns {string}
 */
export function slotToPlayerTag(slotIndex) {
	if (!Number.isInteger(slotIndex) || slotIndex < 0) {
		return '';
	}
	if (slotIndex < 9) {
		return String(slotIndex + 1);
	}
	if (slotIndex < 35) {
		return String.fromCharCode(65 + (slotIndex - 9));
	}
	return '';
}
