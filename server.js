import { WebSocketServer } from 'ws';
import { Server } from 'http';
import { createServer } from 'https';
import { readFileSync } from 'fs';

import './modules/expressturn.js'; // conditionnaly sets up peerjs server options

import app from './modules/app.js';
import config from './modules/config.js';

const hasTls = Boolean(
	config.get('server.tls_key') && config.get('server.tls_cert')
);

let server;

if (hasTls) {
	const options = {
		key: readFileSync(config.get('server.tls_key')),
		cert: readFileSync(config.get('server.tls_cert')),
	};
	server = createServer(options, app);
} else if (config.get('server.tls_key') || config.get('server.tls_cert')) {
	throw new Error('HTTPS requires both TLS_KEY and TLS_CERT');
} else {
	server = Server(app);
}

const wss = new WebSocketServer({
	clientTracking: false,
	noServer: true,
});

import websocketInitializer from './routes/websocket.js';

websocketInitializer(server, wss);

const port = config.get('server.port');
server.listen(port, () => {
	const protocol = hasTls ? 'https' : 'http';
	console.log(`NESTrisChamps listening on ${protocol}://localhost:${port}`);
});

const shutdown = () => {
	server.close(() => process.exit(0));
	server.closeAllConnections();
	setTimeout(() => process.exit(0), 1000).unref();
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
