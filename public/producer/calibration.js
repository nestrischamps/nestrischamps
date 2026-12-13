import { luma } from './image_tools.js';

export function flood(
	img_data,
	[startX, startY],
	color = [0, 0, 0],
	tolerance = 25
) {
	console.log({
		msg: 'Initiating flood-fill',
		startX,
		startY,
	});

	const squared_tolerance = tolerance * tolerance;

	const seen = new Array(img_data.width)
		.fill()
		.map(_ => new Array(img_data.height).fill());

	function check(x, y) {
		const start_index = 4 * (y * img_data.width + x);
		const data = img_data.data;
		return (
			Math.pow(data[start_index + 0] - color[0], 2) < squared_tolerance &&
			Math.pow(data[start_index + 1] - color[1], 2) < squared_tolerance &&
			Math.pow(data[start_index + 2] - color[2], 2) < squared_tolerance
		);
	}

	function handled(x, y) {
		return seen[x][y] !== undefined;
	}

	if (!check(startX, startY)) {
		// Unfortunate failure to even start the flood-fill T_T
		// Let's gather more information to make the errors more descriptive, and thus troubleshooting easier

		const start_index = 4 * (startY * img_data.width + startX);
		const data = img_data.data;
		const distances = [
			data[start_index + 0] - color[0],
			data[start_index + 1] - color[1],
			data[start_index + 2] - color[2],
		];
		const squared_distances = distances.map(d => d * d);

		const error_data = {
			msg: 'Starting point does not match color',
			target: color,
			selected: [
				data[start_index + 0],
				data[start_index + 1],
				data[start_index + 2],
			],
			tolerance,
			distances,
			euclidian_distance: Math.sqrt(
				squared_distances.reduce((acc, v) => acc + v, 0)
			),
			squared_tolerance,
			squared_distances,
		};

		console.error(JSON.stringify(error_data, null, 2));

		throw new Error(error_data.msg, {
			cause: error_data,
		});
	}

	function maybeAddToQueue(tx, ty) {
		if (tx < 0 || tx >= img_data.width) return;
		if (ty < 0 || ty >= img_data.height) return;

		if (!handled(tx, ty)) {
			queue.push([tx, ty]);
		}
	}

	const queue = [[startX, startY]];

	while (queue.length) {
		const [x, y] = queue.shift();
		if (handled(x, y)) continue;

		seen[x][y] = check(x, y);

		if (!seen[x][y]) continue;

		maybeAddToQueue(x - 1, y);
		maybeAddToQueue(x + 1, y);
		maybeAddToQueue(x, y - 1);
		maybeAddToQueue(x, y + 1);
	}

	return seen;
}

export function getFieldCoordinates(
	img_data,
	startPoint,
	color = [0, 0, 0],
	tolerance = 25
) {
	const result = flood(img_data, startPoint, color, tolerance);

	const [top, left, bottom, right] = result.reduce(
		([t, l, b, r], column, x) => {
			column.forEach((isBlack, y) => {
				if (isBlack) {
					if (x < l) l = x;
					if (x > r) r = x;
					if (y < t) t = y;
					if (y > b) b = y;
				}
			});
			return [t, l, b, r];
		},
		[Infinity, Infinity, -1, -1]
	);

	return [left, top, right - left + 1, bottom - top + 1];
}

export function getCaptureCoordinates(
	reference_size,
	ideal_field_w_border_xywh,
	field_w_border_xywh
) {
	const scaleX = field_w_border_xywh[2] / ideal_field_w_border_xywh[2];
	const scaleY = field_w_border_xywh[3] / ideal_field_w_border_xywh[3];

	return [
		field_w_border_xywh[0] - ideal_field_w_border_xywh[0] * scaleX,
		field_w_border_xywh[1] - ideal_field_w_border_xywh[1] * scaleY,
		scaleX * reference_size[0],
		scaleY * reference_size[1],
	];
}

const TARGET_WHITE_LUMA = 235;
let scoreSampleCanvas = null;
let scoreSampleCtx = null;

function percentileFromHistogram(hist, total, p) {
	const threshold = Math.ceil(total * p);
	let cumulative = 0;

	for (let i = 0; i < 256; i++) {
		cumulative += hist[i];
		if (cumulative >= threshold) {
			return i;
		}
	}

	return 255;
}

export function analyzeScoreRegion(imgData) {
	if (!imgData?.data || !imgData.width || !imgData.height) {
		return { blackLevel: 0, whiteLevel: 0, recommendedBrightness: null };
	}

	const totalPixels = imgData.width * imgData.height;
	const data = imgData.data;
	const hist = new Uint32Array(256);

	for (let i = 0; i < totalPixels; i++) {
		const offset = i << 2;
		const y = Math.min(
			255,
			Math.max(
				0,
				Math.round(luma(data[offset], data[offset + 1], data[offset + 2]))
			)
		);
		hist[y]++;
	}

	const blackLevel = percentileFromHistogram(hist, totalPixels, 0.15);
	const whiteLevel = percentileFromHistogram(hist, totalPixels, 0.95);

	if (whiteLevel < 40 || whiteLevel - blackLevel < 25) {
		return { blackLevel, whiteLevel, recommendedBrightness: null };
	}

	const rawGain = TARGET_WHITE_LUMA / whiteLevel;
	const rounded = Math.round(rawGain * 20) / 20;
	const recommendedBrightness = Math.min(2.5, Math.max(1, rounded));

	return { blackLevel, whiteLevel, recommendedBrightness };
}

export function getBrightnessAssessment(
	analysis,
	brightness = 1,
	contrast = 1
) {
	if (!analysis || analysis.recommendedBrightness === null) {
		return { status: 'unknown', message: null };
	}

	const contrasted = ((analysis.whiteLevel / 255 - 0.5) * contrast + 0.5) * 255;
	const effectiveWhite = contrasted * brightness;

	if (
		analysis.whiteLevel >= 195 &&
		brightness >= 1.25 &&
		effectiveWhite >= 275
	) {
		return {
			status: 'too_bright',
			message: `Signal is already bright — Brightness looks too high and may clip colors (suggested: ${analysis.recommendedBrightness.toFixed(2)}).`,
		};
	}

	if (effectiveWhite < 185) {
		return {
			status: 'too_dark',
			message: `Capture looks dark — try raising Brightness (suggested: ${analysis.recommendedBrightness.toFixed(2)}).`,
		};
	}

	if (analysis.blackLevel >= 35 && contrast <= 1.05) {
		return {
			status: 'washed_out',
			message: `Black level looks elevated (${analysis.blackLevel}) — try increasing Contrast slightly or check capture card color range.`,
		};
	}

	return { status: 'ok', message: null };
}

export function analyzeScoreFromVideo(video, crop) {
	if (typeof document === 'undefined' || !video || !crop) {
		return null;
	}

	const srcW = video.videoWidth || video.width || 0;
	const srcH = video.videoHeight || video.height || 0;

	if (!srcW || !srcH || crop.w <= 0 || crop.h <= 0) {
		return null;
	}

	const sx = Math.max(0, Math.floor(crop.x));
	const sy = Math.max(0, Math.floor(crop.y));
	const sw = Math.min(srcW - sx, Math.round(crop.w));
	const sh = Math.min(srcH - sy, Math.round(crop.h));

	if (sw <= 0 || sh <= 0) {
		return null;
	}

	if (!scoreSampleCanvas) {
		scoreSampleCanvas = document.createElement('canvas');
		scoreSampleCtx = scoreSampleCanvas.getContext('2d', {
			alpha: false,
			willReadFrequently: true,
		});
		scoreSampleCtx.imageSmoothingEnabled = false;
	}

	if (scoreSampleCanvas.width !== sw || scoreSampleCanvas.height !== sh) {
		scoreSampleCanvas.width = sw;
		scoreSampleCanvas.height = sh;
		scoreSampleCtx.imageSmoothingEnabled = false;
	}
	scoreSampleCtx.filter = 'none';
	scoreSampleCtx.drawImage(video, sx, sy, sw, sh, 0, 0, sw, sh);

	return analyzeScoreRegion(scoreSampleCtx.getImageData(0, 0, sw, sh));
}
