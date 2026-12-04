import { NtcComponent } from './NtcComponent.js';

import QueryString from '/js/QueryString.js';
import speak from '/views/tts.js';

import './settings.js';
import './calibration.js';
import './results.js';
import './roomview.js';

import { html } from '../StringUtils.js';

const MARKUP = html`
	<div id="capture" class="container is-fluid mt-5">
		<div
			id="serial_port_notice"
			class="notification is-warning is-light is-hidden is-flex is-align-items-center is-justify-content-space-between"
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

export class NTC_Producer_Capture extends NtcComponent {
	#domrefs;
	#driver;
	#player;
	#is_match_room;

	constructor() {
		super();

		this.shadow.innerHTML = MARKUP;

		this.#domrefs = {
			serial_port_notice: this.shadow.getElementById('serial_port_notice'),
			serial_port_message: this.shadow.getElementById('serial_port_message'),
			select_serial_port: this.shadow.getElementById('select_serial_port'),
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
		});

		driver.addEventListener('frame', () => {
			this.#domrefs.serial_port_notice.classList.add('is-hidden');
		});
	}

	async setPlayer(player) {
		this.#player = player;

		this.#domrefs.settings.setPlayer(player);

		player.addEventListener('make_player', ({ detail }) => {
			this.#domrefs.room.loadRoomView(detail.view_meta);
		});

		player.addEventListener('restart_ocr', () => {
			if (this.#player.gameTracker) {
				this.#player.gameTracker.dumpGame();
			}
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
