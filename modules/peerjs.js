import crypto from 'crypto';
import { shuffle } from '../public/views/utils.js';
import config from './config.js';

const EXPRESSTURN_TTL = 86400 * 2; // 2 days

export function normalizeMountPath(rawPath) {
	if (typeof rawPath !== 'string') return '/';
	const trimmed = rawPath.trim().replace(/\/+$/, '');
	if (!trimmed) return '/';
	return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

export function generateTurnCredentials(
	username,
	secret,
	ttlSeconds,
	nowSeconds = Math.floor(Date.now() / 1000)
) {
	const turnUsername = `${nowSeconds + ttlSeconds}:${username}`;
	// HMAC-SHA1 is mandated by the TURN REST API spec (coturn / ExpressTURN).
	const password = crypto
		.createHmac('sha1', secret)
		.update(turnUsername)
		.digest('base64');

	return [turnUsername, password];
}

export function hasDynamicPeerjsConfig(cfg = config.getProperties()) {
	const hasCustomPeerjs = Boolean(cfg.peerjs.host || cfg.peerjs.port > 0);
	const hasLocalTurn = Boolean(
		cfg.turn.secret || cfg.turn.port > 0 || cfg.turn.host
	);
	const hasExpressTurn = Boolean(
		cfg.expressturn.secret_key && cfg.expressturn.username
	);

	return hasCustomPeerjs || hasLocalTurn || hasExpressTurn;
}

function buildExpressTurnIceServers(expressturnCfg, nowSeconds) {
	const [username, credential] = generateTurnCredentials(
		expressturnCfg.username,
		expressturnCfg.secret_key,
		EXPRESSTURN_TTL,
		nowSeconds
	);

	// expressturn has 17 relay servers, pick 3 at random
	const serverNums = shuffle(
		Array(17)
			.fill(0)
			.map((_, idx) => idx + 1)
	).slice(0, 3);

	const iceServers = [
		{
			urls: serverNums.map(
				serverNum => `stun:relay${serverNum}.expressturn.com:3478`
			),
		},
	];

	serverNums.forEach(serverNum => {
		iceServers.push({
			urls: [
				`turns:relay${serverNum}.expressturn.com:443`,
				`turn:relay${serverNum}.expressturn.com:3478?transport=udp`,
				`turn:relay${serverNum}.expressturn.com:3478?transport=tcp`,
			],
			username,
			credential,
		});
	});

	return iceServers;
}

export function buildPeerjsOptionsScript(
	cfg = config.getProperties(),
	nowSeconds = Math.floor(Date.now() / 1000)
) {
	if (!hasDynamicPeerjsConfig(cfg)) {
		return null;
	}

	const hasCustomPeerjs = Boolean(cfg.peerjs.host || cfg.peerjs.port > 0);
	const hasLocalTurn = Boolean(
		cfg.turn.secret || cfg.turn.port > 0 || cfg.turn.host
	);
	const hasExpressTurn = Boolean(
		cfg.expressturn.secret_key && cfg.expressturn.username
	);

	const prelude = [];
	let hostExpr = "'0.peerjs.com'";
	let pathExpr = "'/'";
	let portExpr = '443';
	let secureExpr = 'true';

	if (hasCustomPeerjs) {
		const mountPath = normalizeMountPath(cfg.peerjs.path);
		const needsIsSecure =
			cfg.peerjs.secure === null || cfg.peerjs.secure === undefined;

		if (needsIsSecure) {
			prelude.push("const isSecure = window.location.protocol === 'https:';");
			secureExpr = 'isSecure';
		} else {
			secureExpr = String(Boolean(cfg.peerjs.secure));
		}

		if (cfg.peerjs.host) {
			prelude.push(`const host = ${JSON.stringify(cfg.peerjs.host)};`);
		} else {
			prelude.push('const host = window.location.hostname;');
		}
		hostExpr = 'host';
		pathExpr = JSON.stringify(mountPath);
		portExpr =
			cfg.peerjs.port > 0
				? String(cfg.peerjs.port)
				: `${secureExpr} ? 443 : 80`;
	}

	let iceServersExpr = null;

	if (hasLocalTurn) {
		const turnPort = cfg.turn.port || 3478;
		if (cfg.turn.host) {
			prelude.push(`const turnHost = ${JSON.stringify(cfg.turn.host)};`);
		} else {
			prelude.push('const turnHost = window.location.hostname;');
		}

		const serverEntries = [`{ urls: [\`stun:\${turnHost}:${turnPort}\`] }`];

		if (cfg.turn.secret) {
			const [username, credential] = generateTurnCredentials(
				cfg.turn.username || 'nestrischamps',
				cfg.turn.secret,
				cfg.turn.ttl || 86400,
				nowSeconds
			);
			const urls = [
				`\`turn:\${turnHost}:${turnPort}?transport=udp\``,
				`\`turn:\${turnHost}:${turnPort}?transport=tcp\``,
			];
			if (cfg.turn.tls_port > 0) {
				urls.push(`\`turns:\${turnHost}:${cfg.turn.tls_port}?transport=tcp\``);
			}
			serverEntries.push(
				`{ urls: [${urls.join(', ')}], username: ${JSON.stringify(username)}, credential: ${JSON.stringify(credential)} }`
			);
		}

		iceServersExpr = `[\n\t\t\t${serverEntries.join(',\n\t\t\t')},\n\t\t]`;
	} else if (hasExpressTurn) {
		const iceServers = buildExpressTurnIceServers(cfg.expressturn, nowSeconds);
		iceServersExpr = JSON.stringify(iceServers, null, 2).replace(
			/\n/g,
			'\n\t\t'
		);
	}

	const lines = [...prelude];
	if (lines.length > 0) lines.push('');
	lines.push('export const peerServerOptions = {');
	lines.push(`\thost: ${hostExpr},`);
	lines.push(`\tpath: ${pathExpr},`);
	lines.push(`\tport: ${portExpr},`);
	lines.push(`\tsecure: ${secureExpr},`);
	if (iceServersExpr) {
		lines.push('\tconfig: {');
		lines.push(`\t\ticeServers: ${iceServersExpr},`);
		lines.push('\t},');
	}
	lines.push('};');

	return `${lines.join('\n')}\n`;
}

export function createPeerjsOptionsHandler(
	getCfg = () => config.getProperties()
) {
	return (_req, res, next) => {
		const script = buildPeerjsOptionsScript(getCfg());
		if (script === null) {
			next();
			return;
		}

		res.type('application/javascript; charset=utf-8');
		res.set('Cache-Control', 'no-store');
		res.send(script);
	};
}
