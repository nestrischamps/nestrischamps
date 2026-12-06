import { NtcComponent } from './NtcComponent.js';

import QueryString from '/js/QueryString.js';
import {
	loadStoredTetrisRom,
	saveStoredTetrisRom,
	clearStoredTetrisRom,
	fetchAndApplyBpsPatch,
	pickRomFile,
} from '/js/NesRom.js';
import speak from '/views/tts.js';

import './settings.js';
import './calibration.js';
import './results.js';
import './roomview.js';

import { getSerialPort } from '../EDClient.js';
import {
	ED2NTC_PATCH_URL,
	ED2NTC_ROM_FILENAME,
	deployRomToEverDrive,
} from '../EDDeploy.js';
import { html } from '../StringUtils.js';
import { sleep } from '../timer.js';

const MARKUP = html`
	<div id="capture" class="container is-fluid mt-5">
		<div
			id="serial_port_notice"
			class="notification is-warning is-light is-hidden"
		>
			<div
				class="is-flex is-align-items-center is-justify-content-space-between"
			>
				<span id="serial_port_message"></span>
				<button
					type="button"
					id="select_serial_port"
					class="button is-primary is-small ml-3"
				>
					Select Port
				</button>
			</div>
		</div>
		<div id="ed_menu_notice" class="notification is-info is-light is-hidden">
			<div
				class="is-flex is-align-items-center is-justify-content-space-between"
			>
				<span id="ed_menu_message"></span>
				<button
					type="button"
					id="ed_launch_rom"
					class="button is-primary is-small ml-3"
				>
					Launch ${ED2NTC_ROM_FILENAME}
				</button>
			</div>
		</div>
		<div
			id="tabs"
			class="tabs is-toggle is-toggle-rounded is-fullwidth is-medium"
		>
			<ul>
				<li data-target="settings" class="is-active">
					<a>
						<span>Settings</span>
					</a>
				</li>
				<li data-target="results">
					<a>
						<span>Data</span>
					</a>
				</li>
				<li data-target="calibration">
					<a>
						<span>Calibration</span>
					</a>
				</li>
				<li data-target="room">
					<a>
						<span>Room View</span>
					</a>
				</li>
			</ul>
		</div>
	</div>
	<div id="content" class="container is-fluid">
		<ntc-settings id="settings" class="tab-item is-hidden"></ntc-settings>
		<ntc-results id="results" class="tab-item is-hidden"></ntc-results>
		<ntc-calibration
			id="calibration"
			class="tab-item is-hidden"
		></ntc-calibration>
		<ntc-roomview id="room" class="tab-item is-hidden"></ntc-roomview>
	</div>
`;

function formatErrorMessage(err) {
	const raw = String(err?.message || err || 'Unknown error');
	return raw.endsWith('.') ? raw : `${raw}.`;
}

export class NTC_Producer_Capture extends NtcComponent {
	#domrefs;
	#driver;
	#player;
	#is_match_room;
	#launchingEverdrive = false;
	#everdriveLaunchError = false;

	constructor() {
		super();

		this.shadow.innerHTML = MARKUP;

		this.#domrefs = {
			serial_port_notice: this.shadow.getElementById('serial_port_notice'),
			serial_port_message: this.shadow.getElementById('serial_port_message'),
			select_serial_port: this.shadow.getElementById('select_serial_port'),
			ed_menu_notice: this.shadow.getElementById('ed_menu_notice'),
			ed_menu_message: this.shadow.getElementById('ed_menu_message'),
			ed_launch_rom: this.shadow.getElementById('ed_launch_rom'),
			tabs: this.shadow.querySelectorAll('#tabs li'),
			content: this.shadow.getElementById('content'),
			tabContents: this.shadow.querySelectorAll('#content .tab-item'),
			settings: this.shadow.getElementById('settings'),
			results: this.shadow.getElementById('results'),
			calibration: this.shadow.getElementById('calibration'),
			room: this.shadow.getElementById('room'),
		};

		this.#is_match_room = /^\/room\/u\//.test(new URL(location).pathname);

		this.#domrefs.select_serial_port.addEventListener('click', async () => {
			if (await this.#driver?.requestPortAndStart?.()) {
				this.#domrefs.serial_port_notice.classList.add('is-hidden');
			}
		});
		this.#domrefs.ed_launch_rom.addEventListener(
			'click',
			this.#handleEverdriveLaunch
		);

		this.#initTabControls();
	}

	#initTabControls() {
		const { tabs, tabContents, room } = this.#domrefs;

		if (!this.#is_match_room) {
			[...tabs].find(tab => tab.dataset.target === 'room').remove();
			room.remove();
		}

		tabContents.forEach(box => box.classList.add('is-hidden'));

		tabs.forEach(tab => {
			tab.addEventListener('click', () => {
				this.showTab(tab.dataset.target);
			});
		});
	}

	// ⚠️ destructive -- removes the tab from the dom
	dropTab(id) {
		const { tabs, tabContents } = this.#domrefs;
		const tab = [...tabs].find(tab => tab.dataset.target === id);

		tab.remove();

		tabContents.forEach(box => {
			if (box.id === id) {
				box.remove();
			}
		});
	}

	showTab(id) {
		const { tabs, tabContents } = this.#domrefs;
		const tab = [...tabs].find(tab => tab.dataset.target === id);

		tabs.forEach(tab => tab.classList.remove('is-active'));
		tab.classList.add('is-active');

		tabContents.forEach(box => {
			box.classList[box.id === id ? 'remove' : 'add']('is-hidden');
		});
	}

	async setDriver(driver) {
		this.#driver = driver;
		this.#domrefs.results.setDriver(driver);

		driver.addEventListener('port_needed', ({ detail }) => {
			const deviceName = detail?.profile?.device || 'serial device';
			this.#domrefs.serial_port_message.textContent = `Permission required to connect to ${deviceName}.`;
			this.#domrefs.serial_port_notice.classList.remove('is-hidden');
			if (!this.#launchingEverdrive) {
				this.#domrefs.ed_launch_rom.disabled = false;
			}
		});

		driver.addEventListener('menu_detected', () => {
			if (this.#launchingEverdrive) return;
			if (!this.#everdriveLaunchError) {
				this.#domrefs.ed_menu_message.textContent = `EverDrive N8 Pro is on the main menu. Launch ${ED2NTC_ROM_FILENAME} over USB?`;
			}
			this.#domrefs.ed_launch_rom.disabled = false;
			this.#domrefs.ed_menu_notice.classList.remove('is-hidden');
		});

		driver.addEventListener('menu_left', () => {
			if (!this.#launchingEverdrive && !this.#everdriveLaunchError) {
				this.#domrefs.ed_menu_notice.classList.add('is-hidden');
			}
		});

		driver.addEventListener('frame', () => {
			this.#everdriveLaunchError = false;
			this.#domrefs.serial_port_notice.classList.add('is-hidden');
			if (!this.#launchingEverdrive) {
				this.#domrefs.ed_menu_notice.classList.add('is-hidden');
				this.#domrefs.ed_launch_rom.disabled = false;
			}
		});
	}

	#handleEverdriveLaunch = async () => {
		if (this.#launchingEverdrive) return;
		this.#launchingEverdrive = true;
		this.#everdriveLaunchError = false;

		const { ed_menu_notice, ed_menu_message, ed_launch_rom } = this.#domrefs;
		ed_launch_rom.disabled = true;

		let shouldRestartDriver = false;
		try {
			// Acquire port before async file picking/fetching so transient user activation is preserved
			let port =
				this.#driver?.everdrive?.port ??
				(await getSerialPort('everdrive', { allowPrompt: false }));
			if (!port) {
				port = await getSerialPort('everdrive', { allowPrompt: true });
			}
			if (!port) {
				this.#everdriveLaunchError = true;
				ed_menu_message.textContent =
					'EverDrive serial port was not selected. Try again.';
				ed_launch_rom.disabled = false;
				return;
			}

			let romBytes = loadStoredTetrisRom();
			const hadStoredRom = Boolean(romBytes);
			if (!romBytes) {
				ed_menu_message.textContent =
					'Select your clean NTSC NES Tetris (U) [!].nes ROM...';
				let picked;
				try {
					picked = await pickRomFile();
				} catch (err) {
					this.#everdriveLaunchError = true;
					ed_menu_message.textContent = `Could not open ROM file: ${formatErrorMessage(err)} Try again.`;
					ed_launch_rom.disabled = false;
					return;
				}
				if (!picked) {
					ed_menu_message.textContent = `EverDrive N8 Pro is on the main menu. Launch ${ED2NTC_ROM_FILENAME} over USB?`;
					ed_launch_rom.disabled = false;
					return;
				}
				romBytes = picked.bytes;
			}

			let patchedBytes;
			try {
				ed_menu_message.textContent = `Patching ${ED2NTC_ROM_FILENAME}...`;
				patchedBytes = await fetchAndApplyBpsPatch(romBytes, ED2NTC_PATCH_URL);
				if (!hadStoredRom) {
					saveStoredTetrisRom(romBytes);
				}
			} catch (err) {
				if (err.code === 'CRC_MISMATCH' && hadStoredRom) {
					clearStoredTetrisRom();
				}
				this.#everdriveLaunchError = true;
				ed_menu_message.textContent = `${formatErrorMessage(err)} Try again.`;
				ed_launch_rom.disabled = false;
				return;
			}

			ed_menu_message.textContent = 'Pausing capture to deploy ROM...';
			shouldRestartDriver = Boolean(this.#driver);
			await this.#driver?.stop?.();

			const result = await deployRomToEverDrive(port, patchedBytes, {
				onProgress: progress => {
					if (progress.stage === 'uploading') {
						const pct = progress.total
							? Math.round((progress.written / progress.total) * 100)
							: 0;
						ed_menu_message.textContent = `Uploading ${ED2NTC_ROM_FILENAME} to SD card... ${pct}%`;
					} else if (progress.stage === 'installing') {
						ed_menu_message.textContent = 'Installing ROM on EverDrive...';
					} else if (progress.stage === 'starting') {
						ed_menu_message.textContent = 'Starting ROM on console...';
					}
				},
			});

			if (result.status === 'launched') {
				ed_menu_message.textContent = 'ROM launched! Starting capture...';
				await sleep(300);
				ed_launch_rom.disabled = false;
			} else if (
				result.status === 'running_v5_slice' ||
				result.status === 'running_v1'
			) {
				ed_menu_notice.classList.add('is-hidden');
				ed_launch_rom.disabled = false;
			} else if (result.status === 'not_in_menu') {
				this.#everdriveLaunchError = true;
				ed_menu_message.textContent =
					result.firmwareGen === 'gen1'
						? 'USB launch requires EverDrive OS 25.x+. Please launch the ROM manually on your EverDrive.'
						: 'Could not detect the EverDrive main menu. Return to the main menu on your console and try again.';
				ed_launch_rom.disabled = false;
			} else {
				this.#everdriveLaunchError = true;
				ed_menu_message.textContent =
					'Could not verify EverDrive port. Try again.';
				ed_launch_rom.disabled = false;
			}
		} catch (err) {
			this.#everdriveLaunchError = true;
			ed_menu_message.textContent = `Launch failed: ${formatErrorMessage(err)} Try again.`;
			ed_launch_rom.disabled = false;
		} finally {
			this.#launchingEverdrive = false;
			if (shouldRestartDriver) {
				this.#driver?.init?.();
			}
		}
	};

	async setPlayer(player) {
		this.#player = player;

		this.#domrefs.settings.setPlayer(player);

		player.addEventListener('make_player', ({ detail }) => {
			this.#domrefs.room.loadRoomView(detail.view_meta);
		});

		if (QueryString.get('tts') === '1') {
			player.addEventListener('chat_message', ({ detail: msg }) => {
				msg && speak(msg);
			});
		}

		this.#domrefs.calibration.setPlayer(player);

		if (this.#player.ocrPromise) {
			player.addEventListener('remote_config_update', ({ detail: config }) => {
				this.#domrefs.calibration.handleRemoteConfigUpdate(config);
			});

			const ocr = await this.#player.ocrPromise;
			this.#domrefs.calibration.setOCR(ocr);

			ocr.addEventListener('frame', () => {
				this.#domrefs.results.showPerfData();
			});
		} else {
			player.gameTracker.addEventListener('frame', () => {
				this.#domrefs.results.showPerfData();
			});
		}

		const gameTracker = this.#player.gameTracker;
		this.#domrefs.results.setGameTracker(gameTracker);

		this.#domrefs.room.setReadyHandler(this.#player.sendReady);
	}
}

customElements.define('ntc-capture', NTC_Producer_Capture);
