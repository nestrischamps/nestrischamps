import { describe, it, expect, jest } from '@jest/globals';
import {
	normalizeMountPath,
	generateTurnCredentials,
	hasDynamicPeerjsConfig,
	buildPeerjsOptionsScript,
	createPeerjsOptionsHandler,
} from '../modules/peerjs.js';

function makeConfig(overrides = {}) {
	return {
		peerjs: {
			host: '',
			port: 0,
			path: '/',
			secure: null,
			...overrides.peerjs,
		},
		turn: {
			host: '',
			port: 0,
			tls_port: 0,
			secret: '',
			username: 'nestrischamps',
			ttl: 86400,
			...overrides.turn,
		},
		expressturn: {
			secret_key: '',
			username: '',
			...overrides.expressturn,
		},
	};
}

function evalOptionsScript(script, location = {}) {
	const mockWindow = {
		location: {
			hostname: 'localhost',
			port: '5000',
			protocol: 'http:',
			...location,
		},
	};
	const code = script.replace('export const peerServerOptions =', 'return');
	return new Function('window', code)(mockWindow);
}

describe('modules/peerjs helpers', () => {
	it('normalizes mount paths safely', () => {
		expect(normalizeMountPath('')).toBe('/');
		expect(normalizeMountPath('peerjs/')).toBe('/peerjs');
		expect(normalizeMountPath('/peerjs///')).toBe('/peerjs');
	});

	it('generates coturn-compatible HMAC-SHA1 credentials', () => {
		const [username, password] = generateTurnCredentials(
			'ntc',
			'supersecret',
			3600,
			1700000000
		);
		expect(username).toBe('1700003600:ntc');
		expect(password).toBe('ZVvSLScJYydBHKKDYTZcMzQpS1Y=');
	});

	it('returns null when no dynamic PeerJS/TURN config is set', () => {
		const cfg = makeConfig();
		expect(hasDynamicPeerjsConfig(cfg)).toBe(false);
		expect(buildPeerjsOptionsScript(cfg)).toBeNull();
	});

	it('builds direct self-hosted options adapting to window.location', () => {
		const cfg = makeConfig({
			peerjs: {
				port: 9000,
				path: '/',
			},
			turn: {
				port: 3478,
				secret: 'dev-secret',
			},
		});

		const script = buildPeerjsOptionsScript(cfg, 1700000000);
		expect(script).not.toContain('0.peerjs.com');

		const httpOpts = evalOptionsScript(script, {
			hostname: 'localhost',
			port: '5000',
			protocol: 'http:',
		});
		expect(httpOpts).toMatchObject({
			host: 'localhost',
			path: '/',
			port: 9000,
			secure: false,
		});
		expect(httpOpts.config.iceServers).toEqual([
			{ urls: ['stun:localhost:3478'] },
			{
				urls: [
					'turn:localhost:3478?transport=udp',
					'turn:localhost:3478?transport=tcp',
				],
				username: '1700086400:nestrischamps',
				credential: expect.any(String),
			},
		]);

		const httpsOpts = evalOptionsScript(script, {
			hostname: '192.168.1.50',
			port: '5443',
			protocol: 'https:',
		});
		expect(httpsOpts).toMatchObject({
			host: '192.168.1.50',
			path: '/',
			port: 9000,
			secure: true,
		});
	});

	it('respects explicit PeerJS/TURN host, port, secure, and TLS TURN port', () => {
		const cfg = makeConfig({
			peerjs: {
				host: 'peer.example.com',
				port: 9443,
				path: '/signaling',
				secure: true,
			},
			turn: {
				host: 'turn.example.com',
				port: 3478,
				tls_port: 5349,
				secret: 's3cr3t',
				username: 'event',
			},
		});

		const opts = evalOptionsScript(buildPeerjsOptionsScript(cfg, 1700000000));
		expect(opts).toMatchObject({
			host: 'peer.example.com',
			path: '/signaling',
			port: 9443,
			secure: true,
		});
		expect(opts.config.iceServers[0]).toEqual({
			urls: ['stun:turn.example.com:3478'],
		});
		expect(opts.config.iceServers[1]).toMatchObject({
			urls: [
				'turn:turn.example.com:3478?transport=udp',
				'turn:turn.example.com:3478?transport=tcp',
				'turns:turn.example.com:5349?transport=tcp',
			],
			username: '1700086400:event',
		});
	});

	it('defaults port to 443/80 when only PEERJS_HOST is set', () => {
		const cfg = makeConfig({
			peerjs: {
				host: 'peer.example.com',
			},
		});
		const script = buildPeerjsOptionsScript(cfg);
		expect(evalOptionsScript(script, { protocol: 'https:' })).toMatchObject({
			host: 'peer.example.com',
			path: '/',
			port: 443,
			secure: true,
		});
		expect(evalOptionsScript(script, { protocol: 'http:' })).toMatchObject({
			host: 'peer.example.com',
			path: '/',
			port: 80,
			secure: false,
		});
	});

	it('supports STUN-only local TURN config without credentials', () => {
		const cfg = makeConfig({
			turn: {
				port: 3478,
			},
		});

		const opts = evalOptionsScript(buildPeerjsOptionsScript(cfg, 1700000000));
		expect(opts).toMatchObject({
			host: '0.peerjs.com',
			path: '/',
			port: 443,
			secure: true,
			config: {
				iceServers: [{ urls: ['stun:localhost:3478'] }],
			},
		});
	});

	it('supports ExpressTURN fallback config', () => {
		const cfg = makeConfig({
			expressturn: {
				username: 'user1',
				secret_key: 'expressturn-secret',
			},
		});

		const opts = evalOptionsScript(buildPeerjsOptionsScript(cfg, 1700000000));
		expect(opts).toMatchObject({
			host: '0.peerjs.com',
			path: '/',
			port: 443,
			secure: true,
		});
		expect(opts.config.iceServers).toHaveLength(4);
		expect(opts.config.iceServers[0].urls).toHaveLength(3);
		expect(opts.config.iceServers[1].username).toBe('1700172800:user1');
	});

	it('calls next() when unconfigured and sets no-store JS headers when configured', () => {
		const next = jest.fn();
		const res = {
			type: jest.fn().mockReturnThis(),
			set: jest.fn().mockReturnThis(),
			send: jest.fn(),
		};

		createPeerjsOptionsHandler(() => makeConfig())({}, res, next);
		expect(next).toHaveBeenCalledTimes(1);
		expect(res.send).not.toHaveBeenCalled();

		const next2 = jest.fn();
		createPeerjsOptionsHandler(() => makeConfig({ peerjs: { port: 9000 } }))(
			{},
			res,
			next2
		);
		expect(next2).not.toHaveBeenCalled();
		expect(res.type).toHaveBeenCalledWith(
			'application/javascript; charset=utf-8'
		);
		expect(res.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
		expect(res.send).toHaveBeenCalledWith(
			expect.stringContaining('port: 9000')
		);
	});
});
