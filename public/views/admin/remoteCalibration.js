import { peerServerOptions } from '/views/constants.js';
import { getSerializableConfigCopy } from '/producer/ConfigUtils.js';
import { CaptureDriver } from '/producer/CaptureDriver.js';
import { createOCRInstance } from '/producer/ocrStrategy.js';

let activeCleanup = null;

function createDoneCheckmark() {
	const span = document.createElement('span');
	span.className = 'done-check';
	span.setAttribute('aria-hidden', 'true');

	const svgNS = 'http://www.w3.org/2000/svg';
	const svg = document.createElementNS(svgNS, 'svg');
	svg.setAttribute('width', '16');
	svg.setAttribute('height', '16');
	svg.setAttribute('viewBox', '0 0 20 20');
	svg.setAttribute('fill', 'none');

	const path = document.createElementNS(svgNS, 'path');
	path.setAttribute('d', 'M3.5 10.5L8 15L16.5 5.5');
	path.setAttribute('stroke', 'currentColor');
	path.setAttribute('stroke-width', '3.5');
	path.setAttribute('stroke-linecap', 'round');
	path.setAttribute('stroke-linejoin', 'round');

	svg.appendChild(path);
	span.appendChild(svg);
	return span;
}

/**
 * Starts a remote calibration session for a player slot, opening the
 * `#remote_calibration_progress` modal and `/remote_calibration` iframe overlay.
 *
 * @param {object} options
 * @param {number} options.playerIdx
 * @param {string} options.playerName
 * @param {string} options.connectionId
 * @param {(playerIdx: number, peerId: string) => void} options.requestRemoteCalibration
 * @param {((playerIdx: number) => void)|null} [options.restartOcr]
 */
export function startRemoteCalibration({
	playerIdx,
	playerName,
	connectionId,
	requestRemoteCalibration,
	restartOcr = null,
}) {
	if (!connectionId) {
		console.warn('Cannot start remote calibration: WebSocket not connected');
		return;
	}

	if (activeCleanup) {
		activeCleanup();
		activeCleanup = null;
	}

	const modal = document.querySelector('#remote_calibration_progress');
	if (!modal) {
		console.error('Missing #remote_calibration_progress dialog');
		return;
	}

	// Replace cancel button to drop any leftover listeners
	const oldCancelBtn = modal.querySelector('button.cancel');
	const newCancelBtn = oldCancelBtn.cloneNode(true);
	oldCancelBtn.parentNode.replaceChild(newCancelBtn, oldCancelBtn);

	modal.showModal();

	const progress = {
		loadUI: { label: 'Loading configuration UI', status: undefined },
		connecting: { label: 'Connecting as Peer', status: undefined },
		requesting: {
			label: 'Requesting remote calibration call from player',
			status: undefined,
		},
		waitingForFrame: { label: 'Waiting for first frame', status: undefined },
	};

	const updateModal = () => {
		const messages = modal.querySelector('.messages');
		messages.replaceChildren(
			...Object.values(progress).map(({ label, status }) => {
				const p = document.createElement('p');
				if (status === undefined) {
					p.classList.add('pending');
					p.textContent = `${label}: ...`;
				} else {
					p.append(
						document.createTextNode(`${label}: DONE`),
						createDoneCheckmark()
					);
				}
				return p;
			})
		);
	};

	updateModal();

	let overlay = document.createElement('iframe');
	Object.assign(overlay.style, {
		position: 'fixed',
		top: '0',
		left: '0',
		width: '100vw',
		height: '100vh',
		backgroundColor: 'rgba(0, 0, 0, 0.8)',
		zIndex: '9999',
		overflowY: 'auto',
		overflowX: 'hidden',
		margin: 0,
		padding: 0,
		border: 0,
	});

	let peer = null;
	let dataConnection = null;
	let driver = null;
	let ocr = null;
	let saveCloseTimer = null;
	let modalCloseTimer = null;
	let cleanedUp = false;

	const onModalCancel = event => {
		event.preventDefault();
		clearAll();
	};

	const clearAll = () => {
		if (cleanedUp) return;
		cleanedUp = true;

		if (modalCloseTimer) {
			clearTimeout(modalCloseTimer);
			modalCloseTimer = null;
		}

		if (saveCloseTimer) {
			clearTimeout(saveCloseTimer);
			saveCloseTimer = null;
		}

		if (activeCleanup === clearAll) {
			activeCleanup = null;
		}

		modal.removeEventListener('cancel', onModalCancel);
		if (modal.open) {
			modal.close();
		}
		newCancelBtn.removeEventListener('click', clearAll);

		if (overlay) {
			overlay.remove();
			overlay = null;
		}

		try {
			dataConnection?.close?.();
		} catch (_err) {}
		dataConnection = null;

		try {
			driver?.destroy?.();
		} catch (_err) {}
		driver = null;

		try {
			ocr?.destroy?.();
		} catch (_err) {}
		ocr = null;

		try {
			peer?.destroy?.();
		} catch (_err) {}
		peer = null;
	};

	activeCleanup = clearAll;
	modal.addEventListener('cancel', onModalCancel);
	newCancelBtn.addEventListener('click', clearAll);

	overlay.addEventListener('load', () => {
		if (cleanedUp || !overlay) return;

		progress.loadUI.status = true;
		updateModal();

		const doc = overlay.contentDocument || overlay.contentWindow.document;
		const closeOnly = doc.getElementById('close_only');
		const saveAndClose = doc.getElementById('save_and_close');
		const restartOcrWrap = doc.getElementById('restart_ocr_wrap');
		const restartOcrCheckbox = doc.getElementById('restart_ocr_after_save');

		// Unhide "Close WITHOUT Saving" so operators can exit cleanly
		closeOnly?.classList.remove('is-hidden');

		if (restartOcrCheckbox) {
			restartOcrCheckbox.checked = false;
		}
		restartOcrWrap?.classList.toggle(
			'is-hidden',
			typeof restartOcr !== 'function'
		);

		const nameEl = doc.getElementById('name');
		if (nameEl) {
			nameEl.textContent = playerName || `Player ${playerIdx + 1}`;
		}

		const saveConfig = names => {
			if (!dataConnection?.metadata?.config) return;

			let config = getSerializableConfigCopy(dataConnection.metadata.config);

			// Cleanup to send just the crop per task
			for (const [name, task] of Object.entries(config.tasks)) {
				config.tasks[name] = { crop: task.crop };
			}

			if (names) {
				config = {
					tasks: names.reduce((acc, name) => {
						acc[name] = { crop: config.tasks[name].crop };
						return acc;
					}, {}),
				};
			}

			dataConnection.send({ config });
		};

		closeOnly?.addEventListener('click', clearAll);
		saveAndClose?.addEventListener('click', () => {
			const shouldRestartOcr = Boolean(
				restartOcrCheckbox?.checked && typeof restartOcr === 'function'
			);
			if (saveAndClose) saveAndClose.disabled = true;
			if (restartOcrCheckbox) restartOcrCheckbox.disabled = true;
			saveConfig();
			// Brief delay so the WebRTC DataChannel can flush { config } before restarting OCR and closing
			saveCloseTimer = setTimeout(() => {
				if (shouldRestartOcr) {
					restartOcr(playerIdx);
				}
				clearAll();
			}, 150);
		});

		const calibration = doc.getElementById('calibration');
		const peerid = `${connectionId}-${playerIdx}`;

		peer = new Peer(peerid, peerServerOptions);

		peer.on('error', err => {
			console.error('Admin peer connection error:', err);
		});

		peer.on('connection', async dc => {
			if (cleanedUp) {
				try {
					dc.close?.();
				} catch (_err) {}
				return;
			}

			// Clean up any previous connection resources before wiring a new one
			if (modalCloseTimer) {
				clearTimeout(modalCloseTimer);
				modalCloseTimer = null;
			}
			try {
				dataConnection?.close?.();
			} catch (_err) {}
			try {
				driver?.destroy?.();
			} catch (_err) {}
			driver = null;
			try {
				ocr?.destroy?.();
			} catch (_err) {}
			ocr = null;

			progress.requesting.status = true;
			updateModal();

			console.log('Received peer connection call:', dc.metadata);
			dataConnection = dc;

			dc.on('error', err => {
				console.error('Admin data connection error:', err);
			});
			dc.on('close', () => {
				if (dataConnection === dc) {
					clearAll();
				}
			});

			// Buffer frames immediately so frame #1 arriving during async OCR init is never dropped
			let pendingImg = null;
			let drawFrame = null;

			dc.on('data', async data => {
				if (cleanedUp || dataConnection !== dc || !data?.img) return;

				if (!progress.waitingForFrame.status) {
					progress.waitingForFrame.status = true;
					updateModal();
					if (modalCloseTimer) {
						clearTimeout(modalCloseTimer);
					}
					modalCloseTimer = setTimeout(() => {
						modalCloseTimer = null;
						if (!cleanedUp && modal.open) {
							modal.close();
						}
					}, 1000);
				}

				if (!drawFrame) {
					pendingImg = data.img;
					return;
				}
				await drawFrame(data.img);
			});

			const { config, video } = dc.metadata;

			// Force show the capture UI in the remote calibration dialog
			config.show_capture_ui = true;
			config.save = function (name) {
				saveConfig(name);
			};

			const createdOcr = await createOCRInstance(config);
			if (cleanedUp || dataConnection !== dc) {
				createdOcr?.destroy?.();
				return;
			}
			ocr = createdOcr;

			calibration.setOCR(ocr);

			const srcCanvas = document.createElement('canvas');
			srcCanvas.width = video.width;
			srcCanvas.height = video.height;

			const srcCtx = srcCanvas.getContext('2d');

			drawFrame = async imgData => {
				try {
					const blob = new Blob([imgData]);
					const bitmap = await createImageBitmap(blob);
					try {
						if (!cleanedUp && dataConnection === dc) {
							srcCtx.drawImage(bitmap, 0, 0);
						}
					} finally {
						bitmap.close?.();
					}
				} catch (err) {
					console.error('Remote calibration frame decode failed:', err);
				}
			};

			if (pendingImg) {
				await drawFrame(pendingImg);
			}

			const stream = srcCanvas.captureStream(10);

			driver = new CaptureDriver(config, stream);
			driver.addPlayer({
				processFrame(frame) {
					ocr?.processVideoFrame(frame);
				},
			});
		});

		peer.on('open', _id => {
			if (cleanedUp) return;

			console.log(
				`Connected via peerjs, requesting remoteCalibration on player ${playerIdx}`
			);

			progress.connecting.status = true;
			updateModal();

			requestRemoteCalibration(playerIdx, peerid);
		});
	});

	overlay.src = '/remote_calibration';
	document.body.appendChild(overlay);
}
