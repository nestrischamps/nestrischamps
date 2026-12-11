import EventEmitter from 'events';
import {
	describe,
	it,
	expect,
	beforeEach,
	afterEach,
	jest,
} from '@jest/globals';
import Connection from '../modules/Connection.js';
import BinaryFrame from '../public/js/BinaryFrame.js';

function createMockSocket() {
	const socket = new EventEmitter();
	socket.readyState = 1;
	socket.send = jest.fn();
	socket.ping = jest.fn();
	socket.terminate = jest.fn();
	socket.close = jest.fn();
	return socket;
}

function makeBinaryFrame(ctime = 0) {
	return BinaryFrame.encode({
		gameid: 1,
		ctime,
		score: 0,
		lines: 0,
		level: 0,
		game_type: BinaryFrame.GAME_TYPE.CLASSIC,
	});
}

describe('Connection heartbeat and ping timeout', () => {
	let connections;

	beforeEach(() => {
		jest.useFakeTimers();
		connections = [];
	});

	afterEach(() => {
		connections.forEach(conn => conn.doClose());
		jest.useRealTimers();
	});

	function createConnection() {
		const socket = createMockSocket();
		const conn = new Connection({ id: 1, login: 'player1' }, socket);
		connections.push(conn);
		return { conn, socket };
	}

	it('keeps active write-only binary clients alive without pong responses', () => {
		const { conn, socket } = createConnection();
		const onClose = jest.fn();
		const onMessage = jest.fn();
		conn.on('close', onClose);
		conn.on('message', onMessage);

		for (let i = 1; i <= 12; i++) {
			jest.advanceTimersByTime(5000);
			socket.emit('message', makeBinaryFrame(i * 5000), true);
		}

		expect(onMessage).toHaveBeenCalledTimes(12);
		expect(onClose).not.toHaveBeenCalled();
		expect(socket.terminate).not.toHaveBeenCalled();
		expect(socket.ping).not.toHaveBeenCalled();
		expect(conn._closed).toBe(false);
	});

	it('recovers liveness when a message arrives after a ping without pong', () => {
		const { conn, socket } = createConnection();
		const onClose = jest.fn();
		conn.on('close', onClose);

		jest.advanceTimersByTime(15000);
		expect(socket.ping).toHaveBeenCalledTimes(1);
		expect(conn.is_alive).toBe(false);

		jest.advanceTimersByTime(5000);
		socket.emit('message', JSON.stringify(['ping_alt']), false);
		expect(conn.is_alive).toBe(true);

		jest.advanceTimersByTime(15000);
		expect(socket.terminate).not.toHaveBeenCalled();
		expect(onClose).not.toHaveBeenCalled();
		expect(socket.ping).toHaveBeenCalledTimes(2);
	});

	it('still evicts silent half-open clients on ping timeout at 30s', () => {
		const { conn, socket } = createConnection();
		const onClose = jest.fn();
		conn.on('close', onClose);

		jest.advanceTimersByTime(15000);
		expect(socket.ping).toHaveBeenCalledTimes(1);
		expect(onClose).not.toHaveBeenCalled();

		jest.advanceTimersByTime(15000);
		expect(socket.terminate).toHaveBeenCalledTimes(1);
		expect(onClose).toHaveBeenCalledWith(1001, 'ping_timeout');
		expect(conn._closed).toBe(true);
	});

	it('keeps silent clients alive when they answer ping with pong', () => {
		const { conn, socket } = createConnection();
		const onClose = jest.fn();
		conn.on('close', onClose);

		jest.advanceTimersByTime(15000);
		expect(socket.ping).toHaveBeenCalledTimes(1);

		socket.emit('pong');
		expect(conn.is_alive).toBe(true);

		jest.advanceTimersByTime(15000);
		expect(socket.ping).toHaveBeenCalledTimes(2);
		expect(socket.terminate).not.toHaveBeenCalled();
		expect(onClose).not.toHaveBeenCalled();
	});
});
