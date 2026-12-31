import got from 'got';
import zlib from 'zlib';
import fs from 'fs';

import BinaryFrame from '../public/js/BinaryFrame.js';
import ScoreDAO from '../daos/ScoreDAO.js';
import config from '../modules/config.js';
import { inferInputSpeedFromLevels } from '../public/views/StackRabbit.js';

class Replay {
	constructor(connection, player_idx, game_id_or_url, time_scale = 1) {
		this.connection = connection;
		this.player_idx = player_idx;
		this.game_id_or_url = game_id_or_url;
		this.time_scale = time_scale;
		this.frame_buffer = [];
		this.frame_size = 0;

		// Kept so callers (and tests) can wait until game_stream is set up.
		this.streaming = this.startStreaming();
	}

	async startStreaming() {
		if (typeof this.game_id_or_url === 'string') {
			if (this.game_id_or_url.startsWith('http')) {
				const game_url = this.game_id_or_url;
				this.game_stream = got.stream(game_url);
			} else {
				console.log(`Replay Error: Invalid Game URL: this.game_id_or_url`);
				return;
			}
		} else {
			const game_id = this.game_id_or_url;
			const score_data = await ScoreDAO.getAnonymousScore(game_id);

			if (!score_data) {
				console.log(`Replay Error: No game found for gameid ${game_id}.`);
				return;
			}

			const file_path = score_data.frame_file;

			if (!file_path) {
				console.log(
					`Replay Error: No replay file found for gameid ${game_id}:`,
					score_data
				);
				return;
			}

			// For attribution!
			this.connection.send([
				'setLogin',
				this.player_idx,
				score_data.login || `Player ${this.player_idx + 1}`,
			]);
			this.connection.send([
				'setDisplayName',
				this.player_idx,
				score_data.display_name || `Player ${this.player_idx + 1}`,
			]);
			this.connection.send([
				'setProfileImageURL',
				this.player_idx,
				score_data.profile_image_url,
			]);
			this.connection.send([
				'setCountryCode',
				this.player_idx,
				score_data.country_code,
			]);
			const input_speed = inferInputSpeedFromLevels(
				score_data.start_level,
				score_data.end_level
			);
			this.connection.send([
				'setStackRabbitInputSpeed',
				this.player_idx,
				input_speed,
			]);

			if (config.get('game.frames_bucket')) {
				// data comes from S3
				//https://nestrischamps.s3-us-west-1.amazonaws.com/
				const base_url = `https://${config.get('game.frames_bucket')}.s3-${config.get('game.frames_region')}.amazonaws.com/`;

				this.game_stream = got.stream(`${base_url}${file_path}`);
			} else {
				// data comes from local file
				const file_stream = fs.createReadStream(file_path);
				const gunzip = zlib.createGunzip();

				// pipe() does not forward errors, so a missing or unreadable
				// file would otherwise be an uncaught exception.
				file_stream.on('error', err => gunzip.destroy(err));
				this.game_stream = file_stream.pipe(gunzip);
			}
		}

		this.game_stream.on('error', err => {
			console.log(
				`Replay Error: could not read replay ${this.game_id_or_url}:`,
				err.message
			);
		});

		this.game_stream.on('readable', () => {
			/* eslint-disable no-constant-condition */
			do {
				if (!this.frame_size) {
					const buf = this.game_stream.read(1);

					if (buf === null) {
						console.warn(`warning: getting null buffer when reading one byte`);
						// shouldn't happen but 🤷
						// is this a memory leak? 🤔
						return;
					}

					if (!buf.length) {
						break;
					}

					const b = new Uint8Array(buf);
					const frame_size = BinaryFrame.getFrameSize(b);

					if (frame_size) {
						this.frame_size = frame_size;
						this.game_stream.unshift(buf);
						console.info(`Found frame size ${this.frame_size}`);
						continue;
					} else {
						// unknown version, do nothing
						// is this a memory leak? 🤔
						console.warn(
							`warning: unknown version in replay file ${this.game_id_or_url}: ${b[0].toString(2)}`
						);
						return;
					}
				}

				const buf = this.game_stream.read(this.frame_size);

				if (buf === null) {
					return; // done!!
				}

				if (buf.length < this.frame_size) {
					this.game_stream.unshift(buf);
					break;
				}

				if (!this.start_time) {
					// Parsing the whole is not needed just to get ctime
					// but we do it to nothandle another buffer to uint array conversion here 🤷

					const data = BinaryFrame.parse(buf);

					this.start_time = Date.now();
					this.start_ctime = data.ctime;
				}

				this.frame_buffer.push(buf);

				this.sendNextFrame();
			} while (true);

			this.game_stream.read(0);
		});

		// TODO: Error handling close handling on source and target, etc...
	}

	sendNextFrame() {
		if (this.send_timeout) return;
		if (this.frame_buffer.length <= 0) return;

		let frame = new Uint8Array(this.frame_buffer.shift());

		if (this.player_idx >= 8 && BinaryFrame.getFrameVersion(frame) < 4) {
			// the current frame version supports up to 8 players
			// so if the replay is older than that and we're trying to replay for a higher player index
			// we need to update the frame version
			const data = BinaryFrame.parse(frame);

			frame = BinaryFrame.encode(data);
		}

		BinaryFrame.setPlayerIndex(frame, this.player_idx);

		const tdiff = Math.round(
			(BinaryFrame.getCTime(frame) - this.start_ctime) / this.time_scale
		);
		const frame_tick = this.start_time + tdiff;
		const now = Date.now();

		const send_delay = Math.max(0, frame_tick - now);

		this.send_timeout = setTimeout(() => {
			this.send_timeout = null;
			this.connection.send(frame);
			this.sendNextFrame();
		}, send_delay);
	}
}

export default Replay;
