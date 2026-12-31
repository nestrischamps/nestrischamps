import fs from 'fs';
import os from 'os';
import path from 'path';
import {
	describe,
	it,
	expect,
	jest,
	beforeEach,
	afterEach,
} from '@jest/globals';
import Replay from '../domains/Replay.js';
import ScoreDAO from '../daos/ScoreDAO.js';

function makeConnection() {
	return {
		sent: [],
		send(msg) {
			this.sent.push(msg);
		},
	};
}

// Waits for the replay's source stream to fail for real, without adding an
// 'error' listener of our own (that would hide the very bug under test).
// Resolves with the uncaught exception if the error escaped, or null if it
// was handled and the stream was torn down.
async function waitForStreamFailure(replay) {
	await replay.streaming;

	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			cleanup();
			reject(new Error('replay stream neither failed nor closed'));
		}, 2000);

		const onUncaught = err => {
			cleanup();
			resolve(err);
		};

		const onClose = () => {
			// let a pending uncaught exception (if any) land first
			setImmediate(() => {
				cleanup();
				resolve(null);
			});
		};

		function cleanup() {
			clearTimeout(timer);
			process.removeListener('uncaughtException', onUncaught);
			replay.game_stream.removeListener('close', onClose);
		}

		process.once('uncaughtException', onUncaught);
		replay.game_stream.once('close', onClose);
	});
}

function expectReplayErrorLogged(logSpy, game_id_or_url) {
	const replayErrors = logSpy.mock.calls.filter(
		([msg]) => typeof msg === 'string' && msg.startsWith('Replay Error:')
	);

	expect(replayErrors).toHaveLength(1);
	expect(replayErrors[0][0]).toContain(String(game_id_or_url));
}

describe('Replay stream errors', () => {
	let logSpy;
	let tmpDir;

	beforeEach(() => {
		logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
		jest.spyOn(console, 'info').mockImplementation(() => {});
		jest.spyOn(console, 'warn').mockImplementation(() => {});
	});

	afterEach(() => {
		jest.restoreAllMocks();
		if (tmpDir) {
			fs.rmSync(tmpDir, { recursive: true, force: true });
			tmpDir = null;
		}
	});

	it('handles a failing remote replay stream (same got.stream path as S3)', async () => {
		const url = 'http://127.0.0.1:1/replay';
		const replay = new Replay(makeConnection(), 0, url);

		const uncaught = await waitForStreamFailure(replay);

		expect(uncaught).toBeNull();
		expect(replay.game_stream.destroyed).toBe(true);
		expectReplayErrorLogged(logSpy, url);
	});

	it('handles a missing local replay file', async () => {
		jest.spyOn(ScoreDAO, 'getAnonymousScore').mockResolvedValue({
			frame_file: '/nonexistent/dir/replay.nbin',
		});
		const replay = new Replay(makeConnection(), 0, 42);

		const uncaught = await waitForStreamFailure(replay);

		expect(uncaught).toBeNull();
		expect(replay.game_stream.destroyed).toBe(true);
		expectReplayErrorLogged(logSpy, 42);
	});

	it('handles a corrupt (non-gzip) local replay file', async () => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-replay-'));
		const frame_file = path.join(tmpDir, 'corrupt.nbin');
		fs.writeFileSync(frame_file, 'this is not gzip data');

		jest.spyOn(ScoreDAO, 'getAnonymousScore').mockResolvedValue({
			frame_file,
		});
		const replay = new Replay(makeConnection(), 0, 43);

		const uncaught = await waitForStreamFailure(replay);

		expect(uncaught).toBeNull();
		expect(replay.game_stream.destroyed).toBe(true);
		expectReplayErrorLogged(logSpy, 43);
	});
});

describe('Replay StackRabbit input speed metadata', () => {
	beforeEach(() => {
		jest.spyOn(console, 'log').mockImplementation(() => {});
		jest.spyOn(console, 'info').mockImplementation(() => {});
		jest.spyOn(console, 'warn').mockImplementation(() => {});
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	it.each([
		[{ start_level: 18, end_level: 35 }, '20'],
		[{ start_level: 29, end_level: 29 }, '20'],
		[{ start_level: 18, end_level: 29 }, '12'],
	])('sends inferred input speed for %j', async (levels, expectedSpeed) => {
		jest.spyOn(ScoreDAO, 'getAnonymousScore').mockResolvedValue({
			frame_file: '/nonexistent/dir/replay.nbin',
			...levels,
		});
		const connection = makeConnection();
		const replay = new Replay(connection, 1, 99);

		await waitForStreamFailure(replay);

		expect(connection.sent).toContainEqual([
			'setStackRabbitInputSpeed',
			1,
			expectedSpeed,
		]);
	});
});
