import convict from 'convict';

// Define a strict boolean loader
convict.addFormats({
	'boolean-string': {
		validate: val => {
			// This will now see "foo" because coerce passed it through
			if (typeof val !== 'boolean') {
				throw new Error('must be a boolean-like value (true, false, 0, 1)');
			}
		},
		coerce: val => {
			if (/^(true|1)$/i.test(String(val))) return true;
			if (/^(false|0)$/i.test(String(val))) return false;

			// Return the original value (e.g., "foo") so validate() can kill the process
			return val;
		},
	},
	'optional-boolean-string': {
		validate: val => {
			if (val !== null && typeof val !== 'boolean') {
				throw new Error(
					'must be empty or a boolean-like value (true, false, 0, 1)'
				);
			}
		},
		coerce: val => {
			if (val === '' || val === null || val === undefined) return null;
			if (/^(true|1)$/i.test(String(val))) return true;
			if (/^(false|0)$/i.test(String(val))) return false;

			return val;
		},
	},
});

const config = convict({
	db: {
		url: {
			doc: 'Database connection string URL',
			format: String,
			default: '',
			env: 'DATABASE_URL',
		},
	},
	auth: {
		discord: {
			client_id: {
				doc: 'Discord OAuth Client ID',
				format: String,
				default: '',
				env: 'DISCORD_CLIENT_ID',
			},
			client_secret: {
				doc: 'Discord OAuth Client Secret',
				format: String,
				default: '',
				env: 'DISCORD_CLIENT_SECRET',
			},
		},
		google: {
			client_id: {
				doc: 'Google OAuth Client ID',
				format: String,
				default: '',
				env: 'GOOGLE_AUTH_CLIENT_ID',
			},
			client_secret: {
				doc: 'Google OAuth Client Secret',
				format: String,
				default: '',
				env: 'GOOGLE_AUTH_CLIENT_SECRET',
			},
			redirect_url: {
				doc: 'Google OAuth Redirect URL',
				format: String,
				default: '',
				env: 'GOOGLE_AUTH_REDIRECT_URL',
			},
		},
		twitch: {
			client_id: {
				doc: 'Twitch OAuth Client ID',
				format: String,
				default: '',
				env: 'TWITCH_CLIENT_ID',
			},
			client_secret: {
				doc: 'Twitch OAuth Client Secret',
				format: String,
				default: '',
				env: 'TWITCH_CLIENT_SECRET',
			},
			chat_enabled: {
				doc: 'Enable Twitch Chat integration',
				format: 'boolean-string',
				default: false,
				env: 'TWITCH_CHAT_ENABLED',
			},
		},
	},
	server: {
		port: {
			doc: 'The port to bind.',
			format: 'port',
			default: 5000,
			env: 'PORT',
		},
		is_public: {
			doc: 'Flag indicating if the server is running publicly.',
			format: 'boolean-string',
			default: false,
			env: 'IS_PUBLIC_SERVER',
		},
		session_secret: {
			doc: 'Secret used for cookie session encryption.',
			format: String,
			default: '',
			env: 'SESSION_SECRET',
		},
		tls_cert: {
			doc: 'Path to TLS Certificate',
			format: String,
			default: '',
			env: 'TLS_CERT',
		},
		tls_key: {
			doc: 'Path to TLS Key',
			format: String,
			default: '',
			env: 'TLS_KEY',
		},
		in_script: {
			doc: 'Flag indicating if running from a script',
			format: 'boolean-string',
			default: false,
			env: 'IN_SCRIPT',
		},
		max_page: {
			doc: 'Maximum page size allowed for pagination',
			format: 'nat',
			default: 100,
			env: 'SERVER_MAX_PAGE',
		},
	},
	game: {
		save_frames: {
			doc: 'Whether to save game frames or not (0 to disable)',
			format: 'boolean-string', // Note: FF_SAVE_GAME_FRAMES !== '0' implies if it is '0', it's false, else true
			default: true,
			env: 'FF_SAVE_GAME_FRAMES',
		},
		frames_bucket: {
			doc: 'S3 bucket for game frames',
			format: String,
			default: '',
			env: 'GAME_FRAMES_BUCKET',
		},
		frames_region: {
			doc: 'S3 region for game frames',
			format: String,
			default: '',
			env: 'GAME_FRAMES_REGION',
		},
		frames_baseurl: {
			doc: 'Base URL for game frames',
			format: String,
			default: '',
			env: 'GAME_FRAMES_BASEURL',
		},
	},
	local_users: {
		allow_import: {
			doc: 'Allow importing local users from CSV',
			format: 'boolean-string',
			default: false,
			env: 'LOCAL_USERS_ALLOW_IMPORT',
		},
		csv_url: {
			doc: 'URL of the CSV to import users from',
			format: String,
			default: '',
			env: 'LOCAL_USERS_CSV_URL',
		},
		refresh_interval: {
			doc: 'Interval (in seconds) to refresh local users',
			format: 'nat',
			default: 0,
			env: 'LOCAL_USERS_REFRESH',
		},
	},
	peerjs: {
		host: {
			doc: 'Browser-facing PeerJS host (empty = auto from window.location.hostname when self-hosted)',
			format: String,
			default: '',
			env: 'PEERJS_HOST',
		},
		port: {
			doc: 'Browser-facing PeerJS port (0 = default 443/80 when self-hosted)',
			format: 'port',
			default: 0,
			env: 'PEERJS_PORT',
		},
		path: {
			doc: 'PeerJS server mount path (e.g. /peerjs)',
			format: String,
			default: '/',
			env: 'PEERJS_PATH',
		},
		secure: {
			doc: 'Force TLS for browser PeerJS connections (empty = auto from window.location.protocol)',
			format: 'optional-boolean-string',
			default: null,
			env: 'PEERJS_SECURE',
		},
	},
	turn: {
		host: {
			doc: 'Browser-facing STUN/TURN host (empty = auto from window.location.hostname when enabled)',
			format: String,
			default: '',
			env: 'TURN_HOST',
		},
		port: {
			doc: 'STUN/TURN port (e.g. 3478)',
			format: 'port',
			default: 0,
			env: 'TURN_PORT',
		},
		tls_port: {
			doc: 'Optional TURNS (TLS) port (e.g. 5349)',
			format: 'port',
			default: 0,
			env: 'TURN_TLS_PORT',
		},
		secret: {
			doc: 'Shared static-auth-secret for coturn HMAC-SHA1 time-limited credentials',
			format: String,
			default: '',
			env: 'TURN_SECRET',
		},
		username: {
			doc: 'Base username embedded in time-limited coturn credentials',
			format: String,
			default: 'nestrischamps',
			env: 'TURN_USERNAME',
		},
		ttl: {
			doc: 'TTL in seconds for generated coturn credentials',
			format: 'nat',
			default: 86400,
			env: 'TURN_TTL',
		},
	},
	expressturn: {
		secret_key: {
			doc: 'Secret key for Expressturn',
			format: String,
			default: '',
			env: 'EXPRESSTURN_SECRET_KEY',
		},
		username: {
			doc: 'Username for Expressturn',
			format: String,
			default: '',
			env: 'EXPRESSTURN_USERNAME',
		},
	},
});

config.validate({ allowed: 'strict' });

export default config;
