import {
	GAME_MODE,
	bcdToDecimal,
	mapPlayfieldTiles,
} from '../js/MemoryFrame.js';

// Offsets extracted from
// https://github.com/kirjavascript/TetrisGYM/blob/master/src/ram.asm
// and
// https://github.com/zohassadar/TetrisGYM/blob/ed2ntc/src/nmi/ed2ntc.asm
// id to [address, num_bytes]
export const gym6_ram_map = {
	gameMode: [0xc0, 1], // gameMode
	gameModeState: [0xa7, 1], // gameModeState
	playState: [0x48, 1], // playState
	completedRowXClear: [0x52, 1], // rowY (rowY is a terrible name in Rom)
	completedRows: [0x4a, 4], // completedRow
	lines: [0x50, 2], // lines
	level: [0x44, 1], // levelNumber
	score: [0x08, 4], // binScore
	nextPieceOrientation: [0xbf, 1], // nextPiece
	tetriminoOrientation: [0x42, 1], // currentPiece
	tetriminoX: [0x40, 1], // tetriminoX
	tetriminoY: [0x41, 1], // tetriminoY
	frameCounter: [0xb1, 2], // frameCounter
	autoRepeatX: [0x46, 1], // autorepeatX
	autoRepeatY: [0x4e, 1], // autorepeatY
	heldButtons: [0xf7, 1], // heldButtons_player1
	noNextPiece: [0xdf, 1], // hideNextPiece
	invisibleFlag: [0x63b, 1], // invisibleFlag
	palFlag: [0x789, 1], // palFlag
	heartsAndReady: [0x767, 1], // heartsAndReady (high nybble = ready)
	stats: [0x3f0, 7 * 2], // statsByType
	field: [0x400, 200], // playfield
};

export const address_maps = {
	gym6: gym6_ram_map,
};

export const EMU_CAPTURE_FIELDS = [
	'gameMode',
	'gameModeState',
	'playState',
	'completedRowXClear',
	'completedRows',
	'lines',
	'level',
	'score',
	'nextPieceOrientation',
	'tetriminoOrientation',
	'tetriminoX',
	'tetriminoY',
	'frameCounter',
	'autoRepeatX',
	'autoRepeatY',
	'heldButtons',
	'noNextPiece',
	'invisibleFlag',
	'palFlag',
	'heartsAndReady',
	'stats',
	'field',
];

export function getDataAddresses(ramMap, fields = EMU_CAPTURE_FIELDS) {
	const res = new Uint16Array(fields.length * 2);

	fields.forEach((field, idx) => {
		const entry = ramMap[field];
		if (!entry) {
			throw new Error(`Unknown RAM field: ${field}`);
		}
		const [addr, size] = entry;
		res[idx * 2] = addr;
		res[idx * 2 + 1] = size;
	});

	return res;
}

export function decodeMemoryValues(
	rawData,
	ramMap = gym6_ram_map,
	fields = EMU_CAPTURE_FIELDS
) {
	const raw = {};
	let offset = 0;

	fields.forEach(field => {
		const entry = ramMap[field];
		if (!entry) {
			throw new Error(`Unknown RAM field: ${field}`);
		}
		const [_addr, size] = entry;
		if (size === 1) {
			raw[field] = rawData[offset];
		} else {
			raw[field] = rawData.slice(offset, offset + size);
		}
		offset += size;
	});

	return {
		gameStart: null,
		gameMode: raw.gameMode,
		gameModeState: raw.gameModeState,
		playState: raw.playState,
		completedRowXClear: raw.completedRowXClear,
		completedRows: [...raw.completedRows],
		lines: bcdToDecimal(raw.lines[0], raw.lines[1]),
		level: raw.level,
		score:
			((raw.score[3] << 24) |
				(raw.score[2] << 16) |
				(raw.score[1] << 8) |
				raw.score[0]) >>>
			0,
		nextPieceOrientation: raw.nextPieceOrientation,
		tetriminoOrientation: raw.tetriminoOrientation,
		tetriminoX: raw.tetriminoX,
		tetriminoY: raw.tetriminoY,
		frameCounter: (raw.frameCounter[1] << 8) | raw.frameCounter[0],
		autoRepeatX: raw.autoRepeatX,
		autoRepeatY: raw.autoRepeatY ?? null,
		heldButtons: raw.heldButtons ?? 0,
		isPal: Boolean(raw.palFlag),
		isInvisible: Boolean(raw.invisibleFlag),
		noNextPiece: Boolean(raw.noNextPiece),
		heartsAndReady: raw.heartsAndReady ?? 0,
		isReady:
			raw.gameMode === GAME_MODE.LEVEL_MENU &&
			Boolean((raw.heartsAndReady ?? 0) & 0xf0),
		T: bcdToDecimal(raw.stats[0], raw.stats[1]),
		J: bcdToDecimal(raw.stats[2], raw.stats[3]),
		Z: bcdToDecimal(raw.stats[4], raw.stats[5]),
		O: bcdToDecimal(raw.stats[6], raw.stats[7]),
		S: bcdToDecimal(raw.stats[8], raw.stats[9]),
		L: bcdToDecimal(raw.stats[10], raw.stats[11]),
		I: bcdToDecimal(raw.stats[12], raw.stats[13]),
		field: mapPlayfieldTiles(raw.field),
	};
}
