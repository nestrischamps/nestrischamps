import Connection from '/js/connection.js';
import {
	NES_INPUT_START,
	generateRandomSeedHex,
	normalizeSeedHex,
	isValidSeedHex,
	slotToPlayerTag,
} from '/views/admin/seedUtils.js';
import { startRemoteCalibration } from '/views/admin/remoteCalibration.js';
import {
	buildProducerOptions,
	reconcileSelectOptions,
	resolveDesiredProducerId,
	resolvePendingSelectValue,
	setSelectValue,
} from '/views/admin/selectUtils.js';

const MAX_BEST_OF = 19;
const MAX_PLAYERS = 16;
const SEED_PUSH_COOLDOWN_MS = 300;
const DEBOUNCE_MS = 500;
const PRODUCER_PENDING_TIMEOUT_MS = 1500;
const VDO_PREVIEW_MS = 30000;

let connection = null;
let roomState = null;
const consoleAcks = new Map();
const consoleAckTimers = new Map();

const remoteAPI = new Proxy(
	{},
	{
		get(_target, prop) {
			return function (...args) {
				connection?.send([prop, ...args]);
			};
		},
	}
);

function readBootstrap() {
	const el = document.getElementById('ntc_admin_bootstrap');
	if (!el) return { countries: [], users: null };
	try {
		const data = JSON.parse(el.textContent || '{}');
		return {
			countries: Array.isArray(data.countries) ? data.countries : [],
			users: Array.isArray(data.users) ? data.users : null,
		};
	} catch (_err) {
		return { countries: [], users: null };
	}
}

const bootstrap = readBootstrap();

/**
 * Validates that a URL is either an http(s) URL or a same-origin relative path
 * (rejecting protocol-relative `//`, `javascript:`, `data:`, etc.).
 */
function sanitizeUrl(url, { allowRelative = true } = {}) {
	if (typeof url !== 'string') return '';
	const trimmed = url.trim();
	if (!trimmed) return '';
	if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return '';
	if (!allowRelative && trimmed.startsWith('/')) return '';
	try {
		const parsed = new URL(trimmed, window.location.origin);
		if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
			return '';
		}
		if (/[<>"'`\r\n]/.test(parsed.href)) {
			return '';
		}
		return parsed.href;
	} catch (_err) {
		return '';
	}
}

function buildVdoNinjaViewerUrl(rawUrl) {
	const safe = sanitizeUrl(rawUrl, { allowRelative: false });
	if (!safe) return null;
	try {
		const u = new URL(safe);
		const streamId = u.searchParams.get('view') || u.searchParams.get('push');
		if (!streamId) return null;

		u.searchParams.delete('push');
		u.searchParams.set('view', streamId);
		u.searchParams.set('cover', '1');
		u.searchParams.set('cleanviewer', '1');
		u.searchParams.set('cleanoutput', '1');
		u.searchParams.set('transparent', '1');
		u.searchParams.set('autostart', '1');

		return {
			href: u.toString(),
			label: safe.replace(/^https?:\/\//, '').replace(/&.+$/, ''),
		};
	} catch (_err) {
		return null;
	}
}

function getFlagSrc(countryCode) {
	if (typeof countryCode !== 'string') return '';
	const clean = countryCode.trim().toUpperCase();
	if (!/^[A-Z]{2,3}$/.test(clean)) return '';
	return `/vendor/country-flag-icons/3x2/${clean}.svg`;
}

function debounce(fn, waitMs) {
	let timer = null;
	let pending = false;
	const wrapped = (...args) => {
		pending = true;
		if (timer) clearTimeout(timer);
		timer = setTimeout(() => {
			timer = null;
			pending = false;
			fn(...args);
		}, waitMs);
	};
	wrapped.isPending = () => pending;
	wrapped.cancel = () => {
		if (timer) clearTimeout(timer);
		timer = null;
		pending = false;
	};
	return wrapped;
}

function setFieldValueSafely(el, nextValue, hasPendingEdit = false) {
	if (!el || hasPendingEdit || document.activeElement === el) return;
	const value = nextValue ?? '';
	if (el.value !== value) {
		el.value = value;
	}
}

function el(tag, options = {}, ...children) {
	const node = document.createElement(tag);
	if (options.className) node.className = options.className;
	if (options.text !== undefined) node.textContent = options.text;
	if (options.id) node.id = options.id;
	if (options.type) node.type = options.type;
	if (options.title) node.title = options.title;
	if (options.attrs) {
		for (const [k, v] of Object.entries(options.attrs)) {
			if (v !== undefined && v !== null) {
				node.setAttribute(k, String(v));
			}
		}
	}
	if (options.dataset) {
		for (const [k, v] of Object.entries(options.dataset)) {
			if (v !== undefined && v !== null) {
				node.dataset[k] = String(v);
			}
		}
	}
	for (const child of children) {
		if (child !== null && child !== undefined) {
			node.append(child);
		}
	}
	return node;
}

async function copyTextWithFeedback(text, button, defaultLabel) {
	if (!text) return;
	try {
		await navigator.clipboard.writeText(text);
		button.textContent = 'Copied!';
		button.classList.add('is-success');
	} catch (_err) {
		button.textContent = 'Failed';
		button.classList.add('is-danger');
	}
	setTimeout(() => {
		button.textContent = defaultLabel;
		button.classList.remove('is-success', 'is-danger');
	}, 900);
}

function getLayoutMeta(state) {
	return state?.view_meta || state?.layout_capabilities || {};
}

function getMatchCurtainVisible(state, matchIdx) {
	if (Array.isArray(state?.curtains)) {
		return state.curtains[matchIdx];
	}
	return state?.curtains?.matches?.[matchIdx];
}

function getTopology(state) {
	const override = state?.topology_override;
	if (
		override === 'dual_match' ||
		override === 'single_match' ||
		override === 'group'
	) {
		return override;
	}
	const meta = getLayoutMeta(state);
	const vmTopo = meta.topology;
	if (
		vmTopo === 'dual_match' ||
		vmTopo === 'single_match' ||
		vmTopo === 'group'
	) {
		return vmTopo;
	}
	if (state?.concurrent_2_matches || meta.concurrent_2_matches) {
		return 'dual_match';
	}
	if ((state?.players?.length || 0) > 2) {
		return 'group';
	}
	return 'single_match';
}

function getExpectedSlotCount(state) {
	const meta = getLayoutMeta(state);
	const override = state?.topology_override;
	if (override === 'dual_match') {
		return Math.max(
			4,
			meta.layout && meta.topology === 'dual_match' ? meta.players || 4 : 4
		);
	}
	if (override === 'single_match') {
		return 2;
	}
	if (override === 'group') {
		return meta.layout && meta.topology === 'group' ? meta.players || 4 : 0;
	}
	if (meta.layout) {
		return meta.players || (meta.concurrent_2_matches ? 4 : 2);
	}
	return 2;
}

function getTopologyLabel(topology) {
	switch (topology) {
		case 'dual_match':
			return 'Dual Match';
		case 'single_match':
			return '1v1';
		case 'group':
			return 'Group';
		default:
			return topology;
	}
}

function getCaptureSourceLabel(player, producer) {
	if (!player?.id) return 'Unassigned';
	const caps = player.capabilities || producer?.capabilities;
	if (!caps) {
		return player.remote_calibration || producer?.remote_calibration
			? 'OCR'
			: 'Connected';
	}
	const type = (caps.capture_type || '').toLowerCase();
	const proto = (caps.protocol || '').toLowerCase();
	if (type === 'everdrive' || type === 'ed') {
		if (proto === 'v5_slice' || proto === 'v5') return 'ED V5';
		if (proto) return `ED ${caps.protocol.toUpperCase()}`;
		return 'EverDrive';
	}
	if (type.startsWith('gymp2')) {
		if (proto === 'v5_slice' || proto === 'v5') return 'GymP2 V5';
		if (proto) return `GymP2 ${caps.protocol.toUpperCase()}`;
		return 'GymP2';
	}
	if (type === 'ocr') return 'OCR';
	if (caps.capture_type && type !== 'unknown') {
		return String(caps.capture_type);
	}
	return caps.remote_calibration ? 'OCR' : 'Connected';
}

function closeAllDropdowns(except = null) {
	document.querySelectorAll('.dropdown.is-active').forEach(dd => {
		if (dd !== except) {
			dd.classList.remove('is-active');
			const trigger = dd.querySelector('.dropdown-trigger button');
			trigger?.setAttribute('aria-expanded', 'false');
		}
	});
}

document.addEventListener('click', event => {
	if (!event.target.closest('.dropdown')) {
		closeAllDropdowns();
	}
});

document.addEventListener('keydown', event => {
	if (event.key === 'Escape') {
		closeAllDropdowns();
	}
});

function buildProducerLookup(state) {
	const producers = state?.producers || [];
	const producersById = new Map(producers.map(p => [String(p.id), p]));
	const sortedProducers = [...producers].sort((a, b) =>
		(a.login || '').localeCompare(b.login || '', undefined, {
			sensitivity: 'base',
		})
	);
	const assignedIds = new Map();
	(state?.players || []).forEach(p => {
		if (p.id) {
			const idStr = String(p.id);
			assignedIds.set(idStr, (assignedIds.get(idStr) || 0) + 1);
		}
	});
	return { producersById, sortedProducers, assignedIds };
}

function createLockAfterTopOutButton() {
	const btn = el('button', {
		type: 'button',
		className: 'button is-small is-dark',
		text: 'Lock After Top-Out: Off',
		title:
			"Hold each player's final score after top-out and ignore practice games until 5s Countdown or Unlock.",
		attrs: { 'data-testid': 'toggle-lock-after-topout' },
	});
	btn.addEventListener('click', () => {
		remoteAPI.setLockAfterGameOver(!roomState?.lock_after_game_over);
	});
	return btn;
}

function updateLockAfterTopOutButton(btn, enabled) {
	if (!btn) return;
	const on = Boolean(enabled);
	btn.textContent = on
		? '🔒 Lock After Top-Out: On'
		: 'Lock After Top-Out: Off';
	btn.className = on ? 'button is-small is-info' : 'button is-small is-dark';
}

/**
 * Reusable Seed Strip controller (used by MatchCard and GroupLiveView).
 */
class SeedStripController {
	constructor({
		testIdPrefix,
		matchIdx,
		pushLabel = 'Push Seed',
		onAfterGenerate = null,
	}) {
		this.matchIdx = matchIdx;
		this.hasLocalUnpushedSeed = false;
		this.lastServerSeed = '';
		this.cooldownUntil = 0;

		this.root = el('div', { className: 'ntc-seed-strip mt-2' });

		this.input = el('input', {
			type: 'text',
			className: 'input is-small ntc-seed-input',
			attrs: {
				'placeholder': 'SEED',
				'maxlength': '12',
				'aria-label': 'Hex Seed',
				'data-testid': `${testIdPrefix}-input`,
			},
		});

		this.generateBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark',
			text: '🎲 Generate',
			attrs: { 'data-testid': `${testIdPrefix}-generate` },
		});

		this.copyBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark',
			text: 'Copy',
			attrs: { 'data-testid': `${testIdPrefix}-copy` },
		});

		this.pushBtn = el('button', {
			type: 'button',
			className: 'button is-small is-link',
			text: pushLabel,
			attrs: { 'data-testid': `${testIdPrefix}-push` },
		});

		this.errorText = el('p', {
			className: 'help is-danger is-hidden mb-0 mt-1',
		});

		const row = el(
			'div',
			{
				className:
					'is-flex is-flex-wrap-wrap is-align-items-center is-justify-content-space-between',
				attrs: { style: 'gap: 0.4rem' },
			},
			el(
				'div',
				{
					className: 'is-flex is-align-items-center',
					attrs: { style: 'gap: 0.4rem' },
				},
				el('span', {
					className: 'is-size-7 has-text-grey-light has-text-weight-semibold',
					text: 'Seed:',
				}),
				this.input,
				this.generateBtn,
				this.copyBtn
			),
			this.pushBtn
		);

		this.root.append(row, this.errorText);

		this.input.addEventListener('input', () => {
			this.hasLocalUnpushedSeed = true;
			this.clearError();
		});

		this.generateBtn.addEventListener('click', () => {
			const hex = generateRandomSeedHex();
			this.input.value = hex;
			this.hasLocalUnpushedSeed = true;
			this.clearError();
			onAfterGenerate?.(hex);
		});

		this.copyBtn.addEventListener('click', () => {
			const normalized = normalizeSeedHex(this.input.value);
			const toCopy = normalized || this.input.value.trim();
			copyTextWithFeedback(toCopy, this.copyBtn, 'Copy');
		});

		this.pushBtn.addEventListener('click', () => {
			const now = Date.now();
			if (now < this.cooldownUntil) return;

			const hex = normalizeSeedHex(this.input.value);
			if (!isValidSeedHex(hex)) {
				this.showError('Enter 6 hex chars (0-9, A-F)');
				this.input.focus();
				return;
			}

			this.input.value = hex;
			this.hasLocalUnpushedSeed = false;
			this.clearError();
			this.startCooldown();

			remoteAPI.setSeed(hex, this.matchIdx);
		});
	}

	startCooldown() {
		this.cooldownUntil = Date.now() + SEED_PUSH_COOLDOWN_MS;
		this.pushBtn.disabled = true;
		setTimeout(() => {
			if (Date.now() >= this.cooldownUntil) {
				this.pushBtn.disabled = false;
			}
		}, SEED_PUSH_COOLDOWN_MS);
	}

	showError(msg) {
		this.input.classList.add('is-danger');
		this.errorText.textContent = msg;
		this.errorText.classList.remove('is-hidden');
	}

	clearError() {
		this.input.classList.remove('is-danger');
		this.errorText.textContent = '';
		this.errorText.classList.add('is-hidden');
	}

	getNormalizedOrError() {
		const hex = normalizeSeedHex(this.input.value);
		if (!isValidSeedHex(hex)) {
			this.showError('Enter 6 hex chars (0-9, A-F)');
			this.input.focus();
			return null;
		}
		this.input.value = hex;
		this.clearError();
		return hex;
	}

	update({ serverSeed, showPush }) {
		this.pushBtn.classList.toggle('is-hidden', !showPush);
		const normalizedServer = normalizeSeedHex(serverSeed || '');
		if (normalizedServer !== this.lastServerSeed) {
			this.lastServerSeed = normalizedServer;
			if (document.activeElement !== this.input && !this.hasLocalUnpushedSeed) {
				this.input.value = normalizedServer;
			}
		}
	}
}

/**
 * Live Player Row component (used inside MatchCard and GroupLiveView).
 */
class LivePlayerRow {
	constructor(playerIdx, { onEditPlayer, onSwapPlayers, getSeedForPlayer }) {
		this.playerIdx = playerIdx;
		this.onEditPlayer = onEditPlayer;
		this.onSwapPlayers = onSwapPlayers;
		this.getSeedForPlayer = getSeedForPlayer;
		this.bestOf = 0;

		this.root = el('div', {
			className: 'ntc-player-row',
			attrs: { 'data-testid': `live-player-${playerIdx}` },
		});

		// Header strip
		this.slotBadge = el('span', {
			className: 'tag is-dark has-text-weight-bold',
			text: `P${playerIdx + 1}`,
		});
		this.statusDot = el('span', { className: 'ntc-status-dot is-unassigned' });
		this.captureTag = el('span', {
			className: 'tag is-dark is-small',
			text: 'Unassigned',
		});
		this.readyPill = el('span', {
			className: 'tag is-success has-text-weight-bold is-hidden',
			text: 'READY',
			attrs: { 'data-testid': `player-ready-${playerIdx}` },
		});
		this.focusPill = el('span', {
			className: 'tag is-info is-light is-hidden',
			text: 'Focused',
		});
		this.lockPill = el('span', {
			className: 'tag is-warning is-light is-hidden',
			text: '🔒 Score Locked',
			attrs: { 'data-testid': `player-lock-${playerIdx}` },
		});
		this.seedAckPill = el('span', {
			className: 'tag is-hidden ntc-mono',
			attrs: { 'data-testid': `player-seed-ack-${playerIdx}` },
		});

		const headerStrip = el(
			'div',
			{
				className:
					'is-flex is-align-items-flex-start is-justify-content-space-between mb-2',
				attrs: { style: 'gap: 0.45rem' },
			},
			el(
				'div',
				{
					className: 'is-flex is-flex-wrap-wrap is-align-items-center',
					attrs: { style: 'gap: 0.35rem; min-width: 0; flex: 1 1 auto' },
				},
				this.slotBadge,
				this.statusDot,
				this.captureTag,
				this.readyPill,
				this.focusPill,
				this.lockPill,
				this.seedAckPill
			),
			this._buildSecondaryControls()
		);

		// Identity + Hearts row
		this.flagImg = el('img', {
			className: 'ntc-flag-sm is-hidden',
			attrs: { alt: '' },
		});
		this.flagImg.addEventListener('error', () => {
			this.flagImg.classList.add('is-hidden');
		});

		this.nameEl = el('span', {
			className: 'has-text-weight-semibold is-size-6',
			attrs: { 'data-testid': `player-name-${playerIdx}` },
		});
		this.loginEl = el('span', {
			className: 'is-size-7 has-text-grey-light ntc-mono is-hidden',
		});

		this.heartsWrap = el('div', {
			className: 'ntc-hearts',
			attrs: { 'data-testid': `player-hearts-${playerIdx}` },
		});

		const identityRow = el(
			'div',
			{
				className:
					'is-flex is-flex-wrap-wrap is-align-items-center is-justify-content-space-between mb-2',
				attrs: { style: 'gap: 0.5rem' },
			},
			el(
				'div',
				{
					className: 'is-flex is-align-items-center',
					attrs: { style: 'gap: 0.45rem' },
				},
				this.flagImg,
				this.nameEl,
				this.loginEl
			),
			this.heartsWrap
		);

		// Live Match Actions
		this.winnerBtn = el('button', {
			type: 'button',
			className: 'button is-small is-success is-light',
			text: 'Winner',
			attrs: { 'data-testid': `player-winner-${playerIdx}` },
		});
		this.gameOverBtn = el('button', {
			type: 'button',
			className: 'button is-small is-danger is-light',
			text: 'Game Over',
			attrs: { 'data-testid': `player-gameover-${playerIdx}` },
		});
		this.unlockBtn = el('button', {
			type: 'button',
			className: 'button is-small is-warning is-light is-hidden',
			text: 'Unlock',
			title: 'Stop holding the ended score and allow live games to show again',
			attrs: { 'data-testid': `player-unlock-${playerIdx}` },
		});

		this.winnerBtn.addEventListener('click', () => {
			remoteAPI.setWinner(this.playerIdx);
		});
		this.gameOverBtn.addEventListener('click', () => {
			const isGameOver = this.gameOverBtn.dataset.gameOver === 'true';
			if (isGameOver) {
				remoteAPI.cancelGameOver(this.playerIdx);
			} else {
				remoteAPI.setGameOver(this.playerIdx);
			}
		});
		this.unlockBtn.addEventListener('click', () => {
			remoteAPI.unlockPlayer(this.playerIdx);
		});

		const actionsRow = el(
			'div',
			{
				className: 'buttons are-small mb-0',
			},
			this.winnerBtn,
			this.gameOverBtn,
			this.unlockBtn
		);

		this.root.append(headerStrip, identityRow, actionsRow);
	}

	_buildSecondaryControls() {
		this.editBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark',
			text: 'Edit',
			attrs: { 'data-testid': `player-edit-${this.playerIdx}` },
		});
		this.editBtn.addEventListener('click', () => {
			this.onEditPlayer(this.playerIdx);
		});

		this.dropdown = el('div', {
			className: 'dropdown is-right',
			attrs: { 'data-testid': `player-tools-${this.playerIdx}` },
		});

		this.toolsBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark',
			text: 'Tools ▾',
			attrs: { 'aria-haspopup': 'true', 'aria-expanded': 'false' },
		});
		this.toolsBtn.addEventListener('click', event => {
			event.stopPropagation();
			const willOpen = !this.dropdown.classList.contains('is-active');
			closeAllDropdowns(this.dropdown);
			this.dropdown.classList.toggle('is-active', willOpen);
			this.toolsBtn.setAttribute('aria-expanded', String(willOpen));
		});

		this.toolsMenu = el('div', { className: 'dropdown-content' });

		this.itemRemoteCalibration = this._makeMenuItem(
			'Remote Calibration',
			() => {
				const name = this.nameEl.textContent || `Player ${this.playerIdx + 1}`;
				const canRestartOcr =
					!this.itemRestartOcr.classList.contains('is-hidden');
				startRemoteCalibration({
					playerIdx: this.playerIdx,
					playerName: name,
					connectionId: connection?.id,
					requestRemoteCalibration: (idx, peerId) => {
						remoteAPI.requestRemoteCalibration(idx, peerId);
					},
					restartOcr: canRestartOcr
						? idx => {
								remoteAPI.restartOcr(idx);
							}
						: null,
				});
			}
		);
		this.itemRestartOcr = this._makeMenuItem('Restart OCR', () => {
			remoteAPI.restartOcr(this.playerIdx);
		});
		this.itemRestartOcr.title =
			'Reset OCR game tracking (starts a new game ID and re-reads level, score, and board from current video)';
		this.itemRestartCam = this._makeMenuItem('Restart Camera', () => {
			remoteAPI.restartCamera(this.playerIdx);
		});
		this.itemMirrorCam = this._makeMenuItem('Mirror Camera', () => {
			remoteAPI.mirrorCamera(this.playerIdx);
		});
		this.itemFocusPlayer = this._makeMenuItem('Focus Player', () => {
			const isFocused = this.itemFocusPlayer.dataset.focused === 'true';
			remoteAPI.focusPlayer(isFocused ? null : this.playerIdx);
		});
		this.itemPushSeed = this._makeMenuItem('Push Seed to Player', () => {
			const hex = this.getSeedForPlayer(this.playerIdx);
			if (hex) {
				remoteAPI.setSeed(hex, {
					player_idx: this.playerIdx,
				});
			}
		});
		this.itemResendTag = this._makeMenuItem('Re-send Player Tag', () => {
			const tag = slotToPlayerTag(this.playerIdx);
			if (tag) {
				remoteAPI.setPlayerTag(this.playerIdx, tag);
			}
		});
		this.itemSendStart = this._makeMenuItem('Send Start Input', () => {
			remoteAPI.sendInput(this.playerIdx, NES_INPUT_START);
		});

		this.swapSelect = el('select', {
			attrs: { 'aria-label': 'Swap with Slot' },
		});
		this.swapSelect.addEventListener('click', e => e.stopPropagation());
		this.swapSelect.addEventListener('change', () => {
			const val = this.swapSelect.value;
			if (val !== '') {
				const targetIdx = parseInt(val, 10);
				if (Number.isInteger(targetIdx) && targetIdx !== this.playerIdx) {
					this.onSwapPlayers?.(this.playerIdx, targetIdx);
					remoteAPI.swapPlayers(this.playerIdx, targetIdx);
				}
				this.swapSelect.value = '';
				this.dropdown.classList.remove('is-active');
				this.toolsBtn.setAttribute('aria-expanded', 'false');
			}
		});

		this.swapWrap = el(
			'div',
			{ className: 'ntc-swap-row' },
			el('span', { className: 'is-size-7 has-text-grey-light', text: 'Swap:' }),
			el('div', { className: 'select is-small is-fullwidth' }, this.swapSelect)
		);

		this.toolsDivider = el('hr', { className: 'dropdown-divider' });

		this.toolsMenu.append(
			this.itemRemoteCalibration,
			this.itemRestartOcr,
			this.itemRestartCam,
			this.itemMirrorCam,
			this.itemFocusPlayer,
			this.itemPushSeed,
			this.itemResendTag,
			this.itemSendStart,
			this.toolsDivider,
			this.swapWrap
		);

		this.dropdown.append(
			el('div', { className: 'dropdown-trigger' }, this.toolsBtn),
			el(
				'div',
				{ className: 'dropdown-menu', attrs: { role: 'menu' } },
				this.toolsMenu
			)
		);

		return el(
			'div',
			{
				className: 'is-flex is-align-items-center',
				attrs: { style: 'gap: 0.35rem; flex-shrink: 0' },
			},
			this.editBtn,
			this.dropdown
		);
	}

	_makeMenuItem(label, onClick) {
		const a = el('a', {
			className: 'dropdown-item is-size-7',
			text: label,
			attrs: { href: '#' },
		});
		a.addEventListener('click', event => {
			event.preventDefault();
			this.dropdown.classList.remove('is-active');
			this.toolsBtn.setAttribute('aria-expanded', 'false');
			onClick();
		});
		return a;
	}

	_renderHearts(bestOf, victories, supportsHearts) {
		this.heartsWrap.classList.toggle('is-hidden', !supportsHearts);
		if (!supportsHearts) return;

		const numHearts = Math.ceil((bestOf || 5) / 2);
		if (this.bestOf !== numHearts) {
			this.bestOf = numHearts;
			const nodes = [];
			const resetBtn = el('button', {
				type: 'button',
				className: 'ntc-heart-btn ntc-heart-reset',
				text: '0',
				title: 'Reset wins to 0',
				attrs: { 'aria-label': 'Set 0 victories' },
			});
			resetBtn.addEventListener('click', () => {
				remoteAPI.setVictories(this.playerIdx, 0);
			});
			nodes.push(resetBtn);

			for (let i = 1; i <= numHearts; i++) {
				const btn = el('button', {
					type: 'button',
					className: 'ntc-heart-btn',
					text: '\u2661',
					attrs: { 'aria-label': `Set ${i} victories` },
					dataset: { winValue: i },
				});
				btn.addEventListener('click', () => {
					remoteAPI.setVictories(this.playerIdx, i);
				});
				nodes.push(btn);
			}
			this.heartsWrap.replaceChildren(...nodes);
		}

		const won = victories || 0;
		this.heartsWrap.querySelectorAll('[data-win-value]').forEach(btn => {
			const val = parseInt(btn.dataset.winValue, 10);
			const isWon = val <= won;
			btn.classList.toggle('is-won', isWon);
			btn.textContent = isWon ? '\u2665' : '\u2661';
		});
	}

	_updateSeedAckPill(player, _state, _canSetSeed) {
		this.seedAckPill.classList.remove(
			'is-success',
			'is-warning',
			'is-danger',
			'is-info',
			'is-hidden'
		);
		this.seedAckPill.removeAttribute('title');

		if (!player?.id) {
			this.seedAckPill.classList.add('is-hidden');
			return;
		}

		const rawAck = consoleAcks.get(this.playerIdx);
		const ack =
			rawAck && (!rawAck.playerId || rawAck.playerId === player.id)
				? rawAck
				: null;
		const seed = player.last_seed || (ack?.cmd === 'setSeed' ? ack.seed : null);
		const status = player.last_seed_status || null;

		if (ack && ack.cmd && ack.cmd !== 'setSeed' && Date.now() - ack.ts < 8000) {
			this.seedAckPill.textContent = ack.ok ? `${ack.cmd} ✓` : `${ack.cmd} ✕`;
			this.seedAckPill.classList.add(ack.ok ? 'is-success' : 'is-danger');
			if (ack.reason) this.seedAckPill.title = ack.reason;
			return;
		}

		if (seed) {
			const matchingSeedAck =
				ack?.cmd === 'setSeed' && ack.seed === seed ? ack : null;
			if (status === 'pending' || status === 'sent') {
				this.seedAckPill.textContent = `Seed ${seed} ⏳`;
				this.seedAckPill.classList.add('is-warning');
			} else if (
				status === 'acked' ||
				status === 'ok' ||
				matchingSeedAck?.ok === true
			) {
				this.seedAckPill.textContent = `Seed ${seed} ✓`;
				this.seedAckPill.classList.add('is-success');
			} else if (
				status === 'failed' ||
				status === 'error' ||
				matchingSeedAck?.ok === false
			) {
				this.seedAckPill.textContent = `Seed ${seed} ✕`;
				this.seedAckPill.classList.add('is-danger');
				if (matchingSeedAck?.reason) {
					this.seedAckPill.title = matchingSeedAck.reason;
				}
			} else {
				this.seedAckPill.textContent = `Seed ${seed}`;
				this.seedAckPill.classList.add('is-info');
			}
			return;
		}

		this.seedAckPill.classList.add('is-hidden');
	}

	update(player, state, producersById) {
		const producer = player.id ? producersById.get(String(player.id)) : null;
		const isOnline = Boolean(producer);
		const isAssigned = Boolean(player.id);

		this.statusDot.classList.toggle('is-online', isAssigned && isOnline);
		this.statusDot.classList.toggle('is-offline', isAssigned && !isOnline);
		this.statusDot.classList.toggle('is-unassigned', !isAssigned);
		this.statusDot.title = !isAssigned
			? 'Unassigned'
			: isOnline
				? 'Producer online'
				: 'Assigned producer offline';

		this.captureTag.textContent = getCaptureSourceLabel(player, producer);
		this.readyPill.classList.toggle('is-hidden', !player.ready);

		const meta = getLayoutMeta(state);
		const caps = player.capabilities || producer?.capabilities || {};
		const supportsFocus = Boolean(meta.supports_focus);
		const isFocused = supportsFocus && state.focused_player === this.playerIdx;
		this.root.classList.toggle('is-focused', isFocused);
		this.focusPill.classList.toggle('is-hidden', !isFocused);

		const isLocked = Boolean(player.game_locked);
		const isIgnoring = isLocked && Boolean(player.ignoring_practice);
		this.lockPill.classList.toggle('is-hidden', !isLocked);
		if (isLocked) {
			this.lockPill.textContent = isIgnoring
				? '🔒 Practice Ignored'
				: '🔒 Score Locked';
			this.lockPill.className = isIgnoring
				? 'tag is-warning has-text-weight-bold'
				: 'tag is-warning is-light';
		}

		this._updateSeedAckPill(player, state, Boolean(caps.can_set_seed));

		// Identity
		const flagSrc = getFlagSrc(player.country_code);
		if (flagSrc) {
			if (this.flagImg.getAttribute('src') !== flagSrc) {
				this.flagImg.src = flagSrc;
			}
			this.flagImg.alt = player.country_code;
			this.flagImg.classList.remove('is-hidden');
		} else {
			this.flagImg.classList.add('is-hidden');
		}

		if (player.display_name) {
			this.nameEl.textContent = player.display_name;
			this.nameEl.classList.remove('has-text-grey');
		} else if (player.login) {
			this.nameEl.textContent = player.login;
			this.nameEl.classList.remove('has-text-grey');
		} else {
			this.nameEl.textContent = '— Unassigned —';
			this.nameEl.classList.add('has-text-grey');
		}

		if (player.login && player.login !== player.display_name) {
			this.loginEl.textContent = `@${player.login}`;
			this.loginEl.classList.remove('is-hidden');
		} else {
			this.loginEl.textContent = '';
			this.loginEl.classList.add('is-hidden');
		}

		// Hearts
		const supportsHearts = meta.supports_hearts !== false;
		this._renderHearts(state.bestof, player.victories, supportsHearts);

		// Game Over & Unlock buttons
		const isGameOver = Boolean(player.game_over);
		this.gameOverBtn.dataset.gameOver = isGameOver ? 'true' : 'false';
		if (isGameOver) {
			this.gameOverBtn.textContent = 'Cancel Game Over';
			this.gameOverBtn.className = 'button is-small is-warning';
		} else {
			this.gameOverBtn.textContent = 'Game Over';
			this.gameOverBtn.className = 'button is-small is-danger is-light';
		}

		this.unlockBtn.classList.toggle('is-hidden', !isLocked);
		if (isLocked) {
			this.unlockBtn.className = isIgnoring
				? 'button is-small is-warning'
				: 'button is-small is-warning is-light';
		}

		// Tools dropdown items visibility
		const canRemoteCal = Boolean(
			caps.remote_calibration ?? player.remote_calibration
		);
		this.itemRemoteCalibration.classList.toggle('is-hidden', !canRemoteCal);
		this.itemRestartOcr.classList.toggle('is-hidden', !caps.can_restart_ocr);

		const isMirrored = player.camera?.mirror === 1;
		this.itemMirrorCam.textContent = isMirrored
			? 'Mirror Camera (Mirrored)'
			: 'Mirror Camera';

		this.itemFocusPlayer.classList.toggle('is-hidden', !supportsFocus);
		this.itemFocusPlayer.dataset.focused = isFocused ? 'true' : 'false';
		this.itemFocusPlayer.textContent = isFocused
			? 'Clear Player Focus'
			: 'Focus Player';

		this.itemPushSeed.classList.toggle('is-hidden', !caps.can_set_seed);
		this.itemResendTag.classList.toggle('is-hidden', !caps.can_set_player_tag);
		this.itemSendStart.classList.toggle('is-hidden', !caps.can_send_input);

		// Swap options
		const total = state.players.length;
		const hasSwapTargets = total > 1;
		this.toolsDivider.classList.toggle('is-hidden', !hasSwapTargets);
		this.swapWrap.classList.toggle('is-hidden', !hasSwapTargets);
		const sig = `${total}:${this.playerIdx}`;
		if (this.swapSelect.dataset.sig !== sig) {
			this.swapSelect.dataset.sig = sig;
			const opts = [
				el('option', { text: 'Select slot...', attrs: { value: '' } }),
			];
			for (let i = 0; i < total; i++) {
				if (i === this.playerIdx) continue;
				opts.push(
					el('option', {
						text: `P${i + 1}`,
						attrs: { value: String(i) },
					})
				);
			}
			this.swapSelect.replaceChildren(...opts);
		}
	}
}

/**
 * Match Card component for single_match and dual_match topologies.
 */
class MatchCard {
	constructor({
		matchIdx,
		title,
		playerIndices,
		showSingleLayoutExtras = false,
		onEditPlayer,
		onSwapPlayers,
	}) {
		this.matchIdx = matchIdx;
		this.playerIndices = playerIndices;
		this.showSingleLayoutExtras = showSingleLayoutExtras;

		this.root = el('div', {
			className: 'ntc-match-card p-4',
			attrs: { 'data-testid': `match-card-${matchIdx}` },
		});

		this.curtainTag = el('span', {
			className: 'tag is-dark is-small',
			text: 'Curtain: —',
		});

		this.clearWinsBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark',
			text: 'Clear Wins',
			attrs: { 'data-testid': `clear-wins-${matchIdx}` },
		});
		this.clearWinsBtn.addEventListener('click', () => {
			remoteAPI.resetVictories(this.matchIdx);
		});

		const header = el(
			'div',
			{
				className:
					'is-flex is-align-items-center is-justify-content-space-between mb-3',
			},
			el(
				'div',
				{
					className: 'is-flex is-align-items-center',
					attrs: { style: 'gap: 0.5rem' },
				},
				el('h2', { className: 'title is-5 mb-0', text: title }),
				this.curtainTag
			),
			this.clearWinsBtn
		);

		// Per-Match Live Toolbar
		this.hideCurtainBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark',
			text: 'Hide Curtain',
			attrs: { 'data-testid': `hide-curtain-${matchIdx}` },
		});
		this.showCurtainBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark',
			text: 'Show Curtain',
			attrs: { 'data-testid': `show-curtain-${matchIdx}` },
		});
		this.clearOverlaysBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark',
			text: 'Clear Overlays',
			attrs: { 'data-testid': `clear-overlays-${matchIdx}` },
		});
		this.countdownBtn = el('button', {
			type: 'button',
			className: 'button is-small is-primary is-light',
			text: '5s Countdown',
			attrs: { 'data-testid': `countdown-${matchIdx}` },
		});
		this.unlockMatchBtn = el('button', {
			type: 'button',
			className: 'button is-small is-warning is-light is-hidden',
			text: 'Unlock Match',
			title:
				'Stop holding ended scores in this match and allow live games to show again',
			attrs: { 'data-testid': `unlock-match-${matchIdx}` },
		});

		this.profileCardCheckbox = el('input', {
			type: 'checkbox',
			attrs: { 'data-testid': `profile-card-toggle-${matchIdx}` },
		});
		this.profileCardLabel = el(
			'label',
			{
				className: 'button is-small is-dark',
				attrs: { style: 'gap: 0.35rem' },
			},
			this.profileCardCheckbox,
			el('span', { text: 'Profile Card' })
		);

		this.hideCurtainBtn.addEventListener('click', () => {
			remoteAPI.setCurtain(false, this.matchIdx);
		});
		this.showCurtainBtn.addEventListener('click', () => {
			remoteAPI.setCurtain(true, this.matchIdx);
		});
		this.clearOverlaysBtn.addEventListener('click', () => {
			remoteAPI.clearFieldOverlays(this.matchIdx);
		});
		this.countdownBtn.addEventListener('click', () => {
			remoteAPI.startCountDown(5, this.matchIdx);
		});
		this.unlockMatchBtn.addEventListener('click', () => {
			remoteAPI.unlockMatch(this.matchIdx);
		});
		this.profileCardCheckbox.addEventListener('change', () => {
			remoteAPI.showProfileCard(
				this.profileCardCheckbox.checked,
				this.matchIdx
			);
		});

		const toolbar = el(
			'div',
			{
				className: 'is-flex is-flex-wrap-wrap is-align-items-center mb-2',
				attrs: { style: 'gap: 0.4rem' },
			},
			el(
				'div',
				{ className: 'buttons has-addons mb-0' },
				this.hideCurtainBtn,
				this.showCurtainBtn
			),
			this.profileCardLabel,
			this.countdownBtn,
			this.unlockMatchBtn,
			this.clearOverlaysBtn
		);

		if (showSingleLayoutExtras) {
			this.lockAfterTopOutBtn = createLockAfterTopOutButton();

			this.runwaysBtn = el('button', {
				type: 'button',
				className: 'button is-small is-dark is-hidden',
				text: 'Runways: Off',
				attrs: { 'data-testid': 'toggle-runways' },
			});
			this.runwaysBtn.addEventListener('click', () => {
				if (roomState?.runways_visible) {
					remoteAPI.hideRunways();
				} else {
					remoteAPI.showRunways();
				}
			});

			this.clearFocusBtn = el('button', {
				type: 'button',
				className: 'button is-small is-dark is-hidden',
				text: 'Clear Focus',
				attrs: { 'data-testid': 'clear-focus' },
			});
			this.clearFocusBtn.addEventListener('click', () => {
				remoteAPI.focusPlayer(null);
			});

			toolbar.append(
				this.lockAfterTopOutBtn,
				this.runwaysBtn,
				this.clearFocusBtn
			);
		}

		// Seed Strip
		this.seedStrip = new SeedStripController({
			testIdPrefix: `seed-${matchIdx}`,
			matchIdx,
			pushLabel: 'Push Seed',
		});
		// Ensure exact requested testids for match seed input & push button
		this.seedStrip.input.dataset.testid = `seed-input-${matchIdx}`;
		this.seedStrip.pushBtn.dataset.testid = `push-seed-${matchIdx}`;

		// Player rows
		this.playersContainer = el('div', { className: 'mt-3' });
		this.emptySlotsMsg = el('p', {
			className: 'is-size-7 has-text-grey is-hidden',
			text: "No slots assigned to this match yet. Click 'Add Slots' above or '+ Add Player' in the Players tab.",
		});
		this.playersContainer.append(this.emptySlotsMsg);
		this.playerRows = playerIndices.map(pIdx => {
			const row = new LivePlayerRow(pIdx, {
				onEditPlayer,
				onSwapPlayers,
				getSeedForPlayer: () => this.seedStrip.getNormalizedOrError(),
			});
			this.playersContainer.append(row.root);
			return row;
		});

		this.root.append(
			header,
			toolbar,
			this.seedStrip.root,
			this.playersContainer
		);
	}

	update(state, producersById) {
		const meta = getLayoutMeta(state);
		const supportsHearts = meta.supports_hearts !== false;
		this.clearWinsBtn.classList.toggle('is-hidden', !supportsHearts);

		// Curtain state
		const curtainVisible = getMatchCurtainVisible(state, this.matchIdx);
		if (curtainVisible === true) {
			this.curtainTag.textContent = 'Curtain: Shown';
			this.curtainTag.className = 'tag is-warning is-light is-small';
			this.showCurtainBtn.className = 'button is-small is-warning';
			this.hideCurtainBtn.className = 'button is-small is-dark';
		} else if (curtainVisible === false) {
			this.curtainTag.textContent = 'Curtain: Hidden';
			this.curtainTag.className = 'tag is-success is-light is-small';
			this.hideCurtainBtn.className = 'button is-small is-success';
			this.showCurtainBtn.className = 'button is-small is-dark';
		} else {
			this.curtainTag.textContent = 'Curtain: —';
			this.curtainTag.className = 'tag is-dark is-small';
			this.hideCurtainBtn.className = 'button is-small is-dark';
			this.showCurtainBtn.className = 'button is-small is-dark';
		}

		// Profile card toggle
		const cardVisible = Boolean(state.profile_cards?.[this.matchIdx]);
		this.profileCardCheckbox.checked = cardVisible;
		this.profileCardLabel.className = cardVisible
			? 'button is-small is-info'
			: 'button is-small is-dark';

		if (this.showSingleLayoutExtras) {
			updateLockAfterTopOutButton(
				this.lockAfterTopOutBtn,
				state.lock_after_game_over
			);

			const supportsRunways = Boolean(meta.supports_runways);
			this.runwaysBtn.classList.toggle('is-hidden', !supportsRunways);
			if (supportsRunways) {
				const on = Boolean(state.runways_visible);
				this.runwaysBtn.textContent = on ? 'Runways: On' : 'Runways: Off';
				this.runwaysBtn.className = on
					? 'button is-small is-info'
					: 'button is-small is-dark';
			}

			const supportsFocus = Boolean(meta.supports_focus);
			this.clearFocusBtn.classList.toggle('is-hidden', !supportsFocus);
			if (supportsFocus) {
				const hasFocus = state.focused_player != null;
				this.clearFocusBtn.className = hasFocus
					? 'button is-small is-info is-light'
					: 'button is-small is-dark';
			}
		}

		// Seed strip
		const matchPlayers = this.playerIndices
			.map(i => state.players[i])
			.filter(Boolean);
		const anyLocked = matchPlayers.some(p => p.game_locked);
		const anyIgnoring = matchPlayers.some(
			p => p.game_locked && p.ignoring_practice
		);
		this.unlockMatchBtn.classList.toggle('is-hidden', !anyLocked);
		if (anyLocked) {
			this.unlockMatchBtn.className = anyIgnoring
				? 'button is-small is-warning'
				: 'button is-small is-warning is-light';
		}
		const anyCanSetSeed = matchPlayers.some(p => {
			const prod = p.id ? producersById.get(String(p.id)) : null;
			return Boolean((p.capabilities || prod?.capabilities)?.can_set_seed);
		});
		const serverSeed =
			state.seeds?.matches?.[this.matchIdx] ||
			state.seeds?.all ||
			state.last_seed ||
			'';
		this.seedStrip.update({ serverSeed, showPush: anyCanSetSeed });

		// Update player rows
		let visibleRowCount = 0;
		this.playerRows.forEach(row => {
			const player = state.players[row.playerIdx];
			if (player) {
				visibleRowCount += 1;
				row.root.classList.remove('is-hidden');
				row.update(player, state, producersById);
			} else {
				row.root.classList.add('is-hidden');
			}
		});
		this.emptySlotsMsg.classList.toggle('is-hidden', visibleRowCount > 0);
	}
}

/**
 * Dual-Match Global Action Bar.
 */
class DualMatchActionBar {
	constructor() {
		this.root = el('div', {
			className: 'ntc-panel-card p-3 mb-4',
			attrs: { 'data-testid': 'dual-match-bar' },
		});

		this.btnBoth = el('button', {
			type: 'button',
			className: 'button is-small is-dark',
			text: 'Both',
			attrs: { 'data-testid': 'view-match-both' },
		});
		this.btnM1 = el('button', {
			type: 'button',
			className: 'button is-small is-dark',
			text: 'Match 1',
			attrs: { 'data-testid': 'view-match-0' },
		});
		this.btnM2 = el('button', {
			type: 'button',
			className: 'button is-small is-dark',
			text: 'Match 2',
			attrs: { 'data-testid': 'view-match-1' },
		});

		this.btnBoth.addEventListener('click', () => remoteAPI.setMatch(null));
		this.btnM1.addEventListener('click', () => remoteAPI.setMatch(0));
		this.btnM2.addEventListener('click', () => remoteAPI.setMatch(1));

		this.hideAllCurtainsBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark',
			text: 'Hide All Curtains',
			attrs: { 'data-testid': 'hide-all-curtains' },
		});
		this.showAllCurtainsBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark',
			text: 'Show All Curtains',
			attrs: { 'data-testid': 'show-all-curtains' },
		});
		this.hideAllCardsBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark',
			text: 'Hide All Cards',
			attrs: { 'data-testid': 'hide-all-cards' },
		});
		this.showAllCardsBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark',
			text: 'Show All Cards',
			attrs: { 'data-testid': 'show-all-cards' },
		});
		this.countdownAllBtn = el('button', {
			type: 'button',
			className: 'button is-small is-primary is-light',
			text: '5s Countdown (All)',
			attrs: { 'data-testid': 'countdown-all' },
		});
		this.lockAfterTopOutBtn = createLockAfterTopOutButton();
		this.runwaysBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark is-hidden',
			text: 'Runways: Off',
			attrs: { 'data-testid': 'toggle-runways' },
		});
		this.clearFocusBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark is-hidden',
			text: 'Clear Focus',
			attrs: { 'data-testid': 'clear-focus' },
		});

		this.hideAllCurtainsBtn.addEventListener('click', () => {
			remoteAPI.setCurtain(false, null);
		});
		this.showAllCurtainsBtn.addEventListener('click', () => {
			remoteAPI.setCurtain(true, null);
		});
		this.hideAllCardsBtn.addEventListener('click', () => {
			remoteAPI.showProfileCard(false, 0);
			remoteAPI.showProfileCard(false, 1);
		});
		this.showAllCardsBtn.addEventListener('click', () => {
			remoteAPI.showProfileCard(true, 0);
			remoteAPI.showProfileCard(true, 1);
		});
		this.countdownAllBtn.addEventListener('click', () => {
			remoteAPI.startCountDown(5, null);
		});
		this.runwaysBtn.addEventListener('click', () => {
			if (roomState?.runways_visible) {
				remoteAPI.hideRunways();
			} else {
				remoteAPI.showRunways();
			}
		});
		this.clearFocusBtn.addEventListener('click', () => {
			remoteAPI.focusPlayer(null);
		});

		this.root.append(
			el(
				'div',
				{
					className:
						'is-flex is-flex-wrap-wrap is-align-items-center is-justify-content-space-between',
					attrs: { style: 'gap: 0.6rem' },
				},
				el(
					'div',
					{
						className: 'is-flex is-align-items-center',
						attrs: { style: 'gap: 0.45rem' },
					},
					el('span', {
						className: 'is-size-7 has-text-grey-light has-text-weight-semibold',
						text: 'Show Match:',
					}),
					el(
						'div',
						{ className: 'buttons has-addons mb-0' },
						this.btnBoth,
						this.btnM1,
						this.btnM2
					)
				),
				el(
					'div',
					{
						className: 'is-flex is-flex-wrap-wrap is-align-items-center',
						attrs: { style: 'gap: 0.4rem' },
					},
					this.hideAllCurtainsBtn,
					this.showAllCurtainsBtn,
					this.hideAllCardsBtn,
					this.showAllCardsBtn,
					this.countdownAllBtn,
					this.lockAfterTopOutBtn,
					this.runwaysBtn,
					this.clearFocusBtn
				)
			)
		);
	}

	update(state) {
		const sel = state.selected_match;
		this.btnBoth.className =
			sel === null || sel === undefined
				? 'button is-small is-info'
				: 'button is-small is-dark';
		this.btnM1.className =
			sel === 0 ? 'button is-small is-info' : 'button is-small is-dark';
		this.btnM2.className =
			sel === 1 ? 'button is-small is-info' : 'button is-small is-dark';

		updateLockAfterTopOutButton(
			this.lockAfterTopOutBtn,
			state.lock_after_game_over
		);

		const meta = getLayoutMeta(state);
		const supportsRunways = Boolean(meta.supports_runways);
		this.runwaysBtn.classList.toggle('is-hidden', !supportsRunways);
		if (supportsRunways) {
			const on = Boolean(state.runways_visible);
			this.runwaysBtn.textContent = on ? 'Runways: On' : 'Runways: Off';
			this.runwaysBtn.className = on
				? 'button is-small is-info'
				: 'button is-small is-dark';
		}

		const supportsFocus = Boolean(meta.supports_focus);
		this.clearFocusBtn.classList.toggle('is-hidden', !supportsFocus);
		if (supportsFocus) {
			const hasFocus = state.focused_player != null;
			this.clearFocusBtn.className = hasFocus
				? 'button is-small is-info is-light'
				: 'button is-small is-dark';
		}
	}
}

/**
 * Group Topology Live View.
 */
class GroupLiveView {
	constructor(playerCount, { onEditPlayer, onSwapPlayers }) {
		this.playerCount = playerCount;
		this.onEditPlayer = onEditPlayer;
		this.onSwapPlayers = onSwapPlayers;

		this.root = el('div', { attrs: { 'data-testid': 'group-live-view' } });

		this.countdownAllBtn = el('button', {
			type: 'button',
			className: 'button is-small is-primary is-light',
			text: '5s Countdown (All)',
			attrs: { 'data-testid': 'countdown-all' },
		});
		this.unlockAllBtn = el('button', {
			type: 'button',
			className: 'button is-small is-warning is-light is-hidden',
			text: 'Unlock All',
			title: 'Stop holding ended scores and allow live games to show again',
			attrs: { 'data-testid': 'unlock-all' },
		});
		this.hideAllCurtainsBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark',
			text: 'Hide All Curtains',
			attrs: { 'data-testid': 'hide-all-curtains' },
		});
		this.showAllCurtainsBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark',
			text: 'Show All Curtains',
			attrs: { 'data-testid': 'show-all-curtains' },
		});
		this.hideCardsBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark',
			text: 'Hide All Cards',
			attrs: { 'data-testid': 'hide-all-cards' },
		});
		this.showCardsBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark',
			text: 'Show All Cards',
			attrs: { 'data-testid': 'show-all-cards' },
		});
		this.clearOverlaysBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark',
			text: 'Clear Overlays',
			attrs: { 'data-testid': 'clear-overlays-all' },
		});
		this.resetAllWinsBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark',
			text: 'Reset All Wins',
			attrs: { 'data-testid': 'reset-all-wins' },
		});
		this.clearFocusBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark is-hidden',
			text: 'Clear Focus',
			attrs: { 'data-testid': 'clear-focus' },
		});
		this.lockAfterTopOutBtn = createLockAfterTopOutButton();
		this.runwaysBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark is-hidden',
			text: 'Runways: Off',
			attrs: { 'data-testid': 'toggle-runways' },
		});

		this.countdownAllBtn.addEventListener('click', () =>
			remoteAPI.startCountDown(5, null)
		);
		this.unlockAllBtn.addEventListener('click', () =>
			remoteAPI.unlockMatch(null)
		);
		this.hideAllCurtainsBtn.addEventListener('click', () =>
			remoteAPI.setCurtain(false, null)
		);
		this.showAllCurtainsBtn.addEventListener('click', () =>
			remoteAPI.setCurtain(true, null)
		);
		this.hideCardsBtn.addEventListener('click', () =>
			remoteAPI.showProfileCard(false, null)
		);
		this.showCardsBtn.addEventListener('click', () =>
			remoteAPI.showProfileCard(true, null)
		);
		this.clearOverlaysBtn.addEventListener('click', () =>
			remoteAPI.clearFieldOverlays(null)
		);
		this.resetAllWinsBtn.addEventListener('click', () =>
			remoteAPI.resetVictories(null)
		);
		this.clearFocusBtn.addEventListener('click', () =>
			remoteAPI.focusPlayer(null)
		);
		this.runwaysBtn.addEventListener('click', () => {
			if (roomState?.runways_visible) {
				remoteAPI.hideRunways();
			} else {
				remoteAPI.showRunways();
			}
		});

		this.seedStrip = new SeedStripController({
			testIdPrefix: 'group-seed',
			matchIdx: null,
			pushLabel: 'Push Seed to All',
		});
		this.seedBox = el(
			'div',
			{
				className: 'ntc-panel-card p-3 mb-4 is-hidden',
				attrs: { 'data-testid': 'group-seed-box' },
			},
			el('div', {
				className:
					'is-size-7 has-text-grey-light has-text-weight-semibold mb-1',
				text: 'Group Seed Broadcast',
			}),
			this.seedStrip.root
		);

		const globalBar = el(
			'div',
			{
				className: 'ntc-panel-card p-3 mb-4',
				attrs: { 'data-testid': 'group-bar' },
			},
			el(
				'div',
				{
					className: 'is-flex is-flex-wrap-wrap is-align-items-center',
					attrs: { style: 'gap: 0.4rem' },
				},
				this.countdownAllBtn,
				this.unlockAllBtn,
				this.hideAllCurtainsBtn,
				this.showAllCurtainsBtn,
				this.hideCardsBtn,
				this.showCardsBtn,
				this.clearOverlaysBtn,
				this.resetAllWinsBtn,
				this.lockAfterTopOutBtn,
				this.clearFocusBtn,
				this.runwaysBtn
			)
		);

		const grid = el('div', { className: 'columns is-multiline' });
		this.playerRows = [];
		for (let i = 0; i < playerCount; i++) {
			const row = new LivePlayerRow(i, {
				onEditPlayer: this.onEditPlayer,
				onSwapPlayers: this.onSwapPlayers,
				getSeedForPlayer: () => this.seedStrip.getNormalizedOrError(),
			});
			this.playerRows.push(row);
			grid.append(
				el('div', { className: 'column is-6-tablet is-4-widescreen' }, row.root)
			);
		}

		this.root.append(globalBar, this.seedBox, grid);
	}

	update(state, producersById) {
		const meta = getLayoutMeta(state);
		const supportsHearts = meta.supports_hearts !== false;
		this.resetAllWinsBtn.classList.toggle('is-hidden', !supportsHearts);

		const anyLocked = state.players.some(p => p.game_locked);
		const anyIgnoring = state.players.some(
			p => p.game_locked && p.ignoring_practice
		);
		this.unlockAllBtn.classList.toggle('is-hidden', !anyLocked);
		if (anyLocked) {
			this.unlockAllBtn.className = anyIgnoring
				? 'button is-small is-warning'
				: 'button is-small is-warning is-light';
		}

		updateLockAfterTopOutButton(
			this.lockAfterTopOutBtn,
			state.lock_after_game_over
		);

		const supportsFocus = Boolean(meta.supports_focus);
		this.clearFocusBtn.classList.toggle('is-hidden', !supportsFocus);
		if (supportsFocus) {
			this.clearFocusBtn.className =
				state.focused_player != null
					? 'button is-small is-info is-light'
					: 'button is-small is-dark';
		}

		const supportsRunways = Boolean(meta.supports_runways);
		this.runwaysBtn.classList.toggle('is-hidden', !supportsRunways);
		if (supportsRunways) {
			const on = Boolean(state.runways_visible);
			this.runwaysBtn.textContent = on ? 'Runways: On' : 'Runways: Off';
			this.runwaysBtn.className = on
				? 'button is-small is-info'
				: 'button is-small is-dark';
		}

		const anyCanSetSeed = state.players.some(p => {
			const prod = p.id ? producersById.get(String(p.id)) : null;
			return Boolean((p.capabilities || prod?.capabilities)?.can_set_seed);
		});
		this.seedBox.classList.toggle('is-hidden', !anyCanSetSeed);
		if (anyCanSetSeed) {
			this.seedStrip.update({
				serverSeed: state.seeds?.all ?? state.last_seed ?? '',
				showPush: true,
			});
		}

		this.playerRows.forEach(row => {
			const player = state.players[row.playerIdx];
			if (player) {
				row.update(player, state, producersById);
			}
		});
	}
}

/**
 * Live Tab Coordinator (maintains DOM instances across state updates).
 */
class LiveTabController {
	constructor(container, { onEditPlayer, onSwapPlayers }) {
		this.container = container;
		this.onEditPlayer = onEditPlayer;
		this.onSwapPlayers = onSwapPlayers;
		this.signature = null;
		this.dualBar = null;
		this.matchCards = [];
		this.groupView = null;
	}

	render(state, producersById) {
		const topology = getTopology(state);
		const meta = getLayoutMeta(state);
		const playerCount = state.players.length;
		const visibleSlots =
			topology === 'dual_match'
				? Math.min(playerCount, 4)
				: topology === 'single_match'
					? Math.min(
							playerCount,
							state.topology_override === 'single_match'
								? 2
								: Math.max(1, meta.players || 2)
						)
					: playerCount;
		const benchCount = Math.max(0, playerCount - visibleSlots);
		const sig =
			topology === 'group'
				? `group:${playerCount}`
				: `${topology}:${visibleSlots}`;

		if (sig !== this.signature) {
			this.signature = sig;
			this.dualBar = null;
			this.matchCards = [];
			this.groupView = null;
			this.benchWrap = el('div', {
				attrs: { 'data-testid': 'bench-slots-wrap' },
			});

			if (topology === 'dual_match') {
				this.dualBar = new DualMatchActionBar();
				const m1 = new MatchCard({
					matchIdx: 0,
					title: 'Match 1',
					playerIndices: [0, 1],
					onEditPlayer: this.onEditPlayer,
					onSwapPlayers: this.onSwapPlayers,
				});
				const m2 = new MatchCard({
					matchIdx: 1,
					title: 'Match 2',
					playerIndices: [2, 3],
					onEditPlayer: this.onEditPlayer,
					onSwapPlayers: this.onSwapPlayers,
				});
				this.matchCards = [m1, m2];

				const cols = el(
					'div',
					{ className: 'columns is-desktop' },
					el('div', { className: 'column is-6-desktop' }, m1.root),
					el('div', { className: 'column is-6-desktop' }, m2.root)
				);

				this.container.replaceChildren(this.dualBar.root, cols, this.benchWrap);
			} else if (topology === 'group') {
				this.groupView = new GroupLiveView(playerCount, {
					onEditPlayer: this.onEditPlayer,
					onSwapPlayers: this.onSwapPlayers,
				});
				this.container.replaceChildren(this.groupView.root);
			} else {
				const indices = [];
				for (let i = 0; i < visibleSlots; i++) {
					indices.push(i);
				}
				const m = new MatchCard({
					matchIdx: 0,
					title: 'Match',
					playerIndices: indices,
					showSingleLayoutExtras: true,
					onEditPlayer: this.onEditPlayer,
					onSwapPlayers: this.onSwapPlayers,
				});
				this.matchCards = [m];
				this.container.replaceChildren(
					el(
						'div',
						{ className: 'ntc-single-match-wrap' },
						m.root,
						this.benchWrap
					)
				);
			}
		}

		if (this.benchWrap) {
			if (benchCount > 0) {
				const manageBtn = el('button', {
					type: 'button',
					className: 'button is-small is-dark',
					text: 'Manage in Players',
				});
				manageBtn.addEventListener('click', () =>
					this.onEditPlayer(visibleSlots)
				);
				this.benchWrap.replaceChildren(
					el(
						'div',
						{
							className:
								'notification is-dark is-size-7 py-2 px-3 mt-3 is-flex is-align-items-center is-justify-content-space-between',
							attrs: {
								'data-testid': 'bench-slots-notice',
								'style':
									'border: 1px solid rgba(255,255,255,0.1); border-radius: 6px; gap: 0.75rem',
							},
						},
						el('span', {
							className: 'has-text-grey-light',
							text: `${benchCount} additional standby slot${benchCount === 1 ? '' : 's'} not shown by current layout.`,
						}),
						manageBtn
					)
				);
			} else {
				this.benchWrap.replaceChildren();
			}
		}

		if (this.dualBar) this.dualBar.update(state);
		this.matchCards.forEach(card => card.update(state, producersById));
		if (this.groupView) this.groupView.update(state, producersById);
	}
}

/**
 * Players Tab Setup Card for a single slot.
 */
class PlayerSetupCard {
	constructor(idx, { onSwapPlayers = null } = {}) {
		this.idx = idx;
		this.onSwapPlayers = onSwapPlayers;
		this.boundPlayerId = null;
		this.pendingProducerId = undefined;
		this.pendingProducerAt = 0;
		this.pendingProducerTimer = null;
		this.pendingUserId = undefined;
		this.pendingUserAt = 0;
		this.pendingCountryCode = undefined;
		this.pendingCountryAt = 0;
		this.vdoPreviewTimer = null;
		this.vdoIframe = null;
		this.lastProducersSig = null;

		this.column = el('div', {
			className: 'column is-6-tablet is-4-widescreen',
		});

		this.card = el('div', {
			className: 'ntc-setup-card p-4',
			id: `player-setup-${idx}`,
			attrs: { 'data-testid': `setup-card-${idx}` },
		});

		this.titleEl = el('span', {
			className: 'has-text-weight-bold is-size-6',
			text: `Player ${idx + 1}`,
		});
		this.statusDot = el('span', { className: 'ntc-status-dot is-unassigned' });
		this.matchTag = el('span', { className: 'tag is-dark is-small is-hidden' });

		this.swapSelect = el('select', {
			attrs: {
				'aria-label': 'Swap player slot',
				'data-testid': `setup-swap-${idx}`,
			},
		});
		this.swapSelect.addEventListener('change', () => {
			if (!this.swapSelect.value) return;
			const targetIdx = parseInt(this.swapSelect.value, 10);
			if (Number.isInteger(targetIdx) && targetIdx !== this.idx) {
				this.clearPendingSelections();
				this.debouncedNameSend.cancel();
				this.debouncedAvatarSend.cancel();
				this.onSwapPlayers?.(this.idx, targetIdx);
				remoteAPI.swapPlayers(this.idx, targetIdx);
			}
			this.swapSelect.value = '';
		});

		this.removeBtn = el('button', {
			type: 'button',
			className: 'button is-small is-danger is-light',
			text: 'Remove',
			attrs: { 'data-testid': `remove-player-${idx}` },
		});
		this.removeBtn.addEventListener('click', () => {
			const count = roomState?.players?.length || 0;
			if (
				count <= 2 &&
				!window.confirm(
					`Remove Player ${this.idx + 1}? Rooms normally require at least 2 players.`
				)
			) {
				return;
			}
			this.clearPendingSelections();
			this.debouncedNameSend.cancel();
			this.debouncedAvatarSend.cancel();
			remoteAPI.removePlayer(this.idx);
		});

		const header = el(
			'div',
			{
				className:
					'is-flex is-flex-wrap-wrap is-align-items-center is-justify-content-space-between mb-3',
				attrs: { style: 'gap: 0.4rem' },
			},
			el(
				'div',
				{
					className: 'is-flex is-align-items-center',
					attrs: { style: 'gap: 0.4rem' },
				},
				this.statusDot,
				this.titleEl,
				this.matchTag
			),
			el(
				'div',
				{
					className: 'is-flex is-align-items-center',
					attrs: { style: 'gap: 0.35rem' },
				},
				el('div', { className: 'select is-small' }, this.swapSelect),
				this.removeBtn
			)
		);

		// Producer select
		this.producerSelect = el('select', {
			attrs: { 'data-testid': `setup-producer-${idx}` },
		});
		this.producerSelect.addEventListener('change', () => {
			this.pendingProducerId = this.producerSelect.value || '';
			this.pendingProducerAt = Date.now();
			this._schedulePendingProducerTimeout();
			this.debouncedNameSend.cancel();
			this.debouncedAvatarSend.cancel();
			remoteAPI.setPlayer(this.idx, this.pendingProducerId);
		});

		const producerField = el(
			'div',
			{ className: 'field' },
			el('label', { className: 'label is-small', text: 'Producer' }),
			el(
				'div',
				{ className: 'control' },
				el(
					'div',
					{ className: 'select is-small is-fullwidth' },
					this.producerSelect
				)
			)
		);

		// Quick User Map (private/LAN servers only)
		let userField = null;
		this.userField = null;
		this.userSelect = null;
		this.userFilterInput = null;
		if (Array.isArray(bootstrap.users)) {
			this.userFilterInput = el('input', {
				type: 'search',
				className: 'input is-small mb-1',
				attrs: {
					'placeholder': 'Filter users by name or login...',
					'data-testid': `setup-user-filter-${idx}`,
				},
			});
			this.userSelect = el('select', {
				attrs: { 'data-testid': `setup-user-${idx}` },
			});
			this._populateUserOptions('');

			this.userFilterInput.addEventListener('input', () => {
				this._populateUserOptions(this.userFilterInput.value);
			});
			this.userSelect.addEventListener('change', () => {
				if (!this.userSelect.value) return;
				this.pendingUserId = this.userSelect.value;
				this.pendingUserAt = Date.now();
				this.debouncedNameSend.cancel();
				this.debouncedAvatarSend.cancel();
				remoteAPI.setPlayerOnBehalfOfUser(this.idx, this.userSelect.value);
			});

			userField = el(
				'div',
				{
					className: `field${bootstrap.users.length === 0 ? ' is-hidden' : ''}`,
				},
				el('label', { className: 'label is-small', text: 'Quick User Map' }),
				el('div', { className: 'control' }, this.userFilterInput),
				el(
					'div',
					{ className: 'control' },
					el(
						'div',
						{ className: 'select is-small is-fullwidth' },
						this.userSelect
					)
				)
			);
			this.userField = userField;
		}

		// Display Name
		this.nameInput = el('input', {
			type: 'text',
			className: 'input is-small',
			attrs: {
				'placeholder': 'Display name',
				'data-testid': `setup-name-${idx}`,
			},
		});
		this.debouncedNameSend = debounce(() => {
			remoteAPI.setDisplayName(this.idx, this.nameInput.value.trim());
		}, DEBOUNCE_MS);
		this.nameInput.addEventListener('input', () => this.debouncedNameSend());
		this.nameInput.addEventListener('change', () => this.debouncedNameSend());

		const nameField = el(
			'div',
			{ className: 'field' },
			el('label', { className: 'label is-small', text: 'Display Name' }),
			el('div', { className: 'control' }, this.nameInput)
		);

		// Avatar URL + Preview
		this.avatarInput = el('input', {
			type: 'text',
			className: 'input is-small',
			attrs: {
				'placeholder': 'https://... avatar image URL',
				'data-testid': `setup-avatar-${idx}`,
			},
		});
		this.avatarImg = document.createElement('img');
		this.avatarImg.className = 'ntc-avatar-preview is-hidden';
		this.avatarImg.alt = 'Avatar preview';
		this.avatarImg.addEventListener('error', () => {
			this.avatarImg.classList.add('is-hidden');
		});

		this.debouncedAvatarSend = debounce(() => {
			const url = this.avatarInput.value.trim();
			remoteAPI.setProfileImageURL(this.idx, url);
			this._updateAvatarPreview(url);
		}, DEBOUNCE_MS);

		this.avatarInput.addEventListener('input', () => {
			this._updateAvatarPreview(this.avatarInput.value.trim());
			this.debouncedAvatarSend();
		});
		this.avatarInput.addEventListener('change', () =>
			this.debouncedAvatarSend()
		);

		const avatarField = el(
			'div',
			{ className: 'field' },
			el('label', { className: 'label is-small', text: 'Avatar URL' }),
			el(
				'div',
				{
					className: 'is-flex is-align-items-center',
					attrs: { style: 'gap: 0.5rem' },
				},
				el('div', { className: 'control is-expanded' }, this.avatarInput),
				this.avatarImg
			)
		);

		// Country selector + Flag preview
		this.countrySelect = el('select', {
			attrs: { 'data-testid': `setup-country-${idx}` },
		});
		const defaultCountryOpt = el('option', {
			text: 'Country',
			attrs: { value: '' },
		});
		this.countrySelect.append(defaultCountryOpt);
		bootstrap.countries.forEach(c => {
			this.countrySelect.append(
				el('option', { text: c.name, attrs: { value: c.code } })
			);
		});

		this.flagImg = el('img', {
			className: 'ntc-flag-md is-hidden',
			attrs: { alt: 'Country flag' },
		});
		this.flagImg.addEventListener('error', () => {
			this.flagImg.classList.add('is-hidden');
		});

		this.countrySelect.addEventListener('change', () => {
			const code = (this.countrySelect.value || '').trim().toUpperCase();
			this.pendingCountryCode = code;
			this.pendingCountryAt = Date.now();
			remoteAPI.setCountryCode(this.idx, code);
			this._updateFlagPreview(code);
		});

		const countryField = el(
			'div',
			{ className: 'field' },
			el('label', { className: 'label is-small', text: 'Country' }),
			el(
				'div',
				{
					className: 'is-flex is-align-items-center',
					attrs: { style: 'gap: 0.5rem' },
				},
				el(
					'div',
					{ className: 'control is-expanded' },
					el(
						'div',
						{ className: 'select is-small is-fullwidth' },
						this.countrySelect
					)
				),
				this.flagImg
			)
		);

		// VDO.Ninja bar
		this.vdoLink = el('a', {
			className: 'is-size-7 ntc-mono has-text-link-light',
			attrs: {
				target: '_blank',
				rel: 'noopener noreferrer',
				style:
					'max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: inline-block; min-width: 0',
			},
		});
		this.vdoCopyBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark',
			text: 'Copy',
		});
		this.vdoPlayBtn = el('button', {
			type: 'button',
			className: 'button is-small is-info is-light',
			text: '30s Preview',
		});
		this.vdoPreviewWrap = el('div', { className: 'mt-2 is-hidden' });

		this.vdoCopyBtn.addEventListener('click', () => {
			copyTextWithFeedback(this.vdoLink.href, this.vdoCopyBtn, 'Copy');
		});
		this.vdoPlayBtn.addEventListener('click', () => {
			if (this.vdoIframe) {
				this.stopVdoPreview();
			} else {
				this.startVdoPreview();
			}
		});

		this.vdoBox = el(
			'div',
			{
				className: 'ntc-seed-strip mt-3 is-hidden',
				attrs: { 'data-testid': `setup-vdo-${idx}` },
			},
			el(
				'div',
				{
					className:
						'is-flex is-flex-wrap-wrap is-align-items-center is-justify-content-space-between',
					attrs: { style: 'gap: 0.4rem' },
				},
				el(
					'div',
					{
						className: 'is-flex is-align-items-center',
						attrs: { style: 'gap: 0.4rem; min-width: 0' },
					},
					el('span', {
						className: 'tag is-dark is-small',
						text: 'VDO.Ninja',
					}),
					this.vdoLink
				),
				el(
					'div',
					{ className: 'buttons are-small mb-0' },
					this.vdoCopyBtn,
					this.vdoPlayBtn
				)
			),
			this.vdoPreviewWrap
		);

		this.card.append(
			...[
				header,
				producerField,
				userField,
				nameField,
				avatarField,
				countryField,
				this.vdoBox,
			].filter(Boolean)
		);
		this.column.append(this.card);
	}

	refreshUsers() {
		if (!Array.isArray(bootstrap.users)) return;
		if (this.userField) {
			this.userField.classList.toggle(
				'is-hidden',
				bootstrap.users.length === 0
			);
		}
		if (this.userSelect) {
			this._populateUserOptions(this.userFilterInput?.value || '');
		}
	}

	_populateUserOptions(query) {
		if (!this.userSelect || !bootstrap.users) return;
		const currentVal = this.userSelect.value;
		const q = (query || '').trim().toLowerCase();
		const opts = [
			el('option', { text: 'Select user...', attrs: { value: '' } }),
		];
		for (const u of bootstrap.users) {
			const label = `${u.display_name || ''} (${u.login || ''})`;
			if (q && !label.toLowerCase().includes(q)) continue;
			opts.push(
				el('option', {
					text: label,
					attrs: { value: String(u.id) },
				})
			);
		}
		this.userSelect.replaceChildren(...opts);
		if (currentVal && opts.some(o => o.value === currentVal)) {
			this.userSelect.value = currentVal;
		}
	}

	_updateAvatarPreview(rawUrl) {
		const safe = sanitizeUrl(rawUrl);
		if (safe && (safe.startsWith('https://') || safe.startsWith('http://'))) {
			if (this.avatarImg.getAttribute('src') !== safe) {
				this.avatarImg.src = safe;
			}
			this.avatarImg.classList.remove('is-hidden');
		} else {
			this.avatarImg.classList.add('is-hidden');
		}
	}

	_updateFlagPreview(code) {
		const flagSrc = getFlagSrc(code);
		if (flagSrc) {
			if (this.flagImg.getAttribute('src') !== flagSrc) {
				this.flagImg.src = flagSrc;
			}
			this.flagImg.classList.remove('is-hidden');
		} else {
			this.flagImg.classList.add('is-hidden');
		}
	}

	setVdoNinjaURL(rawUrl) {
		const info = buildVdoNinjaViewerUrl(rawUrl);
		if (!info) {
			this.stopVdoPreview();
			this.vdoLink.textContent = '';
			this.vdoLink.removeAttribute('href');
			this.vdoBox.classList.add('is-hidden');
			return;
		}
		if (this.vdoLink.href !== info.href) {
			this.stopVdoPreview();
		}
		this.vdoLink.href = info.href;
		this.vdoLink.textContent = info.label;
		this.vdoBox.classList.remove('is-hidden');
	}

	startVdoPreview() {
		const href = sanitizeUrl(this.vdoLink.href);
		if (!href) return;
		this.stopVdoPreview();

		const iframe = document.createElement('iframe');
		iframe.className = 'ntc-vdo-frame';
		iframe.setAttribute(
			'allow',
			'autoplay;camera;microphone;fullscreen;picture-in-picture;display-capture;midi;geolocation;gyroscope;'
		);
		iframe.src = href;

		this.vdoIframe = iframe;
		this.vdoPreviewWrap.replaceChildren(iframe);
		this.vdoPreviewWrap.classList.remove('is-hidden');
		this.vdoPlayBtn.textContent = 'Stop Preview';

		this.vdoPreviewTimer = setTimeout(() => {
			this.stopVdoPreview();
		}, VDO_PREVIEW_MS);
	}

	stopVdoPreview() {
		if (this.vdoPreviewTimer) {
			clearTimeout(this.vdoPreviewTimer);
			this.vdoPreviewTimer = null;
		}
		if (this.vdoIframe) {
			this.vdoIframe.remove();
			this.vdoIframe = null;
		}
		this.vdoPreviewWrap.replaceChildren();
		this.vdoPreviewWrap.classList.add('is-hidden');
		this.vdoPlayBtn.textContent = '30s Preview';
	}

	_clearPendingProducer() {
		this.pendingProducerId = undefined;
		this.pendingProducerAt = 0;
		if (this.pendingProducerTimer) {
			clearTimeout(this.pendingProducerTimer);
			this.pendingProducerTimer = null;
		}
	}

	clearPendingSelections() {
		this._clearPendingProducer();
		this.pendingUserId = undefined;
		this.pendingUserAt = 0;
		this.pendingCountryCode = undefined;
		this.pendingCountryAt = 0;
	}

	_schedulePendingProducerTimeout() {
		if (this.pendingProducerTimer) {
			clearTimeout(this.pendingProducerTimer);
		}
		this.pendingProducerTimer = setTimeout(() => {
			this.pendingProducerTimer = null;
			if (this.pendingProducerId === undefined) return;
			const player = roomState?.players?.[this.idx];
			if (!player) {
				this._clearPendingProducer();
				return;
			}
			this._clearPendingProducer();
			const { producersById, sortedProducers, assignedIds } =
				buildProducerLookup(roomState);
			this.update(
				player,
				roomState,
				producersById,
				sortedProducers,
				assignedIds
			);
		}, PRODUCER_PENDING_TIMEOUT_MS);
	}

	setIndex(idx, topology = 'single_match') {
		if (this.idx !== idx) {
			this.debouncedNameSend.cancel();
			this.debouncedAvatarSend.cancel();
			this.clearPendingSelections();
		}
		this.idx = idx;
		this.column.className =
			topology === 'group'
				? 'column is-6-tablet is-4-widescreen'
				: 'column is-6-tablet';
		this.card.id = `player-setup-${idx}`;
		this.card.dataset.testid = `setup-card-${idx}`;
		this.swapSelect.dataset.testid = `setup-swap-${idx}`;
		this.removeBtn.dataset.testid = `remove-player-${idx}`;
		this.producerSelect.dataset.testid = `setup-producer-${idx}`;
		if (this.userFilterInput) {
			this.userFilterInput.dataset.testid = `setup-user-filter-${idx}`;
		}
		if (this.userSelect) {
			this.userSelect.dataset.testid = `setup-user-${idx}`;
		}
		this.nameInput.dataset.testid = `setup-name-${idx}`;
		this.avatarInput.dataset.testid = `setup-avatar-${idx}`;
		this.countrySelect.dataset.testid = `setup-country-${idx}`;
		this.vdoBox.dataset.testid = `setup-vdo-${idx}`;
		this.titleEl.textContent = `Player ${idx + 1}`;
	}

	focusEditor() {
		this.card.scrollIntoView({ behavior: 'smooth', block: 'center' });
		this.card.classList.add('ntc-scroll-highlight');
		setTimeout(() => {
			this.card.classList.remove('ntc-scroll-highlight');
		}, 1400);
		this.nameInput.focus();
	}

	destroy() {
		this.debouncedNameSend.cancel();
		this.debouncedAvatarSend.cancel();
		this.clearPendingSelections();
		this.stopVdoPreview();
		this.column.remove();
	}

	update(player, state, producersById, sortedProducers, assignedIds) {
		const nextPlayerId = player.id ? String(player.id) : '';
		const occupantChanged =
			this.boundPlayerId !== null && this.boundPlayerId !== nextPlayerId;
		const pendingResolution = resolveDesiredProducerId({
			serverPlayerId: nextPlayerId,
			pendingProducerId: this.pendingProducerId,
			pendingProducerAt: this.pendingProducerAt,
			producersById,
			timeoutMs: PRODUCER_PENDING_TIMEOUT_MS,
		});
		const desiredId = pendingResolution.desiredId;

		if (pendingResolution.confirmed) {
			// Server confirmed our own producerSelect change; keep any typing started immediately after selection.
			this._clearPendingProducer();
		} else {
			this.pendingProducerId = pendingResolution.nextPendingProducerId;
			this.pendingProducerAt = pendingResolution.nextPendingProducerAt;
			if (this.pendingProducerId === undefined && this.pendingProducerTimer) {
				clearTimeout(this.pendingProducerTimer);
				this.pendingProducerTimer = null;
			}
			if (occupantChanged && this.pendingProducerId === undefined) {
				this.debouncedNameSend.cancel();
				this.debouncedAvatarSend.cancel();
			}
		}
		if (occupantChanged) {
			this.pendingUserId = undefined;
			this.pendingUserAt = 0;
			this.pendingCountryCode = undefined;
			this.pendingCountryAt = 0;
			if (this.userFilterInput) {
				this.userFilterInput.value = '';
				this._populateUserOptions('');
			}
		}
		this.boundPlayerId = nextPlayerId;

		const producer = nextPlayerId ? producersById.get(nextPlayerId) : null;
		const isOnline = Boolean(producer);
		const isAssigned = Boolean(nextPlayerId);

		this.statusDot.classList.toggle('is-online', isAssigned && isOnline);
		this.statusDot.classList.toggle('is-offline', isAssigned && !isOnline);
		this.statusDot.classList.toggle('is-unassigned', !isAssigned);

		const topology = getTopology(state);
		if (topology === 'dual_match' && this.idx < 4) {
			this.matchTag.textContent = this.idx < 2 ? 'Match 1' : 'Match 2';
			this.matchTag.classList.remove('is-hidden');
		} else {
			this.matchTag.classList.add('is-hidden');
		}

		// Swap select options
		const total = state.players.length;
		const swapSig = `${total}:${this.idx}`;
		if (this.swapSelect.dataset.sig !== swapSig) {
			this.swapSelect.dataset.sig = swapSig;
			const swapOpts = [
				el('option', { text: 'Swap...', attrs: { value: '' } }),
			];
			for (let i = 0; i < total; i++) {
				if (i === this.idx) continue;
				swapOpts.push(
					el('option', { text: `Player ${i + 1}`, attrs: { value: String(i) } })
				);
			}
			this.swapSelect.replaceChildren(...swapOpts);
		}
		this.swapSelect.disabled = total < 2;

		// Producer select (sorted alphabetically by login, mark assigned elsewhere)
		const producerOptions = buildProducerOptions(
			sortedProducers,
			assignedIds,
			player
		);
		const prodSig = `${desiredId}>${producerOptions
			.map(o => `${o.value}:${o.label}`)
			.join('|')}`;
		if (
			prodSig !== this.lastProducersSig ||
			this.producerSelect.value !== desiredId ||
			this.producerSelect.selectedIndex === -1
		) {
			this.lastProducersSig = prodSig;
			reconcileSelectOptions(
				this.producerSelect,
				producerOptions,
				desiredId,
				(value, label) => el('option', { text: label, attrs: { value } })
			);
		}

		if (this.userSelect) {
			const mappedId = player.on_behalf_of_user
				? String(player.on_behalf_of_user)
				: '';
			const userRes = resolvePendingSelectValue({
				serverValue: mappedId,
				pendingValue: this.pendingUserId,
				pendingAt: this.pendingUserAt,
				timeoutMs: PRODUCER_PENDING_TIMEOUT_MS,
			});
			this.pendingUserId = userRes.nextPendingValue;
			this.pendingUserAt = userRes.nextPendingAt;
			const desiredUserId = userRes.desiredValue;
			if (
				!desiredUserId ||
				Array.from(this.userSelect.options).some(o => o.value === desiredUserId)
			) {
				setSelectValue(this.userSelect, desiredUserId);
			}
		}

		// Name, Avatar, Country
		setFieldValueSafely(
			this.nameInput,
			player.display_name || '',
			this.debouncedNameSend.isPending()
		);
		setFieldValueSafely(
			this.avatarInput,
			player.profile_image_url || '',
			this.debouncedAvatarSend.isPending()
		);
		if (!this.debouncedAvatarSend.isPending()) {
			this._updateAvatarPreview(player.profile_image_url || '');
		}

		const serverCountryCode = (player.country_code || '').trim().toUpperCase();
		const countryRes = resolvePendingSelectValue({
			serverValue: serverCountryCode,
			pendingValue: this.pendingCountryCode,
			pendingAt: this.pendingCountryAt,
			timeoutMs: PRODUCER_PENDING_TIMEOUT_MS,
		});
		this.pendingCountryCode = countryRes.nextPendingValue;
		this.pendingCountryAt = countryRes.nextPendingAt;
		const desiredCountryCode = countryRes.desiredValue;
		setSelectValue(this.countrySelect, desiredCountryCode);
		this._updateFlagPreview(desiredCountryCode);

		this.setVdoNinjaURL(player.vdo_ninja_url || '');
	}
}

/**
 * Players Tab Controller.
 */
class PlayersTabController {
	constructor(container) {
		this.container = container;
		this.cards = [];
		this.lastPlayerCount = 0;

		this.autoJoinCheckbox = el('input', {
			type: 'checkbox',
			attrs: { 'data-testid': 'players-autojoin' },
		});
		this.autoJoinCheckbox.addEventListener('change', () => {
			remoteAPI.allowAutoJoin(this.autoJoinCheckbox.checked);
		});

		this.slotCountPill = el('span', {
			className: 'tag is-dark',
			text: '0 / 16 slots',
		});

		this.addPlayerBtn = el('button', {
			type: 'button',
			className: 'button is-small is-primary',
			text: '+ Add Player',
			attrs: { 'data-testid': 'add-player' },
		});
		this.addPlayerBtn.addEventListener('click', () => {
			remoteAPI.addPlayer();
		});

		const topBar = el(
			'div',
			{ className: 'ntc-panel-card p-3 mb-4' },
			el(
				'div',
				{
					className:
						'is-flex is-flex-wrap-wrap is-align-items-center is-justify-content-space-between',
					attrs: { style: 'gap: 0.75rem' },
				},
				el(
					'div',
					{
						className: 'is-flex is-align-items-center',
						attrs: { style: 'gap: 0.75rem' },
					},
					el(
						'label',
						{
							className: 'checkbox is-size-7 has-text-weight-semibold',
							attrs: {
								style: 'display: inline-flex; align-items: center; gap: 0.4rem',
							},
						},
						this.autoJoinCheckbox,
						el('span', { text: 'Allow auto-join' })
					),
					this.slotCountPill
				),
				this.addPlayerBtn
			)
		);

		this.grid = el('div', { className: 'columns is-multiline' });
		this.container.replaceChildren(topBar, this.grid);
	}

	refreshUsers() {
		this.cards.forEach(card => card.refreshUsers());
	}

	render(state, producersById) {
		this.autoJoinCheckbox.checked = Boolean(state.autojoin);

		const nextCount = state.players.length;
		const shrunk = nextCount < this.lastPlayerCount;
		this.lastPlayerCount = nextCount;

		this.slotCountPill.textContent = `${nextCount} / ${MAX_PLAYERS} slots`;
		this.addPlayerBtn.disabled = nextCount >= MAX_PLAYERS;

		while (this.cards.length > nextCount) {
			this.cards.pop().destroy();
		}
		while (this.cards.length < nextCount) {
			const card = new PlayerSetupCard(this.cards.length, {
				onSwapPlayers: () => this.clearAllPendingSelections(),
			});
			this.cards.push(card);
			this.grid.append(card.column);
		}

		if (shrunk) {
			this.clearAllPendingSelections();
		}

		const { sortedProducers, assignedIds } = buildProducerLookup(state);

		const topology = getTopology(state);
		this.cards.forEach((card, idx) => {
			card.setIndex(idx, topology);
			card.update(
				state.players[idx],
				state,
				producersById,
				sortedProducers,
				assignedIds
			);
		});
	}

	clearAllPendingSelections() {
		this.cards.forEach(card => {
			card.clearPendingSelections();
			card.debouncedNameSend.cancel();
			card.debouncedAvatarSend.cancel();
		});
	}

	focusPlayer(idx) {
		const card = this.cards[idx];
		card?.focusEditor();
	}

	setVdoNinjaURL(idx, url) {
		this.cards[idx]?.setVdoNinjaURL(url);
	}
}

/**
 * Settings Tab Controller.
 */
class SettingsTabController {
	constructor(container) {
		this.container = container;

		this.bestOfSelect = el('select', {
			attrs: { 'data-testid': 'settings-bestof' },
		});
		for (let n = 3; n <= MAX_BEST_OF; n += 2) {
			this.bestOfSelect.append(
				el('option', { text: `Best of ${n}`, attrs: { value: String(n) } })
			);
		}
		this.bestOfSelect.addEventListener('change', () => {
			remoteAPI.setBestOf(parseInt(this.bestOfSelect.value, 10));
		});

		this.curtainInput = el('input', {
			type: 'text',
			className: 'input is-small',
			attrs: {
				'placeholder': 'https://... curtain logo image URL',
				'data-testid': 'settings-curtain-logo',
			},
		});
		this.clearCurtainBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark',
			text: 'Clear',
			attrs: { 'data-testid': 'settings-clear-curtain' },
		});
		this.curtainPreview = document.createElement('img');
		this.curtainPreview.className = 'ntc-curtain-preview mt-2 is-hidden';
		this.curtainPreview.alt = 'Curtain logo preview';
		this.curtainPreview.addEventListener('error', () => {
			this.curtainPreview.classList.add('is-hidden');
		});
		this.customCurtainNote = el('p', {
			className: 'help is-warning is-hidden',
			text: 'Note: The connected layout uses a custom curtain that may override this logo URL.',
		});

		this.debouncedCurtainSend = debounce(() => {
			const val = this.curtainInput.value.trim();
			remoteAPI.setCurtainLogo(val || null);
			this._updateCurtainPreview(val);
		}, DEBOUNCE_MS);

		this.curtainInput.addEventListener('input', () => {
			this._updateCurtainPreview(this.curtainInput.value.trim());
			this.debouncedCurtainSend();
		});
		this.curtainInput.addEventListener('change', () => {
			this.debouncedCurtainSend();
		});
		this.clearCurtainBtn.addEventListener('click', () => {
			this.debouncedCurtainSend.cancel();
			this.curtainInput.value = '';
			this._updateCurtainPreview('');
			remoteAPI.setCurtainLogo(null);
		});

		this.autoJoinCheckbox = el('input', {
			type: 'checkbox',
			attrs: { 'data-testid': 'settings-autojoin' },
		});
		this.autoJoinCheckbox.addEventListener('change', () => {
			remoteAPI.allowAutoJoin(this.autoJoinCheckbox.checked);
		});

		this.lockAfterTopOutCheckbox = el('input', {
			type: 'checkbox',
			attrs: { 'data-testid': 'settings-lock-after-topout' },
		});
		this.lockAfterTopOutCheckbox.addEventListener('change', () => {
			remoteAPI.setLockAfterGameOver(this.lockAfterTopOutCheckbox.checked);
		});

		this.topologyOverrideSelect = el('select', {
			attrs: { 'data-testid': 'settings-topology-override' },
		});
		this.topologyOverrideSelect.append(
			el('option', {
				text: 'Auto (Follow Connected Layout)',
				attrs: { value: '' },
			}),
			el('option', {
				text: '1v1 (Single Match)',
				attrs: { value: 'single_match' },
			}),
			el('option', {
				text: 'Dual Match (2 Concurrent)',
				attrs: { value: 'dual_match' },
			}),
			el('option', {
				text: 'Group / Multi-Player',
				attrs: { value: 'group' },
			})
		);
		this.topologyOverrideSelect.addEventListener('change', () => {
			remoteAPI.setTopologyOverride(this.topologyOverrideSelect.value || null);
		});

		const configCard = el(
			'div',
			{ className: 'ntc-panel-card p-4' },
			el('h2', { className: 'title is-5 mb-4', text: 'Event & Room Config' }),
			el(
				'div',
				{ className: 'field' },
				el('label', { className: 'label is-small', text: 'Match Format' }),
				el(
					'div',
					{ className: 'control' },
					el('div', { className: 'select is-small' }, this.bestOfSelect)
				)
			),
			el(
				'div',
				{ className: 'field' },
				el('label', { className: 'label is-small', text: 'Layout Topology' }),
				el(
					'div',
					{ className: 'control' },
					el(
						'div',
						{ className: 'select is-small' },
						this.topologyOverrideSelect
					)
				),
				el('p', {
					className: 'help is-size-7 has-text-grey',
					text: 'Override if a side layout alters the cockpit view or to stage Dual Match before OBS connects.',
				})
			),
			el(
				'div',
				{ className: 'field' },
				el('label', { className: 'label is-small', text: 'Curtain Logo URL' }),
				el(
					'div',
					{ className: 'field has-addons mb-1' },
					el('div', { className: 'control is-expanded' }, this.curtainInput),
					el('div', { className: 'control' }, this.clearCurtainBtn)
				),
				this.customCurtainNote,
				this.curtainPreview
			),
			el(
				'div',
				{ className: 'field mt-4' },
				el(
					'label',
					{
						className: 'checkbox is-size-7 has-text-weight-semibold',
						attrs: {
							style: 'display: inline-flex; align-items: center; gap: 0.4rem',
						},
					},
					this.autoJoinCheckbox,
					el('span', { text: 'Allow auto-join' })
				)
			),
			el(
				'div',
				{ className: 'field mt-3' },
				el(
					'label',
					{
						className: 'checkbox is-size-7 has-text-weight-semibold',
						attrs: {
							style: 'display: inline-flex; align-items: center; gap: 0.4rem',
						},
					},
					this.lockAfterTopOutCheckbox,
					el('span', { text: 'Lock After Top-Out' })
				),
				el('p', {
					className: 'help is-size-7 has-text-grey',
					text: "Hold each player's final score after top-out and ignore practice games until 5s Countdown or Unlock.",
				})
			)
		);

		// Connected View Diagnostics card
		this.diagLayout = el('span', { className: 'ntc-mono', text: 'None' });
		this.diagTopology = el('span', { className: 'ntc-mono', text: 'Unknown' });
		this.diagPlayers = el('span', { className: 'ntc-mono', text: '0' });
		this.diagFeatures = el('div', { className: 'tags' });
		this.diagViewsList = el('div', {
			className: 'mt-3',
			attrs: { 'data-testid': 'diag-connected-views' },
		});

		this.autoHideBtn = el('button', {
			type: 'button',
			className: 'button is-small is-dark',
			text: 'Auto-hide profile cards on next game: Off',
			attrs: { 'data-testid': 'settings-autohide-cards' },
		});
		this.autoHideBtn.addEventListener('click', () => {
			const next = !roomState?.hide_profile_card_on_next_game;
			remoteAPI.setHideProfileCardOnNextGame(next);
		});

		const diagnosticsCard = el(
			'div',
			{
				className: 'ntc-panel-card p-4',
				attrs: { 'data-testid': 'view-diagnostics' },
			},
			el('h2', {
				className: 'title is-5 mb-4',
				text: 'Connected View Diagnostics',
			}),
			el(
				'div',
				{ className: 'content is-small' },
				el(
					'p',
					{ className: 'mb-2' },
					el('strong', { text: 'Active Layout: ' }),
					this.diagLayout
				),
				el(
					'p',
					{ className: 'mb-2' },
					el('strong', { text: 'Topology: ' }),
					this.diagTopology
				),
				el(
					'p',
					{ className: 'mb-3' },
					el('strong', { text: 'Player Slots: ' }),
					this.diagPlayers
				)
			),
			el('div', {
				className: 'is-size-7 has-text-grey-light mb-2',
				text: 'Detected Layout Features:',
			}),
			this.diagFeatures,
			el('div', {
				className: 'is-size-7 has-text-grey-light mt-3 mb-1',
				text: 'Connected View Instances:',
			}),
			this.diagViewsList,
			el('hr', { className: 'my-4' }),
			this.autoHideBtn
		);

		this.container.replaceChildren(
			el(
				'div',
				{ className: 'columns' },
				el('div', { className: 'column is-6' }, configCard),
				el('div', { className: 'column is-6' }, diagnosticsCard)
			)
		);
	}

	_updateCurtainPreview(rawUrl) {
		const safe = sanitizeUrl(rawUrl);
		if (safe && (safe.startsWith('https://') || safe.startsWith('http://'))) {
			if (this.curtainPreview.getAttribute('src') !== safe) {
				this.curtainPreview.src = safe;
			}
			this.curtainPreview.classList.remove('is-hidden');
		} else {
			this.curtainPreview.classList.add('is-hidden');
		}
	}

	render(state) {
		setSelectValue(this.bestOfSelect, String(state.bestof || 5));
		setSelectValue(this.topologyOverrideSelect, state.topology_override || '');
		setFieldValueSafely(
			this.curtainInput,
			state.curtain_logo || '',
			this.debouncedCurtainSend.isPending()
		);
		if (!this.debouncedCurtainSend.isPending()) {
			this._updateCurtainPreview(state.curtain_logo || '');
		}

		const vm = getLayoutMeta(state);
		this.customCurtainNote.classList.toggle('is-hidden', !vm.custom_curtain);

		this.autoJoinCheckbox.checked = Boolean(state.autojoin);
		this.lockAfterTopOutCheckbox.checked = Boolean(state.lock_after_game_over);

		const autoHideOn = Boolean(state.hide_profile_card_on_next_game);
		this.autoHideBtn.textContent = `Auto-hide profile cards on next game: ${autoHideOn ? 'On' : 'Off'}`;
		this.autoHideBtn.className = autoHideOn
			? 'button is-small is-info'
			: 'button is-small is-dark';

		this.diagLayout.textContent = vm.layout || 'None';
		this.diagTopology.textContent = vm.topology || getTopology(state);
		this.diagPlayers.textContent = String(
			vm.players ?? state.players?.length ?? 0
		);

		const features = [
			['Runways', Boolean(vm.supports_runways)],
			['Focus', Boolean(vm.supports_focus)],
			['Hearts', vm.supports_hearts !== false],
			['Custom Curtain', Boolean(vm.custom_curtain)],
		];

		this.diagFeatures.replaceChildren(
			...features.map(([label, enabled]) =>
				el('span', {
					className: enabled ? 'tag is-success is-light' : 'tag is-dark',
					text: `${label}: ${enabled ? 'Yes' : 'No'}`,
				})
			)
		);

		const connectedViews = Array.isArray(state.connected_views)
			? state.connected_views
			: [];
		if (connectedViews.length === 0) {
			this.diagViewsList.replaceChildren(
				el('p', {
					className: 'is-size-7 has-text-grey',
					text: 'No views connected.',
				})
			);
		} else {
			this.diagViewsList.replaceChildren(
				...connectedViews.map(v => {
					const badges = [
						el('span', {
							className: 'tag is-dark ntc-mono',
							text: v.layout || 'unknown',
						}),
						el('span', {
							className: v.is_primary
								? 'tag is-info is-light'
								: v.is_secret
									? 'tag is-dark'
									: 'tag is-warning is-light',
							text: v.is_primary
								? 'Primary'
								: v.is_secret
									? 'Secondary'
									: 'Public',
						}),
					];
					if (v.match !== null && v.match !== undefined && v.match !== '') {
						badges.push(
							el('span', {
								className: 'tag is-link is-light ntc-mono',
								text: `match=${v.match}`,
							})
						);
					}
					return el('div', { className: 'tags mb-1' }, ...badges);
				})
			);
		}
	}
}

function updateHeader(state) {
	const producerCountEl = document.getElementById('producer_count_pill');
	const layoutPillEl = document.getElementById('layout_pill');

	const count = state.producers?.length || 0;
	if (producerCountEl) {
		producerCountEl.textContent = `${count} Producer${count === 1 ? '' : 's'}`;
	}

	if (layoutPillEl) {
		const views = Array.isArray(state.connected_views)
			? state.connected_views
			: [];
		const layoutName = getLayoutMeta(state).layout;
		const override = state.topology_override;
		const topo = getTopology(state);

		if (layoutName || override) {
			const distinctOther = layoutName
				? [
						...new Set(
							views.map(v => v.layout).filter(l => l && l !== layoutName)
						),
					]
				: [];
			const layoutLabel = layoutName
				? distinctOther.length > 0
					? `${layoutName} +${distinctOther.length}`
					: layoutName
				: null;
			const countSuffix = views.length > 1 ? ` (${views.length} views)` : '';
			const overrideSuffix = override ? ' (Override)' : '';
			layoutPillEl.textContent = layoutLabel
				? `${layoutLabel} • ${getTopologyLabel(topo)}${countSuffix}${overrideSuffix}`
				: `${getTopologyLabel(topo)}${overrideSuffix}`;
			layoutPillEl.className = override
				? 'tag is-info is-light'
				: 'tag is-success is-light';
			if (views.length > 0) {
				layoutPillEl.title = views
					.map(
						v =>
							`${v.layout || 'unknown'}${v.match ? ` (match=${v.match})` : ''} [${v.is_primary ? 'primary' : v.is_secret ? 'secondary' : 'public'}]`
					)
					.join(', ');
			} else {
				layoutPillEl.removeAttribute('title');
			}
		} else {
			layoutPillEl.textContent = 'No Layout Connected';
			layoutPillEl.className = 'tag is-warning is-light';
			layoutPillEl.removeAttribute('title');
		}
	}
}

function updateSlotSuggestionBanner(state) {
	const banner = document.getElementById('slot_suggestion_banner');
	const textEl = document.getElementById('slot_suggestion_text');
	const btn = document.getElementById('add_suggested_slots_btn');
	if (!banner || !textEl || !btn) return;

	const current = state?.players?.length || 0;
	const expected = getExpectedSlotCount(state);
	const missing = expected - current;

	if (missing <= 0) {
		banner.classList.add('is-hidden');
		return;
	}

	const meta = getLayoutMeta(state);
	const sourceLabel = state?.topology_override
		? `${getTopologyLabel(state.topology_override)} override`
		: meta.layout || 'Connected layout';

	textEl.textContent = `${sourceLabel} expects ${expected} player slots (room currently has ${current}).`;
	btn.textContent = `Add ${missing} Slot${missing === 1 ? '' : 's'}`;
	btn.dataset.targetSlots = String(expected);
	banner.classList.remove('is-hidden');
}

function setActiveTab(tabName) {
	document.querySelectorAll('[data-tab]').forEach(btn => {
		const isCurrent = btn.dataset.tab === tabName;
		btn.className = isCurrent
			? 'button is-small is-info'
			: 'button is-small is-dark';
		btn.setAttribute('aria-selected', isCurrent ? 'true' : 'false');
	});
	document.querySelectorAll('[data-panel]').forEach(panel => {
		panel.classList.toggle('is-hidden', panel.dataset.panel !== tabName);
	});
}

function showConnectionBanner(kind, message, { allowReconnect = true } = {}) {
	const banner = document.getElementById('connection_banner');
	const textEl = document.getElementById('connection_banner_text');
	const reconnectBtn = document.getElementById('reconnect_btn');
	if (!banner || !textEl) return;

	banner.className = `notification mb-4 ${kind}`;
	textEl.textContent = message;
	if (reconnectBtn) {
		reconnectBtn.classList.toggle('is-hidden', !allowReconnect);
	}
}

function hideConnectionBanner() {
	const banner = document.getElementById('connection_banner');
	if (!banner) return;
	banner.classList.add('is-hidden');
}

function bootstrapApp() {
	const roomIdBadge = document.getElementById('room_id_badge');
	if (roomIdBadge) {
		roomIdBadge.textContent = location.pathname.split('/')[3] || '_default';
	}

	const playerLink = document.getElementById('player_link');
	const copyPlayerLinkBtn = document.getElementById('copy_player_link');
	copyPlayerLinkBtn?.addEventListener('click', () => {
		copyTextWithFeedback(playerLink?.href, copyPlayerLinkBtn, 'Copy Link');
	});

	document.getElementById('reconnect_btn')?.addEventListener('click', () => {
		connection?.connect();
	});
	document.getElementById('reload_btn')?.addEventListener('click', () => {
		location.reload();
	});
	document
		.getElementById('add_suggested_slots_btn')
		?.addEventListener('click', event => {
			const target = parseInt(event.currentTarget.dataset.targetSlots, 10);
			if (Number.isInteger(target) && target > 0) {
				remoteAPI.ensurePlayerSlots(target);
			}
		});

	document.querySelectorAll('[data-tab]').forEach(btn => {
		btn.addEventListener('click', () => {
			setActiveTab(btn.dataset.tab);
		});
	});

	const livePanel = document.getElementById('panel_live');
	const playersPanel = document.getElementById('panel_players');
	const settingsPanel = document.getElementById('panel_settings');

	const playersTab = new PlayersTabController(playersPanel);
	const settingsTab = new SettingsTabController(settingsPanel);
	const liveTab = new LiveTabController(livePanel, {
		onEditPlayer: pIdx => {
			setActiveTab('players');
			playersTab.focusPlayer(pIdx);
		},
		onSwapPlayers: () => {
			playersTab.clearAllPendingSelections();
		},
	});

	const renderAll = state => {
		roomState = state;
		for (const [idx, ack] of consoleAcks.entries()) {
			const slotId = state.players?.[idx]?.id || null;
			if (!slotId || (ack.playerId && slotId !== ack.playerId)) {
				consoleAcks.delete(idx);
			}
		}
		const producersById = new Map(
			(state.producers || []).map(p => [String(p.id), p])
		);
		updateHeader(state);
		updateSlotSuggestionBanner(state);
		liveTab.render(state, producersById);
		playersTab.render(state, producersById);
		settingsTab.render(state);
	};

	const updateOwnerLink = owner => {
		if (!owner?.login || !playerLink) return;
		const url = `${location.protocol}//${location.host}/room/u/${owner.login}/producer`;
		playerLink.href = url;
		playerLink.textContent = url;
		if (copyPlayerLinkBtn) copyPlayerLinkBtn.disabled = false;
	};

	if (Array.isArray(bootstrap.users)) {
		const applyFreshUsers = rawUsers => {
			if (!Array.isArray(rawUsers)) return;
			const normalized = rawUsers
				.map(u => ({
					...u,
					display_name: (u.display_name || '').replace(/^\d+\.\s+/, ''),
				}))
				.sort((u1, u2) =>
					u1.display_name.toLowerCase() < u2.display_name.toLowerCase() ? -1 : 1
				);
			bootstrap.users.splice(0, bootstrap.users.length, ...normalized);
			playersTab.refreshUsers();
		};

		let lastPlayersFetchAt = 0;
		const fetchFreshUsers = () => {
			const now = Date.now();
			if (now - lastPlayersFetchAt < 3000) return;
			lastPlayersFetchAt = now;
			fetch('/events/api/players')
				.then(r => (r.ok ? r.json() : null))
				.then(data => {
					if (data?.players) applyFreshUsers(data.players);
				})
				.catch(() => {});
		};

		window.addEventListener('focus', fetchFreshUsers);
		try {
			const es = new EventSource('/events/api/roster/stream');
			const onRosterEvent = ev => {
				try {
					const data = JSON.parse(ev.data || '{}');
					if (data?.players) applyFreshUsers(data.players);
				} catch (_err) {
					// ignore malformed SSE chunk
				}
			};
			es.addEventListener('snapshot', onRosterEvent);
			es.addEventListener('players:updated', onRosterEvent);
			es.onerror = () => {};
		} catch (_err) {
			// ignore when EventSource is unavailable
		}
	}

	window.connection = connection = new Connection();

	connection.onBreak = () => {
		showConnectionBanner(
			'is-warning',
			'WebSocket connection lost. Attempting to reconnect...'
		);
	};

	connection.onResume = () => {
		hideConnectionBanner();
		remoteAPI.getState();
	};

	connection.onKicked = reason => {
		const message =
			reason === 'concurrency_limit'
				? 'Disconnected: another Match Admin session took over this room.'
				: reason === 'forbidden'
					? 'Access forbidden: only the room owner can open Match Admin.'
					: `Disconnected from room (${reason || 'kicked'}).`;
		showConnectionBanner('is-danger', message, { allowReconnect: false });
	};

	connection.onMessage = message => {
		if (!Array.isArray(message)) return;
		const [command, ...args] = message;

		switch (command) {
			case 'state': {
				hideConnectionBanner();
				renderAll(args[0]);
				break;
			}
			case 'setOwner':
			case 'setViewMeta': {
				updateOwnerLink(args[0]);
				break;
			}
			case 'setVdoNinjaURL': {
				const [pIdx, url] = args;
				if (roomState?.players?.[pIdx]) {
					roomState.players[pIdx].vdo_ninja_url = url;
				}
				playersTab.setVdoNinjaURL(pIdx, url);
				break;
			}
			case 'setReady': {
				const [pIdx, readyBool] = args;
				if (roomState?.players?.[pIdx]) {
					roomState.players[pIdx].ready = Boolean(readyBool);
					renderAll(roomState);
				}
				break;
			}
			case 'consoleAck': {
				const [pIdx, cmd, result] = args;
				if (pIdx !== null && pIdx !== undefined) {
					if (consoleAckTimers.has(pIdx)) {
						clearTimeout(consoleAckTimers.get(pIdx));
						consoleAckTimers.delete(pIdx);
					}
					consoleAcks.set(pIdx, {
						cmd,
						playerId: roomState?.players?.[pIdx]?.id || null,
						...(result || {}),
						ts: Date.now(),
					});
					if (cmd === 'setSeed' && result?.seed && roomState?.players?.[pIdx]) {
						roomState.players[pIdx].last_seed = result.seed;
						roomState.players[pIdx].last_seed_status = result.ok
							? 'ok'
							: 'failed';
					} else if (cmd !== 'setSeed') {
						const t = setTimeout(() => {
							consoleAckTimers.delete(pIdx);
							const cur = consoleAcks.get(pIdx);
							if (cur && cur.cmd === cmd) {
								consoleAcks.delete(pIdx);
								if (roomState) renderAll(roomState);
							}
						}, 8100);
						consoleAckTimers.set(pIdx, t);
					}
				}
				if (roomState) {
					renderAll(roomState);
				}
				break;
			}
			default: {
				console.log(`Received unknown command ${command}`);
			}
		}
	};
}

bootstrapApp();
