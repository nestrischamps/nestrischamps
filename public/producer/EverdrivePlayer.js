import { Player } from './Player.js';

import EDGameTracker from './EDGameTracker.js';
import {
	ED_V5_SLICE_FRAME_SIZE,
	V5SliceAssembler,
	decodeEDPacket,
} from '../js/MemoryFrame.js';

function slotToTag(playerIndex) {
	if (!Number.isInteger(playerIndex) || playerIndex < 0) return null;
	if (playerIndex < 9) return String(playerIndex + 1);
	if (playerIndex < 35) return String.fromCharCode(65 + (playerIndex - 9));
	return null;
}

export class EverdrivePlayer extends Player {
	#lastPushedTag = null;

	constructor(config, num = null, { edClient = null } = {}) {
		super(config, num);

		this.edClient = edClient;
		this.sliceAssembler = new V5SliceAssembler();
		this.gameTracker = new EDGameTracker();
		this.gameTracker.addEventListener('frame', this.handleFrame);

		const origMakePlayer = this.API.makePlayer;
		this.API.makePlayer = (player_index, view_meta) => {
			origMakePlayer(player_index, view_meta);
			this.#syncAutoPlayerTag();
		};

		const origDropPlayer = this.API.dropPlayer;
		this.API.dropPlayer = () => {
			origDropPlayer();
			this.#lastPushedTag = null;
			if (this.edClient?.getCapabilities().can_set_player_tag) {
				this.edClient.sendPlayerTag(0).catch(() => {});
			}
		};

		this.API.setSeed = async seedHex => {
			try {
				if (!this.edClient) {
					throw new Error('EverDrive client not attached');
				}
				const res = await this.edClient.sendSeed(seedHex);
				if (res?.coalesced) return;
				this.send(['consoleAck', 'setSeed', { ok: true, seed: seedHex }]);
			} catch (err) {
				this.send([
					'consoleAck',
					'setSeed',
					{ ok: false, seed: seedHex, reason: err.message },
				]);
			}
		};

		this.API.setPlayerTag = async tag => {
			try {
				if (!this.edClient) {
					throw new Error('EverDrive client not attached');
				}
				const res = await this.edClient.sendPlayerTag(tag);
				if (res?.coalesced) return;
				this.send(['consoleAck', 'setPlayerTag', { ok: true, tag }]);
			} catch (err) {
				this.send([
					'consoleAck',
					'setPlayerTag',
					{ ok: false, tag, reason: err.message },
				]);
			}
		};

		this.API.sendInput = async mask => {
			try {
				if (!this.edClient) {
					throw new Error('EverDrive client not attached');
				}
				await this.edClient.sendInput(mask);
				this.send(['consoleAck', 'sendInput', { ok: true, mask }]);
			} catch (err) {
				this.send([
					'consoleAck',
					'sendInput',
					{ ok: false, mask, reason: err.message },
				]);
			}
		};

		this.edClient?.addEventListener(
			'capabilities_changed',
			({ detail: caps }) => {
				this.sendCapabilities();
				if (!caps?.can_set_player_tag) {
					this.#lastPushedTag = null;
					return;
				}
				this.#syncAutoPlayerTag();
			}
		);

		this.edClient?.addEventListener('reset', () => {
			this.#lastPushedTag = null;
		});

		this.connect();
	}

	#syncAutoPlayerTag() {
		if (!this.edClient || !this.is_player || this.player_index == null) return;
		const caps = this.edClient.getCapabilities();
		if (!caps.can_set_player_tag) return;
		const tag = slotToTag(this.player_index);
		if (!tag || this.#lastPushedTag === tag) return;
		this.#lastPushedTag = tag;
		this.edClient.sendPlayerTag(tag).catch(() => {
			if (this.#lastPushedTag === tag) {
				this.#lastPushedTag = null;
			}
		});
	}

	getCapabilities() {
		if (this.edClient) {
			return {
				...this.edClient.getCapabilities(),
				remote_calibration: false,
			};
		}
		return {
			capture_type: 'everdrive',
			protocol: null,
			firmware_gen: null,
			remote_calibration: false,
			can_set_seed: false,
			can_set_player_tag: false,
			can_send_input: false,
		};
	}

	resetCaptureState() {
		this.sliceAssembler.reset();
	}

	processFrame(frameBuffer) {
		const mem =
			frameBuffer.length === ED_V5_SLICE_FRAME_SIZE
				? this.sliceAssembler.applyPacket(frameBuffer)
				: decodeEDPacket(frameBuffer);

		return this.gameTracker.processFrame(mem);
	}
}
