import { describe, it, expect, jest, afterEach } from '@jest/globals';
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

describe('Replay stream errors', () => {
	afterEach(() => {
		jest.restoreAllMocks();
	});

	it('does not throw when a replay URL stream emits an error', async () => {
		const replay = new Replay(makeConnection(), 0, 'http://127.0.0.1:1/replay');

		await replay.startStreaming();
		replay.game_stream.removeAllListeners('readable');

		// An 'error' event with no listener is rethrown as an uncaught
		// exception, which would take the whole server down.
		expect(() =>
			replay.game_stream.emit('error', new Error('connect ECONNREFUSED'))
		).not.toThrow();
		replay.game_stream.destroy();
	});

	it('does not throw when the local replay file is missing', async () => {
		jest.spyOn(ScoreDAO, 'getAnonymousScore').mockResolvedValue({
			frame_file: '/nonexistent/dir/replay.nbin',
		});
		const replay = new Replay(makeConnection(), 0, 42);

		await replay.startStreaming();
		replay.game_stream.removeAllListeners('readable');

		const outcome = await new Promise(resolve => {
			const onUncaught = err => resolve(err);
			process.once('uncaughtException', onUncaught);
			setTimeout(() => {
				process.removeListener('uncaughtException', onUncaught);
				resolve(null);
			}, 300);
		});

		expect(outcome).toBeNull();
	});
});
