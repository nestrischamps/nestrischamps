export const TILE_ID_TO_NTC_BLOCK_ID = new Map([
	[0xef, 0],
	[0x7b, 1],
	[0x7d, 2],
	[0x7c, 3],
]);

export const GAME_MODE = {
	PLAY: 4,
};

export const GAME_MODE_STATE = {
	INIT_BACKGROUND: 0,
	INIT_STATE: 1,
	PLAYING: 2,
	GAME_OVER: 3,
	PAUSE: 7,
};

export const PLAY_STATE = {
	ACTIVE: 1,
	LOCK: 2,
	CHECK_ROWS: 3,
	CLEAR_ANIMATION: 4,
	UPDATE_SCORE: 5,
	B_TYPE_CHECK: 6,
	GARBAGE: 7,
	SPAWN: 8,
	CURTAIN: 10,
};

export const ED_FRAME_COUNTER_OFFSET = 18;

export function bcdToDecimal(lowByte, highByte) {
	return highByte * 100 + (lowByte >> 4) * 10 + (lowByte & 0xf);
}

export function mapPlayfieldTiles(rawTiles) {
	const field = new Uint8Array(200);
	const len = Math.min(rawTiles.length, 200);
	for (let i = 0; i < len; i++) {
		field[i] = TILE_ID_TO_NTC_BLOCK_ID.get(rawTiles[i]) ?? 0;
	}
	return field;
}

export function readEDFrameCounter(frameBuffer) {
	return (
		(frameBuffer[ED_FRAME_COUNTER_OFFSET + 1] << 8) |
		frameBuffer[ED_FRAME_COUNTER_OFFSET]
	);
}

export function decodeEDPacket(frameBuffer) {
	const rawField = frameBuffer.subarray
		? frameBuffer.subarray(35, 235)
		: frameBuffer.slice(35, 235);

	return {
		gameStart: frameBuffer[0] >> 4,
		gameMode: frameBuffer[0] & 0xf,
		gameModeState: frameBuffer[1] >> 4,
		playState: frameBuffer[1] & 0xf,
		completedRowXClear: frameBuffer[2],
		completedRows: [
			frameBuffer[3],
			frameBuffer[4],
			frameBuffer[5],
			frameBuffer[6],
		],
		lines: bcdToDecimal(frameBuffer[7], frameBuffer[8]),
		level: frameBuffer[9],
		score:
			((frameBuffer[13] << 24) |
				(frameBuffer[12] << 16) |
				(frameBuffer[11] << 8) |
				frameBuffer[10]) >>>
			0,
		nextPieceOrientation: frameBuffer[14],
		tetriminoOrientation: frameBuffer[15],
		tetriminoX: frameBuffer[16],
		tetriminoY: frameBuffer[17],
		frameCounter: readEDFrameCounter(frameBuffer),
		autoRepeatX: frameBuffer[20],
		autoRepeatY: null,
		T: bcdToDecimal(frameBuffer[21], frameBuffer[22]),
		J: bcdToDecimal(frameBuffer[23], frameBuffer[24]),
		Z: bcdToDecimal(frameBuffer[25], frameBuffer[26]),
		O: bcdToDecimal(frameBuffer[27], frameBuffer[28]),
		S: bcdToDecimal(frameBuffer[29], frameBuffer[30]),
		L: bcdToDecimal(frameBuffer[31], frameBuffer[32]),
		I: bcdToDecimal(frameBuffer[33], frameBuffer[34]),
		field: mapPlayfieldTiles(rawField),
	};
}

export function isGymMemoryState(value) {
	return Boolean(
		value &&
		typeof value === 'object' &&
		!(value instanceof Uint8Array) &&
		!Array.isArray(value) &&
		'playState' in value
	);
}
