import { MarcFile, parseBPSFile } from '../vendor/bps.js';

export const TETRIS_ROM_STORAGE_KEY = 'tetris.nes';

const BASE64_CHUNK_SIZE = 0x2000;

export function bytesToBase64(bytes) {
	const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	const chunks = [];
	for (let i = 0; i < u8.length; i += BASE64_CHUNK_SIZE) {
		const slice = u8.subarray(i, Math.min(i + BASE64_CHUNK_SIZE, u8.length));
		chunks.push(String.fromCharCode(...slice));
	}
	return btoa(chunks.join(''));
}

export function base64ToBytes(str) {
	return Uint8Array.from(atob(str), c => c.charCodeAt(0));
}

export function hasStoredTetrisRom(storage = globalThis.localStorage) {
	try {
		return Boolean(storage?.getItem(TETRIS_ROM_STORAGE_KEY));
	} catch {
		return false;
	}
}

export function loadStoredTetrisRom(storage = globalThis.localStorage) {
	try {
		const encoded = storage?.getItem(TETRIS_ROM_STORAGE_KEY);
		if (!encoded) return null;
		return base64ToBytes(encoded);
	} catch (err) {
		console.warn('Unable to load stored tetris ROM:', err);
		return null;
	}
}

export function saveStoredTetrisRom(bytes, storage = globalThis.localStorage) {
	try {
		storage.setItem(TETRIS_ROM_STORAGE_KEY, bytesToBase64(bytes));
		return true;
	} catch (err) {
		console.warn(
			'Unable to save tetris rom to local storage. You will need to provide the rom again if you refresh.',
			err
		);
		return false;
	}
}

export function clearStoredTetrisRom(storage = globalThis.localStorage) {
	try {
		storage?.removeItem(TETRIS_ROM_STORAGE_KEY);
	} catch {}
}

function toTightUint8Array(data) {
	const u8 =
		data instanceof Uint8Array
			? data
			: ArrayBuffer.isView(data)
				? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
				: new Uint8Array(data);
	return u8.byteOffset !== 0 || u8.byteLength !== u8.buffer.byteLength
		? u8.slice()
		: u8;
}

export function applyBpsPatch(romBytes, patchBytes) {
	const romU8 = toTightUint8Array(romBytes);
	const patchU8 = toTightUint8Array(patchBytes);

	const romFile = new MarcFile(romU8);
	const patchFile = new MarcFile(patchU8);
	const bps = parseBPSFile(patchFile);

	try {
		const patched = bps.apply(romFile, true);
		return patched._u8array;
	} catch (err) {
		if (err?.message === 'error_crc_input') {
			const crcErr = new Error(
				'Checksum does not match — please provide a clean NTSC NES Tetris (U) [!].nes ROM.'
			);
			crcErr.code = 'CRC_MISMATCH';
			throw crcErr;
		}
		throw err;
	}
}

export async function fetchAndApplyBpsPatch(
	romBytes,
	patchUrl,
	{ fetchImpl = globalThis.fetch } = {}
) {
	const response = await fetchImpl(patchUrl);
	if (!response?.ok) {
		throw new Error(
			`Failed to fetch patch ${patchUrl} (${response?.status || 'network error'})`
		);
	}
	const patchBuffer = await response.arrayBuffer();
	return applyBpsPatch(romBytes, patchBuffer);
}

export async function pickRomFile({ accept = '.nes' } = {}) {
	if (typeof window?.showOpenFilePicker === 'function') {
		try {
			const [fileHandle] = await window.showOpenFilePicker({
				multiple: false,
				types: [
					{
						description: 'NES ROM files',
						accept: { 'application/octet-stream': [accept] },
					},
				],
			});
			const file = await fileHandle.getFile();
			return {
				name: file.name,
				bytes: new Uint8Array(await file.arrayBuffer()),
			};
		} catch (err) {
			if (err?.name === 'AbortError') {
				return null;
			}
			throw err;
		}
	}

	return new Promise(resolve => {
		const input = document.createElement('input');
		input.type = 'file';
		input.multiple = false;
		input.accept = accept;
		input.style.position = 'fixed';
		input.style.top = '-100000px';
		input.style.left = '-100000px';
		document.body.appendChild(input);

		let settled = false;
		let focusTimer = null;
		const onFocus = () => {
			if (focusTimer) clearTimeout(focusTimer);
			focusTimer = setTimeout(() => {
				if (!input.files?.length) {
					finish(null);
				}
			}, 400);
		};
		const finish = result => {
			if (settled) return;
			settled = true;
			if (focusTimer) clearTimeout(focusTimer);
			window.removeEventListener('focus', onFocus);
			input.remove();
			resolve(result);
		};

		input.addEventListener('change', async () => {
			const file = input.files?.[0];
			if (!file) {
				finish(null);
				return;
			}
			try {
				finish({
					name: file.name,
					bytes: new Uint8Array(await file.arrayBuffer()),
				});
			} catch {
				finish(null);
			}
		});

		input.addEventListener('cancel', () => finish(null));
		window.addEventListener('focus', onFocus, { once: true });
		input.click();
	});
}

export function downloadBytesAsFile(bytes, filename) {
	const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	const blob = new Blob([u8], { type: 'application/octet-stream' });
	const url = URL.createObjectURL(blob);
	const link = document.createElement('a');
	link.href = url;
	link.download = filename;
	document.body.appendChild(link);
	link.click();
	link.remove();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}
