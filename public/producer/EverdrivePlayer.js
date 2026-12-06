import { Player } from './Player.js';

import EDGameTracker from './EDGameTracker.js';
import {
	ED_V5_SLICE_FRAME_SIZE,
	V5SliceAssembler,
	decodeEDPacket,
} from '../js/MemoryFrame.js';

export class EverdrivePlayer extends Player {
	constructor(config, num = null) {
		super(config, num);

		this.sliceAssembler = new V5SliceAssembler();
		this.gameTracker = new EDGameTracker();
		this.gameTracker.addEventListener('frame', this.handleFrame);

		this.connect();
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
