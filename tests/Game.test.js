import {
	jest,
	describe,
	it,
	expect,
	beforeEach,
	afterEach,
} from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import config from '../modules/config.js';
import Game from '../modules/Game.js';

describe('Game frame stream error handling', () => {
	let logSpy;
	let tmpDir;
	let createdGamesUserDir;

	beforeEach(() => {
		logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
		jest.spyOn(config, 'get').mockImplementation(key => {
			if (key === 'game.save_frames') return true;
			if (key === 'game.frames_bucket') return '';
			if (key === 'server.is_public') return false;
			return undefined;
		});
	});

	afterEach(() => {
		jest.restoreAllMocks();
		if (tmpDir) {
			fs.rmSync(tmpDir, { recursive: true, force: true });
			tmpDir = null;
		}
		if (createdGamesUserDir) {
			fs.rmSync(createdGamesUserDir, { recursive: true, force: true });
			createdGamesUserDir = null;
		}
	});

	it('handles real local file write errors without uncaughtException and disables frame saving', async () => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-game-err-'));
		createdGamesUserDir = path.join('games', '999999991');

		const origCreateWriteStream = fs.createWriteStream;
		let capturedWriteStream;
		jest.spyOn(fs, 'createWriteStream').mockImplementation(() => {
			// Opening a directory for write makes Node emit a real EISDIR error
			capturedWriteStream = origCreateWriteStream.call(fs, tmpDir);
			return capturedWriteStream;
		});

		const user = { id: '999999991', login: 'stream_err_user', send: jest.fn() };
		let game;

		const uncaught = await new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				cleanup();
				reject(new Error('write stream neither errored nor closed'));
			}, 2000);

			const onUncaught = err => {
				cleanup();
				resolve(err);
			};
			const onClose = () => {
				setImmediate(() => {
					cleanup();
					resolve(null);
				});
			};
			function cleanup() {
				clearTimeout(timer);
				process.removeListener('uncaughtException', onUncaught);
				capturedWriteStream?.removeListener('close', onClose);
			}

			process.once('uncaughtException', onUncaught);
			game = new Game(user, {});
			capturedWriteStream.once('close', onClose);
		});

		expect(uncaught).toBeNull();
		expect(game.save_frame).toBe(false);
		expect(game.frame_file).toBe('');
		expect(game.frame_stream.destroyed).toBe(true);
		expect(
			logSpy.mock.calls.some(
				([msg]) =>
					typeof msg === 'string' && msg.startsWith('Unable to write game file')
			)
		).toBe(true);

		expect(() => {
			game.saveFrame(Uint8Array.from([1, 2, 3]));
			game.end();
		}).not.toThrow();
	});

	it('handles directory creation failure cleanly without leaving a dangling frame stream', () => {
		jest.spyOn(fs, 'mkdirSync').mockImplementation(() => {
			const err = new Error('permission denied');
			err.code = 'EACCES';
			throw err;
		});

		const user = { id: '999999992', login: 'mkdir_err_user', send: jest.fn() };
		const game = new Game(user, {});

		expect(game.save_frame).toBe(false);
		expect(game.frame_file).toBe('');
		expect(game.frame_stream.destroyed).toBe(true);
		expect(() => game.end()).not.toThrow();
	});
});
