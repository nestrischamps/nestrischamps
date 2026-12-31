import BaseGame from '/views/BaseGame.js';
import QueryString from '/js/QueryString.js';
import BinaryFrame from '/js/BinaryFrame.js';
import { MemoryFrameProjector } from '/js/MemoryFrame.js';
import { peek } from '/views/utils.js';
import {
	MIN_PLAYBACK_SPEED,
	buildPieceEvalOrder,
	findAdjacentMistakePieceIndex,
	findClearFrame,
	formatPlaybackSpeed,
	getMistakePieceIndices,
} from '/views/replay_nav.js';
import StackRabbit, {
	DEFAULT_EXPECTIMAX_DEPTH,
	inferReplayInputSpeed,
	isValidInputSpeed,
	isValidAggressionLevel,
	parseExpectimaxDepth,
	parseTimeBudgetMs,
	buildMoveParams,
} from '/views/StackRabbit.js';

function noop() {}

let manageReplay = noop;

const URL_REPLAY_RE = /^\/replay\/([a-z0-9_-]+)\/((\d+)(-(\d+)){0,4})/;

const urlRegexMatch = document.location.pathname.match(URL_REPLAY_RE);

const REPLAY_SPEED_OPTIONS = [
	'das',
	'10',
	'12',
	'13',
	'14',
	'15',
	'18',
	'20',
	'24',
	'30',
];

function formatSpeedLabel(speed) {
	return speed === 'das' ? 'DAS' : `${speed.replace('_', '.')} Hz`;
}

// Replay constants (i.e. one-off query-string tunables)
const autoplay = QueryString.get('autoplay') != '0',
	start_ts = (() => {
		const value = QueryString.get('ts');
		return /^[1-9]\d+$/.test(value) ? parseInt(value, 10) : 0;
	})(),
	useStackRabbit = QueryString.get('srabbit') !== '0',
	srabbit_rate_param = QueryString.get('srabbit_rate'),
	srabbit_input_speed_param = (() => {
		const value = QueryString.get('srabbit_input_speed');
		return isValidInputSpeed(value) ? value : null;
	})(),
	srabbit_depth = (() => {
		const value =
			QueryString.get('srabbit_depth') ??
			QueryString.get('srabbit_playout_length');
		return parseExpectimaxDepth(value, DEFAULT_EXPECTIMAX_DEPTH);
	})(),
	srabbit_time_budget = parseTimeBudgetMs(
		QueryString.get('srabbit_time_budget')
	),
	srabbit_aggression = (() => {
		const value = QueryString.get('srabbit_aggression');
		return isValidAggressionLevel(value) ? value : 'safe';
	})(),
	use_piece_stats = QueryString.get('use_piece_stats') === '1';

// Playback tracking variables
let playing = false,
	time_scale = (() => {
		const value = QueryString.get('speed');
		return /^[12345]$/.test(value) ? parseInt(value, 10) : 1;
	})(),
	games,
	reference_game,
	reference_frame,
	refs,
	start_ctime,
	start_time,
	showFrame,
	play_timeout,
	srabbit_rate = false,
	stackRabbit = null,
	copy_reset_timeout = null,
	last_mistake_piece_count = -1;

export async function getReplayGame(gameid) {
	const game_url = `/api/games/${gameid}`;
	console.log(`Fetching game data for gameid ${gameid}`);

	const gamedata_res = await fetch(game_url);
	const gamedata = await gamedata_res.json();

	if (!gamedata.frame_url) {
		return { gamedata };
	}

	console.log(`Fetching game file at url ${gamedata.frame_url}`);
	const response = await fetch(gamedata.frame_url);
	const blob = await response.blob();
	const buffer = new Uint8Array(await blob.arrayBuffer());
	const version = BinaryFrame.getFrameVersion(buffer);
	const frame_size = BinaryFrame.getFrameSize(buffer);

	console.log({
		header: buffer[0].toString(2).padStart(8, '0'),
		version,
		frame_size,
	});

	const game = new BaseGame({
		usePieceStats: use_piece_stats,
		seekableFrames: true,
	});
	game._gameid = gameid; // game has a client id, this records the server id too, can be used later on

	const projector = version === 5 ? new MemoryFrameProjector() : null;
	const then = Date.now();
	let idx = 0;

	console.log(`Populating game`);
	while (idx < buffer.length) {
		const binary_frame = buffer.slice(idx, idx + frame_size);
		let frame_data = BinaryFrame.parse(binary_frame);
		if (projector) {
			frame_data = projector.project(frame_data);
		}
		game.setFrame(frame_data);
		idx += frame_size;
	}

	console.log(
		`Done parsing game ${gameid} with ${game.frames.length} frames in ${
			Date.now() - then
		}ms.`
	);

	return {
		gamedata,
		game,
	};
}

async function loadStackRabbitWorker() {
	stackRabbit = new StackRabbit();
	await stackRabbit.ready;
}

async function startReplay(_showFrame, { defaultSrabbitRate = false } = {}) {
	showFrame = _showFrame;
	srabbit_rate =
		useStackRabbit &&
		(srabbit_rate_param === null
			? Boolean(defaultSrabbitRate)
			: srabbit_rate_param === '1');

	const gameids = urlRegexMatch[2].split('-');
	const tasks = gameids.map(getReplayGame);

	if (useStackRabbit) {
		tasks.push(loadStackRabbitWorker());
	}

	const games_res = await Promise.all(tasks);

	if (useStackRabbit) {
		games_res.pop(); // remove the worker init task result
	}

	games = games_res.map(res => res.game);
	games.forEach(game => {
		game._srabbit_input_speed = inferReplayInputSpeed(
			game,
			srabbit_input_speed_param
		);
	});

	// sort by duration descending to find the longest game
	reference_game = [...games].sort((a, b) => b.duration - a.duration)[0];

	const game_duration =
		peek(reference_game.frames).raw.ctime - reference_game.frames[0].raw.ctime;

	refs = addReplayControl();

	refs.playhead.min = 0;
	refs.playhead.max = game_duration;
	refs.playhead.step = 1;
	refs.playhead.value = 0;

	console.log('start_ts', start_ts);

	reference_frame =
		start_ts <= 0
			? reference_game.frames[0]
			: reference_game.getFrameAtElapsed(start_ts);

	if (useStackRabbit) {
		const startPieceIdx =
			start_ts > 0 ? Math.max(0, reference_frame.pieces.length - 1) : 0;
		computeStackRabbitRecommendations(startPieceIdx);
	}

	refs.playhead.onclick = () => {
		pause();
	};
	refs.playhead.onchange = () => {
		doFrame(parseInt(refs.playhead.value, 10));
	};

	refs.play.onclick = play;
	refs.pause.onclick = pause;
	refs.prevframe.onclick = prevFrame;
	refs.nextframe.onclick = nextFrame;
	refs.prevpiece.onclick = getPrevByType('pieces');
	refs.nextpiece.onclick = getNextByType('pieces');
	refs.prevclear.onclick = getPrevByType('clears');
	refs.nextclear.onclick = getNextByType('clears');
	if (refs.prevmistake) refs.prevmistake.onclick = prevMistake;
	if (refs.nextmistake) refs.nextmistake.onclick = nextMistake;
	refs.slower.onclick = slower;
	refs.faster.onclick = faster;
	refs.getlink.onclick = getLink;
	updateSpeedControls();

	if (refs.srabbit_speed) {
		refs.srabbit_speed.onchange = () => {
			const url = new URL(document.location.href);
			if (refs.srabbit_speed.value) {
				url.searchParams.set('srabbit_input_speed', refs.srabbit_speed.value);
			} else {
				url.searchParams.delete('srabbit_input_speed');
			}
			const elapsed = getElapsedFromReference(reference_frame);
			if (elapsed >= 10) {
				url.searchParams.set('ts', elapsed);
			}
			document.location.href = url.toString();
		};
	}

	registerKeybinds();

	if (autoplay) {
		play();
	} else {
		pause();
	}
}

function registerKeybinds() {
	document.addEventListener('keydown', event => {
		// leave browser and OS shortcuts alone
		if (event.ctrlKey || event.metaKey) return;
		if (event.target?.tagName === 'SELECT') return;

		const keyName = event.key;

		// > faster, < slower
		switch (keyName) {
			case '>':
				refs.faster.click();
				break;
			case '<':
				refs.slower.click();
				break;
			case 'ArrowRight':
				if (event.shiftKey) {
					refs.nextclear.click();
				} else if (event.altKey) {
					refs.nextframe.click();
				} else {
					refs.nextpiece.click();
				}
				break;
			case 'ArrowLeft':
				if (event.shiftKey) {
					refs.prevclear.click();
				} else if (event.altKey) {
					refs.prevframe.click();
				} else {
					refs.prevpiece.click();
				}
				break;
			case 'b':
				if (event.altKey) return;
				if (refs.nextmistake && !refs.nextmistake.disabled) {
					refs.nextmistake.click();
				}
				break;
			case 'B':
				if (event.altKey) return;
				if (refs.prevmistake && !refs.prevmistake.disabled) {
					refs.prevmistake.click();
				}
				break;
			case ' ':
				if (playing) {
					refs.pause.click();
				} else {
					refs.play.click();
				}
				break;

			default:
				return;
		}

		// prevent default browser behaviour (scrolling, activating focused button or slider, etc.)
		event.preventDefault();
	});
}

function makeButton(className, text, title) {
	const button = document.createElement('button');
	button.type = 'button';
	button.classList.add(className);
	button.textContent = text;
	if (title) button.title = title;
	return button;
}

function makeDivider() {
	const div = document.createElement('div');
	div.className = 'replay-divider';
	return div;
}

function makeStepper(
	dom_refs,
	{
		prevId,
		nextId,
		label,
		prevText = '‹',
		nextText = '›',
		prevTitle,
		nextTitle,
		className = '',
	}
) {
	const wrap = document.createElement('div');
	wrap.className = className ? `replay-stepper ${className}` : 'replay-stepper';

	const prevBtn = makeButton(prevId, prevText, prevTitle);
	const labelEl = document.createElement('span');
	labelEl.className = 'stepper-label';
	labelEl.textContent = label;
	const nextBtn = makeButton(nextId, nextText, nextTitle);

	dom_refs[prevId] = prevBtn;
	dom_refs[nextId] = nextBtn;

	wrap.append(prevBtn, labelEl, nextBtn);
	return { wrap, labelEl };
}

function addReplayControl() {
	const cssFile = document.createElement('link');
	cssFile.rel = 'stylesheet';
	cssFile.type = 'text/css';
	cssFile.href = '/views/replay.css';
	document.head.appendChild(cssFile);

	const dom_refs = {};

	const container = document.createElement('div');
	container.id = 'replay';

	const replay_buttons = document.createElement('div');
	replay_buttons.className = 'buttons';

	const replay_timeline = document.createElement('div');
	replay_timeline.className = 'timeline';

	// Group 1: transport and playback speed
	const transportGroup = document.createElement('div');
	transportGroup.className = 'replay-group';

	dom_refs.play = makeButton('play', '▶', 'Play (Space)');
	dom_refs.play.classList.add('replay-btn');
	dom_refs.pause = makeButton('pause', '❚❚', 'Pause (Space)');
	dom_refs.pause.classList.add('replay-btn');

	const speedStepper = makeStepper(dom_refs, {
		prevId: 'slower',
		nextId: 'faster',
		label: formatPlaybackSpeed(time_scale),
		prevText: '−',
		nextText: '+',
		prevTitle: 'Slower (<)',
		nextTitle: 'Faster (>)',
		className: 'speed-stepper',
	});
	dom_refs.speed_label = speedStepper.labelEl;
	transportGroup.append(dom_refs.play, dom_refs.pause, speedStepper.wrap);

	// Group 2: paired seek steppers
	const seekGroup = document.createElement('div');
	seekGroup.className = 'replay-group';

	seekGroup.append(
		makeStepper(dom_refs, {
			prevId: 'prevframe',
			nextId: 'nextframe',
			label: 'Frame',
			prevTitle: 'Previous Frame (Alt + ←)',
			nextTitle: 'Next Frame (Alt + →)',
		}).wrap,
		makeStepper(dom_refs, {
			prevId: 'prevpiece',
			nextId: 'nextpiece',
			label: 'Piece',
			prevTitle: 'Previous Piece (←)',
			nextTitle: 'Next Piece (→)',
		}).wrap,
		makeStepper(dom_refs, {
			prevId: 'prevclear',
			nextId: 'nextclear',
			label: 'Clear',
			prevTitle: 'Previous Clear (Shift + ←)',
			nextTitle: 'Next Clear (Shift + →)',
		}).wrap
	);

	if (srabbit_rate) {
		const mistakeStepper = makeStepper(dom_refs, {
			prevId: 'prevmistake',
			nextId: 'nextmistake',
			label: 'Mistake+',
			prevTitle: 'Previous Mistake/Blunder (Shift + B)',
			nextTitle: 'Next Mistake/Blunder (B)',
		});
		const countEl = document.createElement('span');
		countEl.className = 'count';
		countEl.textContent = '0';
		mistakeStepper.labelEl.appendChild(countEl);
		dom_refs.mistake_count = countEl;
		seekGroup.appendChild(mistakeStepper.wrap);
	}

	// Group 3: tools
	const toolsGroup = document.createElement('div');
	toolsGroup.className = 'replay-group';

	if (useStackRabbit) {
		const select = document.createElement('select');
		select.className = 'srabbit_speed';
		select.title = 'StackRabbit input speed';

		const inferredSpeeds = new Set(
			games.map(game => inferReplayInputSpeed(game))
		);
		const autoLabel =
			inferredSpeeds.size === 1
				? `SR: Auto (${formatSpeedLabel([...inferredSpeeds][0])})`
				: 'SR: Auto';

		const autoOption = document.createElement('option');
		autoOption.value = '';
		autoOption.textContent = autoLabel;
		select.appendChild(autoOption);

		const options =
			srabbit_input_speed_param &&
			!REPLAY_SPEED_OPTIONS.includes(srabbit_input_speed_param)
				? [...REPLAY_SPEED_OPTIONS, srabbit_input_speed_param]
				: REPLAY_SPEED_OPTIONS;

		options.forEach(speed => {
			const option = document.createElement('option');
			option.value = speed;
			option.textContent = formatSpeedLabel(speed);
			select.appendChild(option);
		});

		select.value = srabbit_input_speed_param ?? '';
		dom_refs.srabbit_speed = select;
		toolsGroup.appendChild(select);
	}

	dom_refs.getlink = makeButton(
		'getlink',
		'Link',
		'Copy link at current timestamp'
	);
	dom_refs.getlink.classList.add('replay-btn');
	toolsGroup.appendChild(dom_refs.getlink);

	replay_buttons.append(
		transportGroup,
		makeDivider(),
		seekGroup,
		makeDivider(),
		toolsGroup
	);

	const playhead = document.createElement('input');
	playhead.type = 'range';
	replay_timeline.appendChild(playhead);

	dom_refs.playhead = playhead;

	container.appendChild(replay_buttons);
	container.appendChild(replay_timeline);
	document.body.appendChild(container);

	return dom_refs;
}

function play() {
	if (reference_frame === peek(reference_game.frames)) {
		reference_frame = reference_game.frames[0];
	}

	playing = true;
	refs.play.hidden = true;
	refs.pause.hidden = false;

	refs.getlink.disabled = true;
	refs.prevframe.disabled = true;
	refs.nextframe.disabled = true;
	refs.prevpiece.disabled = true;
	refs.nextpiece.disabled = true;
	refs.prevclear.disabled = true;
	refs.nextclear.disabled = true;
	if (refs.prevmistake) refs.prevmistake.disabled = true;
	if (refs.nextmistake) refs.nextmistake.disabled = true;

	// align playback to current time
	const cur_ctime = reference_frame.raw.ctime;
	const cur_time = Date.now();

	start_ctime = reference_game.frames[0].raw.ctime;
	start_time = cur_time - (cur_ctime - start_ctime) / time_scale;

	showNextFrame();
}

function stopPlayback() {
	playing = false;
	refs.play.hidden = false;
	refs.pause.hidden = true;

	refs.getlink.disabled = false;

	play_timeout = clearTimeout(play_timeout);
}

function pause() {
	stopPlayback();
	renderFrame(reference_frame);
}

function nextFrame() {
	const next_frame = reference_game.frames[reference_frame.idx + 1];
	if (next_frame) renderFrame(next_frame);
}

function prevFrame() {
	const prev_frame = reference_game.frames[reference_frame.idx - 1];
	if (prev_frame) renderFrame(prev_frame);
}

function getNextByType(type) {
	return function next() {
		if (reference_frame[type].length >= reference_game[type].length) return;

		let frame_idx = reference_frame.idx;
		while (
			reference_frame[type].length ===
			reference_game.frames[++frame_idx][type].length
		);

		const next_frame = reference_game.frames[frame_idx];
		renderFrame(next_frame);
	};
}

function getPrevByType(type) {
	return function prev() {
		let prev_frame;
		if (reference_frame[type].length <= 1) {
			prev_frame = reference_game.frames[0];
		} else {
			let frame_idx = reference_frame.idx;

			// first go to first frame of current piece count
			while (
				reference_frame[type].length ===
				reference_game.frames[--frame_idx][type].length
			);
			while (
				reference_frame[type].length - 1 ===
				reference_game.frames[--frame_idx][type].length
			);

			prev_frame = reference_game.frames[frame_idx + 1];
		}

		renderFrame(prev_frame);
	};
}

function prevMistake() {
	if (!reference_game || !reference_frame) return;
	const targetIdx = findAdjacentMistakePieceIndex(
		reference_game.pieces,
		reference_frame.pieces.length - 1,
		reference_frame.idx,
		-1
	);
	if (targetIdx < 0) return;
	renderFrame(reference_game.pieces[targetIdx].frame);
}

function nextMistake() {
	if (!reference_game || !reference_frame) return;
	const targetIdx = findAdjacentMistakePieceIndex(
		reference_game.pieces,
		reference_frame.pieces.length - 1,
		reference_frame.idx,
		1
	);
	if (targetIdx < 0) return;
	renderFrame(reference_game.pieces[targetIdx].frame);
}

function updateMistakeControls() {
	if (!refs?.mistake_count || !reference_game) return;
	const mistakes = getMistakePieceIndices(reference_game.pieces);
	const currentPieceIdx = reference_frame
		? reference_frame.pieces.length - 1
		: -1;
	const pos = mistakes.indexOf(currentPieceIdx);
	refs.mistake_count.textContent =
		pos >= 0 ? `${pos + 1}/${mistakes.length}` : String(mistakes.length);

	if (playing || !reference_frame) {
		refs.prevmistake.disabled = true;
		refs.nextmistake.disabled = true;
		return;
	}
	refs.prevmistake.disabled =
		findAdjacentMistakePieceIndex(
			reference_game.pieces,
			currentPieceIdx,
			reference_frame.idx,
			-1
		) < 0;
	refs.nextmistake.disabled =
		findAdjacentMistakePieceIndex(
			reference_game.pieces,
			currentPieceIdx,
			reference_frame.idx,
			1
		) < 0;
}

export function seekToPiece(pieceIndex) {
	const frame = reference_game?.pieces?.[pieceIndex]?.frame;
	if (!frame) return false;
	if (playing) stopPlayback();
	renderFrame(frame);
	return true;
}

export function seekToClear(clearIndex) {
	const frame = findClearFrame(reference_game?.frames, clearIndex);
	if (!frame) return false;
	if (playing) stopPlayback();
	renderFrame(frame);
	return true;
}

function computeStackRabbitRecommendations(startPieceIdx = 0) {
	const maxPieceEvtIdx = Math.max(
		...games.map(g => peek(g.frames).pieces.length)
	);
	const evalOrder = buildPieceEvalOrder(maxPieceEvtIdx, startPieceIdx);
	let gameIdx = 0;
	let orderPos = -1;

	async function getNextRecommendation() {
		if (gameIdx === 0) {
			if (++orderPos >= evalOrder.length) return;
		}

		const pieceIdx = evalOrder[orderPos];
		const game = games[gameIdx];
		gameIdx = (gameIdx + 1) % games.length;

		const piece_evts = peek(game.frames).pieces;

		if (pieceIdx < piece_evts.length) {
			await askStackRabbit(
				piece_evts[pieceIdx],
				game,
				pieceIdx > 0 ? piece_evts[pieceIdx - 1] : null
			);
		}

		getNextRecommendation();
	}

	getNextRecommendation();
}

async function askStackRabbit(piece_evt, game, prior_piece_evt = null) {
	const frame = piece_evt.frame;

	const inputSpeed = game._srabbit_input_speed || '12';
	const params = buildMoveParams({
		level: frame.raw.level,
		lines: frame.raw.lines,
		currentPiece: piece_evt.piece,
		nextPiece: frame.raw.preview,
		field: piece_evt.field,
		inputSpeed,
		expectimaxDepth: srabbit_depth,
		timeBudgetMs: srabbit_time_budget,
		aggressionLevel: srabbit_aggression,
		dasCharge: piece_evt.das?.cur,
	});

	const then = Date.now();
	try {
		piece_evt.recommendation = await stackRabbit.getMove(params);
		console.log(
			`Computed StackRabbit recommendation in ${Date.now() - then}ms.`
		);
		if (
			!playing &&
			reference_frame &&
			piece_evt === peek(reference_frame.pieces)
		) {
			showFrame(reference_frame);
		}
	} catch (err) {
		console.warn(`Unable to fetch StackRabbit recomendation: ${err.message}`);
	}

	if (
		srabbit_rate &&
		prior_piece_evt &&
		!prior_piece_evt.rating &&
		!prior_piece_evt.rating_skipped &&
		prior_piece_evt.frame
	) {
		const prior_frame = prior_piece_evt.frame;
		const nextPiece = prior_frame.raw.preview === null ? null : piece_evt.piece;
		const moveParams = buildMoveParams({
			level: prior_frame.raw.level,
			lines: prior_frame.raw.lines,
			currentPiece: prior_piece_evt.piece,
			nextPiece,
			field: prior_piece_evt.field,
			secondField: piece_evt.field,
			inputSpeed,
			expectimaxDepth: srabbit_depth,
			timeBudgetMs: srabbit_time_budget,
			aggressionLevel: srabbit_aggression,
			dasCharge: prior_piece_evt.das?.cur,
		});

		try {
			const ratings = await stackRabbit.rateMove(moveParams);
			prior_piece_evt.rating_params = moveParams;
			const event = game.recordMoveRating(prior_piece_evt.index, ratings);
			if (!event) {
				delete prior_piece_evt.rating_params;
				prior_piece_evt.rating_skipped = true;
			} else if (game === reference_game) {
				updateMistakeControls();
				if (
					!playing &&
					reference_frame &&
					prior_piece_evt.index < reference_frame.pieces.length
				) {
					showFrame(reference_frame);
				}
			}
		} catch (err) {
			console.warn(`Unable to rate StackRabbit move: ${err.message}`);
		}
	}
}

function getLink() {
	const ts = getElapsedFromReference(reference_frame);
	let href = document.location.href;

	if (/[?&]ts=\d+/.test(href)) {
		href = href.replace(/([?&])ts=\d+/, `$1ts=${ts}`);
	} else if (href.includes('?')) {
		href += `&ts=${ts}`;
	} else {
		href += `?ts=${ts}`;
	}

	Promise.resolve(navigator.clipboard?.writeText(href))
		.then(() => {
			if (!refs?.getlink) return;
			clearTimeout(copy_reset_timeout);
			refs.getlink.textContent = 'Copied';
			copy_reset_timeout = setTimeout(() => {
				refs.getlink.textContent = 'Link';
			}, 1200);
		})
		.catch(() => {});
}

function updateSpeedControls() {
	if (refs?.speed_label) {
		refs.speed_label.textContent = formatPlaybackSpeed(time_scale);
	}
	if (refs?.slower) {
		refs.slower.disabled = time_scale <= MIN_PLAYBACK_SPEED;
	}
}

function faster() {
	// some complication here :(
	// changing the time scale needs to change the reference start_time too.
	const wasPlaying = playing;

	if (time_scale >= 1) {
		time_scale += 1;
	} else {
		time_scale = Math.min(1, time_scale * 2);
	}

	updateSpeedControls();

	if (wasPlaying) {
		pause();
		play();
	}
}

function slower() {
	// some complication here :(
	// changing the time scale needs to change the reference start_time too.
	if (time_scale <= MIN_PLAYBACK_SPEED) return;
	const wasPlaying = playing;

	if (time_scale > 1) {
		time_scale -= 1;
	} else {
		time_scale = Math.max(MIN_PLAYBACK_SPEED, time_scale / 2);
	}

	updateSpeedControls();

	if (wasPlaying) {
		pause();
		play();
	}
}

function getElapsedFromReference(frame) {
	return frame.raw.ctime - reference_game.frames[0].raw.ctime;
}

function renderFrame(frame) {
	if (!frame) return;
	reference_frame = frame;

	showFrame(reference_frame);

	const elapsed = getElapsedFromReference(reference_frame);
	refs.playhead.value = elapsed;
	refs.playhead.title = elapsed;

	const pieceCount = reference_frame.pieces.length;
	if (!playing) {
		refs.nextframe.disabled =
			reference_frame.idx >= reference_game.frames.length - 1;
		refs.prevframe.disabled = reference_frame.idx <= 0;
		refs.nextpiece.disabled = pieceCount >= reference_game.pieces.length;
		refs.prevpiece.disabled = pieceCount < 1;
		refs.nextclear.disabled =
			reference_frame.clears.length >= reference_game.clears.length;
		refs.prevclear.disabled = reference_frame.clears.length < 1;
		last_mistake_piece_count = pieceCount;
		updateMistakeControls();
	} else if (pieceCount !== last_mistake_piece_count) {
		last_mistake_piece_count = pieceCount;
		updateMistakeControls();
	}
}

function doFrame(ms) {
	renderFrame(reference_game.getFrameAtElapsed(ms));
}

function showNextFrame() {
	if (play_timeout) return;
	if (reference_frame === peek(reference_game.frames)) {
		// done!
		pause();
		return;
	}

	const next_frame = reference_game.frames[reference_frame.idx + 1];
	const next_ctime = next_frame.raw.ctime;
	const tdiff = Math.round((next_ctime - start_ctime) / time_scale);

	const next_time = start_time + tdiff;
	const send_delay = Math.max(0, next_time - Date.now());

	play_timeout = setTimeout(() => {
		play_timeout = null;
		renderFrame(next_frame);
		showNextFrame();
	}, send_delay);
}

if (urlRegexMatch) {
	manageReplay = startReplay;
}

export default manageReplay;
