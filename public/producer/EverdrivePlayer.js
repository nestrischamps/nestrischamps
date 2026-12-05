import { Player } from './Player.js';

import EDGameTracker from './EDGameTracker.js';
import { decodeEDPacket } from '../js/MemoryFrame.js';

export class EverdrivePlayer extends Player {
	constructor(config, num = null) {
		super(config, num);

		this.gameTracker = new EDGameTracker();
		this.gameTracker.addEventListener('frame', this.handleFrame);

		this.connect();
	}

	processFrame(frameBuffer) {
		return this.gameTracker.processFrame(decodeEDPacket(frameBuffer));
	}
}
