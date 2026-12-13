import { describe, it, expect } from '@jest/globals';
import {
	analyzeScoreRegion,
	getBrightnessAssessment,
} from '../public/producer/calibration.js';

function makeScoreImageData(width, height, fillFn) {
	const data = new Uint8ClampedArray(width * height * 4);

	for (let i = 0; i < width * height; i++) {
		const [r, g, b] = fillFn(i, width * height);
		const offset = i << 2;
		data[offset] = r;
		data[offset + 1] = g;
		data[offset + 2] = b;
		data[offset + 3] = 255;
	}

	return { width, height, data };
}

describe('analyzeScoreRegion & getBrightnessAssessment', () => {
	it('recommends 1.00 for a clean active-splitter feed and flags 1.75 as too_bright', () => {
		const img = makeScoreImageData(50, 10, (i, total) =>
			i < total * 0.6 ? [8, 8, 8] : [235, 235, 235]
		);

		const analysis = analyzeScoreRegion(img);

		expect(analysis.blackLevel).toBe(8);
		expect(analysis.whiteLevel).toBe(235);
		expect(analysis.recommendedBrightness).toBe(1);
		expect(getBrightnessAssessment(analysis, 1, 1).status).toBe('ok');
		expect(getBrightnessAssessment(analysis, 1.75, 1).status).toBe(
			'too_bright'
		);
	});

	it('recommends 1.10 for a slightly dim active splitter and flags 1.75 as too_bright', () => {
		const img = makeScoreImageData(50, 10, (i, total) =>
			i < total * 0.6 ? [10, 10, 10] : [210, 210, 210]
		);

		const analysis = analyzeScoreRegion(img);

		expect(analysis.recommendedBrightness).toBe(1.1);
		expect(getBrightnessAssessment(analysis, 1.1, 1).status).toBe('ok');
		expect(getBrightnessAssessment(analysis, 1.75, 1).status).toBe(
			'too_bright'
		);
	});

	it('recommends 1.75 for an attenuated passive Y-splitter feed', () => {
		const img = makeScoreImageData(50, 10, (i, total) =>
			i < total * 0.6 ? [10, 10, 10] : [135, 135, 135]
		);

		const analysis = analyzeScoreRegion(img);

		expect(analysis.recommendedBrightness).toBe(1.75);
		expect(getBrightnessAssessment(analysis, 1, 1).status).toBe('too_dark');
		expect(getBrightnessAssessment(analysis, 1.75, 1).status).toBe('ok');
	});

	it('ignores isolated hot-pixel noise spikes when estimating whiteLevel', () => {
		const img = makeScoreImageData(50, 10, (i, total) => {
			if (i < total * 0.6) return [10, 10, 10];
			if (i >= total * 0.98) return [255, 255, 255];
			return [135, 135, 135];
		});

		const analysis = analyzeScoreRegion(img);

		expect(analysis.whiteLevel).toBe(135);
		expect(analysis.recommendedBrightness).toBe(1.75);
	});

	it('returns null recommendation for blank/black or flat low-contrast regions', () => {
		const allBlack = makeScoreImageData(20, 10, () => [10, 10, 10]);
		const blackAnalysis = analyzeScoreRegion(allBlack);

		expect(blackAnalysis.recommendedBrightness).toBeNull();
		expect(getBrightnessAssessment(blackAnalysis, 1, 1).status).toBe('unknown');

		const flatGrey = makeScoreImageData(20, 10, (i, total) =>
			i < total * 0.5 ? [115, 115, 115] : [125, 125, 125]
		);
		expect(analyzeScoreRegion(flatGrey).recommendedBrightness).toBeNull();
	});

	it('clamps recommendedBrightness to 2.50 on very dark captures', () => {
		const veryDark = makeScoreImageData(50, 10, (i, total) =>
			i < total * 0.6 ? [5, 5, 5] : [70, 70, 70]
		);

		expect(analyzeScoreRegion(veryDark).recommendedBrightness).toBe(2.5);
	});

	it('flags elevated black levels as washed_out', () => {
		const washedOut = makeScoreImageData(50, 10, (i, total) =>
			i < total * 0.6 ? [45, 45, 45] : [210, 210, 210]
		);

		const analysis = analyzeScoreRegion(washedOut);

		expect(analysis.blackLevel).toBe(45);
		expect(getBrightnessAssessment(analysis, 1.1, 1).status).toBe('washed_out');
	});
});
