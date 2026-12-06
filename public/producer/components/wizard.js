import BinaryFrame from '/js/BinaryFrame.js';
import {
	loadStoredTetrisRom,
	saveStoredTetrisRom,
	clearStoredTetrisRom,
	fetchAndApplyBpsPatch,
	pickRomFile,
	downloadBytesAsFile,
} from '/js/NesRom.js';
import { html } from '../StringUtils.js';
import {
	getConnectedDevices,
	playVideoFromDevice,
	playVideoFromScreenCap,
	getStreamSettings,
} from '../MediaUtils.js';
import { NtcComponent } from './NtcComponent.js';
import {
	CONFIGS,
	REFERENCE_SIZE,
	REFERENCE_LOCATIONS,
	RETRON_HD_CONFIG,
} from '../constants.js';
import loadPalettes from '../palettes.js';
import { getFieldCoordinates, getCaptureCoordinates } from '../calibration.js';
import {
	SERIAL_DEVICE_PROFILES,
	getSerialPort,
	isSerialDeviceId,
} from '../EDClient.js';
import {
	ED2NTC_PATCH_URL,
	ED2NTC_ROM_FILENAME,
	deployRomToEverDrive,
} from '../EDDeploy.js';
import {
	saveConfig,
	saveMultiviewerConfig,
	getDefaultOcrConfig,
} from '../ConfigUtils.js';
import { sleep } from '../timer.js';

function css_size(css_pixel_width) {
	return parseFloat(css_pixel_width.replace(/px$/, ''));
}

const MARKUP = html`
	<div id="wizard" class="container" class="is-max-widescreen">
		<fieldset id="step1">
			<legend>Capture Mode</legend>
			<div class="block">
				<p>Chose a capture method:</p>
			</div>
			<div class="block">
				<button id="single" class="button is-light">
					Single Player Capture
				</button>
			</div>
			<div class="block">
				<button id="multiviewer2x2" class="button is-light">
					2x2 Multiviewer
				</button>
			</div>
			<div class="block">
				<button id="multiviewer3x2" class="button is-light">
					3x2 Multiviewer
				</button>
			</div>
			<div class="block">
				<button id="multiviewer4x2" class="button is-light">
					4x2 Multiviewer
				</button>
			</div>
		</fieldset>
		<fieldset id="step2" class="is-hidden">
			<legend>Wizard</legend>

			<div
				id="multiviewer_notice"
				class="notification is-info is-light is-hidden mb-4"
			>
				Looking for multiviewer capture mode?
				<a id="multiviewer_href" href="#">Click here</a>.
			</div>

			<div class="field is-horizontal">
				<div class="field-label is-normal is-large-label">
					<label class="label" for="device">Capture Method / Device</label>
				</div>

				<div class="field-body">
					<div class="field is-narrow">
						<div class="control">
							<div class="select is-fullwidth">
								<select id="device"></select>
							</div>
						</div>
						<p class="help mode single">
							Using an EverDrive N8 Pro or GymP2?
							<a id="ed_info_link" href="#">View setup guide &amp; BPS patch</a
							>.
						</p>
					</div>
				</div>
			</div>

			<div id="everdrive_setup" class="box is-hidden">
				<h4 class="title is-5 mb-3">EverDrive N8 Pro Setup</h4>

				<div class="mb-4">
					<p class="has-text-weight-semibold mb-1">
						1. Prepare Patched ROM (${ED2NTC_ROM_FILENAME})
					</p>
					<p id="ed_rom_status" class="help mb-2"></p>
					<div class="buttons">
						<button
							type="button"
							id="ed_select_rom"
							class="button is-info is-light is-small"
						>
							Upload Vanilla Tetris ROM (.nes)
						</button>
						<button
							type="button"
							id="ed_download_rom"
							class="button is-light is-small is-hidden"
						>
							Download ${ED2NTC_ROM_FILENAME}
						</button>
						<button
							type="button"
							id="ed_change_rom"
							class="button is-light is-small is-hidden"
						>
							Change ROM
						</button>
					</div>
				</div>

				<div>
					<p class="has-text-weight-semibold mb-1">
						2. Connect &amp; Launch on EverDrive N8 Pro
					</p>
					<p class="help mb-2">
						Plug in your EverDrive N8 Pro via USB and keep it on the EverDrive
						main menu (OS 25.x+ for USB launch).
					</p>
					<div
						id="ed_deploy_status"
						class="notification is-light is-hidden mb-3 py-2 px-3"
					>
						<p id="ed_deploy_status_text"></p>
						<div id="ed_running_actions" class="buttons mt-2 is-hidden">
							<button
								type="button"
								id="ed_capture_immediately"
								class="button is-primary is-small"
							>
								Capture immediately
							</button>
							<button
								type="button"
								id="ed_show_upgrade_help"
								class="button is-light is-small"
							>
								I wanted to upgrade - show me how
							</button>
						</div>
						<div
							id="ed_upgrade_instructions"
							class="content is-small mt-2 is-hidden"
						>
							<p class="mb-1">
								NES/Famicom consoles cannot be reset back to the EverDrive menu
								over USB while a game is running.
							</p>
							<ol class="mt-0 mb-0">
								<li>
									Exit to the EverDrive N8 Pro main menu on your console (Reset
									button, power-cycle, or EverDrive in-game menu).
								</li>
								<li>
									Click <strong>Connect, Push ROM &amp; Start Capture</strong>
									again to upload and launch ${ED2NTC_ROM_FILENAME}.
								</li>
							</ol>
						</div>
					</div>
					<div class="buttons">
						<button
							type="button"
							id="ed_push_launch"
							class="button is-primary"
							disabled
						>
							Connect, Push ROM &amp; Start Capture
						</button>
					</div>
				</div>
			</div>

			<div id="rom_field" class="field is-horizontal">
				<div class="field-label is-normal is-large-label">
					<label class="label" for="rom">Field Preset</label>
				</div>

				<div class="field-body">
					<div class="field is-narrow">
						<div class="control">
							<div class="select is-fullwidth">
								<select id="rom">
									<option value="">-</option>
									<optgroup label="ROM presets (require click-in-field below)">
										<option
											value="classic"
											title="Minimal + Colors and Piece stats"
										>
											Classic
										</option>
										<option value="das_trainer" title="Minimal + DAS stats">
											Das Trainer
										</option>
										<option
											value="minimal"
											title="Capture score, level, lines, preview and field"
										>
											Minimal
										</option>
									</optgroup>
									<optgroup
										label="Retron1HD HDMI presets (starts capture immediately)"
									>
										<option
											value="retron1hd_hdmi_169_classic"
											title="Capture from a Retron1HD with 16:9 aspect ratio"
										>
											Retron HDMI 16:9 (classic)
										</option>
										<option
											value="retron1hd_hdmi_43_classic"
											title="Capture from a Retron1HD with 4:3 aspect ratio"
										>
											Retron HDMI 4:3 (classic)
										</option>
										<option
											value="retron1hd_hdmi_169_minimal"
											title="Capture from a Retron1HD with 16:9 aspect ratio"
										>
											Retron HDMI 16:9 (minimal)
										</option>
										<option
											value="retron1hd_hdmi_43_minimal"
											title="Capture from a Retron1HD with 4:3 aspect ratio"
										>
											Retron HDMI 4:3 (minimal)
										</option>
									</optgroup>
								</select>
							</div>
						</div>
					</div>
				</div>
			</div>

			<div class="field is-horizontal is-hidden" id="color_matching">
				<div class="field-label is-normal is-large-label">
					<label class="label" for="palette">Color matching</label>
				</div>

				<div class="field-body">
					<div class="field is-narrow">
						<div class="control">
							<div class="select is-fullwidth">
								<select id="palette"></select>
							</div>
						</div>
					</div>
				</div>
			</div>

			<div id="instructions" class="content notification is-warning is-hidden">
				<h1 class="title is-4">Please read these next-steps instructions!</h1>
				<ol start="1">
					<li class="mode multiviewer">
						This multiviewer wizard assumes all captures are
						<strong>equivalent</strong>.
					</li>
					<li>
						With your selection above, your tetris capture should now be visible
						in the video element below.
					</li>
					<li class="mode single">Start a game <strong>at level 0</strong>.</li>
					<li class="mode single">
						Click somewhere <strong>BLACK</strong> in the Tetris field.
					</li>
					<li class="mode multiviewer">
						Have the player showing on the <strong>TOP-LEFT</strong> corner
						start a game <strong>at level 0</strong>.
					</li>
					<li class="mode multiviewer">
						For <strong>that player</strong>, click somewhere BLACK in the
						player's Tetris field.
					</li>
				</ol>
			</div>

			<div id="video_container" class="is-hidden">
				<div
					class="container is-flex is-justify-content-center is-align-items-center is-hidden"
				>
					<video id="video" autoplay playsinline></video>
				</div>
			</div>
		</fieldset>

		<dialog id="ed_info_dialog">
			<div class="box content">
				<h3 class="title is-4">Direct Memory Capture Setup</h3>
				<p>
					Direct capture requires a Chromium-based browser (Web Serial API) and
					one of the supported hardware setups below.
				</p>
				<h4 class="title is-5">EverDrive N8 Pro (USB)</h4>
				<ol>
					<li>
						Select
						<strong>EverDrive N8 Pro - Direct USB Capture</strong> in the device
						dropdown.
					</li>
					<li>
						Provide a clean NTSC NES Tetris ROM once — NestrisChamps patches it
						in-browser with
						<a href="${ED2NTC_PATCH_URL}" download
							>${ED2NTC_PATCH_URL.split('/').pop()}</a
						>
						(shared locally with the Web Emulator).
					</li>
					<li>
						Keep your EverDrive N8 Pro (OS 25.x+) on the main menu and click
						<strong>Connect, Push ROM &amp; Start Capture</strong> to upload and
						boot automatically (or download the patched <code>.nes</code> to
						copy to your SD card manually).
					</li>
				</ol>
				<h4 class="title is-5">GymP2 (USB or Bluetooth)</h4>
				<ol>
					<li>
						Flash the GymP2 TetrisGYM ROM and the GymP2 ESP32 dongle firmware.
					</li>
					<li>
						For <strong>USB</strong>, plug in the dongle and select
						<strong>GymP2 - Direct USB Capture</strong>. For
						<strong>Bluetooth</strong>, pair <strong>GymP2</strong> in your OS
						Bluetooth settings first, then select
						<strong>GymP2 - Bluetooth Capture</strong>.
					</li>
					<li>
						If you previously installed the GymP2 Chrome extension shim, disable
						or remove it before using native GymP2 capture.
					</li>
				</ol>
				<div class="has-text-right">
					<button type="button" id="ed_info_close" class="button is-primary">
						Close
					</button>
				</div>
			</div>
		</dialog>
	</div>
`;

const cssOverride = new CSSStyleSheet();
cssOverride.replaceSync(`
	:host {
		display: block
	}

	.field-label.is-large-label {
		min-width: 250px;
	}

	dialog#ed_info_dialog {
		margin: auto;
		border: none;
		border-radius: 6px;
		padding: 0;
		max-width: 560px;
		width: calc(100% - 2rem);
		background: transparent;
	}

	dialog#ed_info_dialog::backdrop {
		background: rgba(0, 0, 0, 0.5);
	}
`);

export class NTC_Producer_Wizard extends NtcComponent {
	#domrefs = null;
	#pending_calibration = false; // we store the ref of interests
	#mode = 'single'; // single or multiviewer
	#multiViewerGrid = '2x2';
	#patchedEverdriveRom = null;
	#deployingEverdrive = false;

	constructor() {
		super();

		this._bulmaSheets.then(() => {
			this.shadow.adoptedStyleSheets.push(cssOverride);
		});

		this.shadow.innerHTML = MARKUP;

		this.#domrefs = {
			step1: this.shadow.getElementById('step1'),
			step2: this.shadow.getElementById('step2'),
			single: this.shadow.getElementById('single'),
			multiviewer2x2: this.shadow.getElementById('multiviewer2x2'),
			multiviewer3x2: this.shadow.getElementById('multiviewer3x2'),
			multiviewer4x2: this.shadow.getElementById('multiviewer4x2'),
			device_selector: this.shadow.getElementById('device'),
			palette_selector: this.shadow.getElementById('palette'),
			rom_selector: this.shadow.getElementById('rom'),
			rom_field: this.shadow.getElementById('rom_field'),
			everdrive_setup: this.shadow.getElementById('everdrive_setup'),
			ed_rom_status: this.shadow.getElementById('ed_rom_status'),
			ed_select_rom: this.shadow.getElementById('ed_select_rom'),
			ed_download_rom: this.shadow.getElementById('ed_download_rom'),
			ed_change_rom: this.shadow.getElementById('ed_change_rom'),
			ed_deploy_status: this.shadow.getElementById('ed_deploy_status'),
			ed_deploy_status_text: this.shadow.getElementById(
				'ed_deploy_status_text'
			),
			ed_running_actions: this.shadow.getElementById('ed_running_actions'),
			ed_capture_immediately: this.shadow.getElementById(
				'ed_capture_immediately'
			),
			ed_show_upgrade_help: this.shadow.getElementById('ed_show_upgrade_help'),
			ed_upgrade_instructions: this.shadow.getElementById(
				'ed_upgrade_instructions'
			),
			ed_push_launch: this.shadow.getElementById('ed_push_launch'),
			color_matching: this.shadow.getElementById('color_matching'),
			instructions: this.shadow.getElementById('instructions'),
			video_container: this.shadow.getElementById('video_container'),
			video: this.shadow.getElementById('video'),
			multiviewer_notice: this.shadow.getElementById('multiviewer_notice'),
			multiviewer_href: this.shadow.getElementById('multiviewer_href'),
			ed_info_link: this.shadow.getElementById('ed_info_link'),
			ed_info_dialog: this.shadow.getElementById('ed_info_dialog'),
			ed_info_close: this.shadow.getElementById('ed_info_close'),
		};

		this.#domrefs.palette_selector.disabled = true;
		this.#domrefs.video.controls = false;
		this.#domrefs.video.style.cursor = 'crosshair';

		this.#domrefs.single.addEventListener('click', () => {
			this.#mode = 'single';
			this.#showStep2();
		});

		this.#domrefs.multiviewer2x2.addEventListener('click', () => {
			this.#mode = 'multiviewer';
			this.#multiViewerGrid = '2x2';
			this.#showStep2();
		});

		this.#domrefs.multiviewer3x2.addEventListener('click', () => {
			this.#mode = 'multiviewer';
			this.#multiViewerGrid = '3x2';
			this.#showStep2();
		});

		this.#domrefs.multiviewer4x2.addEventListener('click', () => {
			this.#mode = 'multiviewer';
			this.#multiViewerGrid = '4x2';
			this.#showStep2();
		});

		this.#domrefs.device_selector.addEventListener(
			'change',
			this.#deviceSelectorChange
		);
		this.#domrefs.rom_selector.addEventListener(
			'change',
			this.#romSelectorChange
		);
		this.#domrefs.video.addEventListener('click', this.#videoClick);

		this.#domrefs.ed_info_link.addEventListener('click', event => {
			event.preventDefault();
			this.#domrefs.ed_info_dialog.showModal();
		});
		this.#domrefs.ed_info_close.addEventListener('click', () => {
			this.#domrefs.ed_info_dialog.close();
		});
		this.#domrefs.ed_info_dialog.addEventListener('click', event => {
			if (event.target === this.#domrefs.ed_info_dialog) {
				this.#domrefs.ed_info_dialog.close();
			}
		});

		this.#domrefs.ed_select_rom.addEventListener(
			'click',
			this.#handleSelectVanillaRom
		);
		this.#domrefs.ed_change_rom.addEventListener(
			'click',
			this.#handleSelectVanillaRom
		);
		this.#domrefs.ed_download_rom.addEventListener('click', () => {
			if (this.#patchedEverdriveRom) {
				downloadBytesAsFile(this.#patchedEverdriveRom, ED2NTC_ROM_FILENAME);
			}
		});
		this.#domrefs.ed_push_launch.addEventListener(
			'click',
			this.#handleEverdrivePushAndLaunch
		);
		this.#domrefs.ed_capture_immediately.addEventListener('click', () => {
			this.#saveAndDispatchEverdriveConfig();
		});
		this.#domrefs.ed_show_upgrade_help.addEventListener('click', () => {
			this.#domrefs.ed_upgrade_instructions.classList.remove('is-hidden');
		});

		this.#updatePaletteList();

		// we only show 4xMultiviewer when in a match room
		const is_match_room = new URL(location).pathname.startsWith('/room/u/');

		if (!is_match_room) {
			this.#domrefs.single.click(); // simulate selection of single player mode to move on

			fetch('/api/is_public_server')
				.then(res => res.json())
				.then(({ is_public_server, login }) => {
					if (!is_public_server && login) {
						this.#domrefs.multiviewer_href.href = `/room/u/${encodeURIComponent(login)}/producer${location.search}`;
						this.#domrefs.multiviewer_notice.classList.remove('is-hidden');
					}
				})
				.catch(err => {
					console.error('Failed to check server status', err);
				});
		} else {
			// In a match room, we need to check if we are on a public server
			// Public servers do not support multiviewer mode, since they lack local player secrets
			this.#domrefs.step1.classList.add('is-hidden'); // Hide temporarily to avoid flicker

			fetch('/api/is_public_server')
				.then(res => res.json())
				.then(({ is_public_server }) => {
					if (is_public_server) {
						this.#domrefs.single.click();
					} else {
						this.#domrefs.step1.classList.remove('is-hidden');
					}
				})
				.catch(err => {
					console.error('Failed to check public server status', err);
					this.#domrefs.step1.classList.remove('is-hidden');
				});
		}
	}

	#showStep2() {
		const { step1, step2 } = this.#domrefs;
		step1.classList.add('is-hidden');
		step2.classList.remove('is-hidden');

		step2.querySelector('legend').textContent = `Wizard - ${
			this.#mode === 'single' ? 'Single Player' : 'Multiviewer'
		}`;

		[...step2.querySelectorAll(`.mode.${this.#mode}`)].forEach(elmt =>
			elmt.classList.remove('is-hidden')
		);
		[...step2.querySelectorAll(`.mode:not(.${this.#mode})`)].forEach(elmt =>
			elmt.classList.add('is-hidden')
		);

		// depending on the chosen mode, we may need to hide some device entries
		this.resetDevices();
	}

	async #updatePaletteList() {
		const { palette_selector } = this.#domrefs;

		const palettes = await loadPalettes();

		console.log({ palettes });

		palette_selector.replaceChildren(
			...[
				{
					label: 'Read from frame',
					value: '',
				},
				...Object.keys(palettes).map(value => ({
					label: `${value} palette`,
					value,
				})),
			].map(option => {
				const palette_option = document.createElement('option');
				palette_option.text = option.label;
				palette_option.value = option.value;

				return palette_option;
			})
		);
	}

	#deviceSelectorChange = () => {
		const {
			device_selector,
			video_container,
			video,
			rom_field,
			everdrive_setup,
			color_matching,
			instructions,
		} = this.#domrefs;

		const device_id = device_selector.value;

		if (device_id === 'everdrive') {
			this.#stopVideo();
			rom_field.classList.add('is-hidden');
			color_matching.classList.add('is-hidden');
			instructions.classList.add('is-hidden');
			video_container.classList.add('is-hidden');
			everdrive_setup.classList.remove('is-hidden');
			this.#initEverdriveSetup();
			return;
		}

		everdrive_setup.classList.add('is-hidden');
		rom_field.classList.remove('is-hidden');

		if (isSerialDeviceId(device_id)) {
			this.#finalizeSerialConfig(device_id);
			return;
		} else {
			this.#stopVideo();

			if (device_id === 'window') {
				video.ntcType = 'screencap';
				playVideoFromScreenCap(video);
			} else if (device_id !== '') {
				video.ntcType = 'device';
				playVideoFromDevice(video, {
					device_id,
					mode: this.#mode,
					grid: this.#multiViewerGrid,
				});
			}
		}

		video_container.classList[
			isSerialDeviceId(device_id) && device_id !== '' ? 'add' : 'remove'
		]('is-hidden');
	};

	#romSelectorChange = async () => {
		const { rom_selector, palette_selector, color_matching } = this.#domrefs;

		const first_option = palette_selector.querySelector('option:first-child');

		function hideAndResetColorMatching() {
			color_matching.classList.add('is-hidden');
			palette_selector.disabled = true;
		}

		const palettes = await loadPalettes();

		palette_selector.value = palettes._saved ? '_saved' : '';

		if (rom_selector.value === '') {
			hideAndResetColorMatching();
		} else if (/^retron1hd_/.test(rom_selector.value)) {
			this.#finalizeRetron1HdConfig(rom_selector.value);
			return;
		} else {
			color_matching.classList.remove('is-hidden');
			palette_selector.disabled = false;

			if (rom_selector.value === 'classic') {
				// Allows all color matching options
				first_option.disabled = false;
				first_option.hidden = false;
			} else {
				first_option.disabled = true;
				first_option.hidden = true;

				const valid_palettes = Object.keys(palettes);

				if (palette_selector.value === '') {
					// read from frame is not allowed!
					palette_selector.value = valid_palettes[0]; // pick first palette as new default
				}

				// If there's a single valid palette, we hide the palette selector
				if (valid_palettes.length <= 1) {
					hideAndResetColorMatching();
				}
			}
		}

		this.#checkReadyToCalibrate();
	};

	#videoClick = async event => {
		const { video, device_selector, rom_selector, palette_selector } =
			this.#domrefs;

		event.preventDefault();

		device_selector.disabled = true;
		rom_selector.disabled = true;
		palette_selector.disabled = true;

		const video_styles = getComputedStyle(video);
		const ratioX = event.offsetX / css_size(video_styles.width);
		const ratioY = event.offsetY / css_size(video_styles.height);

		// click is only valid in top-left corner
		if (this.#mode === 'multiviewer') {
			if (this.#multiViewerGrid === '2x2') {
				if (ratioX > 1 / 2 || ratioY > 0.5) return;
			} else if (this.#multiViewerGrid === '3x2') {
				if (ratioX > 1 / 3 || ratioY > 0.5) return;
			} else if (this.#multiViewerGrid === '4x2') {
				if (ratioX > 1 / 4 || ratioY > 0.5) return;
			}
		}

		const floodStartPoint = [
			Math.round(video.videoWidth * ratioX),
			Math.round(video.videoHeight * ratioY),
		];

		const video_capture = document.createElement('canvas');

		video_capture.width = video.videoWidth;
		video_capture.height = video.videoHeight;

		const video_capture_ctx = video_capture.getContext('2d', { alpha: false });
		video_capture_ctx.imageSmoothingEnabled = false;

		if (video.ntcType === 'device') {
			video_capture_ctx.filter = 'brightness(1.45) contrast(1.65)';
		} else {
			video_capture_ctx.filter = 'contrast(1.5)';
		}

		video_capture_ctx.drawImage(video, 0, 0);

		await sleep(0); // wait one tick for everything to be drawn nicely... just in case

		const img_data = video_capture_ctx.getImageData(
			0,
			0,
			video.videoWidth,
			video.videoHeight
		);

		// Get field coordinates via flood-fill (includes borders on all sides)
		// Question: instead of targetting black, should we just take the selected color as reference?
		let field_w_borders_xywh;
		try {
			field_w_borders_xywh = getFieldCoordinates(
				img_data,
				floodStartPoint,
				[0, 0, 0], // targeting black
				42 // 42 is a very high tolerance, but this is to work around a "washed out colors" bug in chrome
			);
		} catch (err) {
			let message = `Unable to find field coordinates: ${err.message}`;

			if (err.cause) {
				if (err.cause.msg) delete err.cause.msg;
				message += `\n\n${JSON.stringify(err.cause)}`;
			}

			message += `\n\nTry again, or contact NesTrisChamps devs for assistance.`;

			alert(message);
			return;
		}

		console.log('field coordinates', field_w_borders_xywh);

		const reference_crop = REFERENCE_LOCATIONS.field_w_borders.crop;

		let [ox, oy, ow, oh] = getCaptureCoordinates(
			[REFERENCE_SIZE.w, REFERENCE_SIZE.h],
			[reference_crop.x, reference_crop.y, reference_crop.w, reference_crop.h],
			field_w_borders_xywh
		);

		if (ow <= 0 || oh <= 0) {
			console.log('Unable to match template');
			ox = 0;
			oy = 0;
			ow = video.videoWidth;
			oh = video.videoHeight;
		} else {
			console.log('Found offsets!');
		}

		console.log('Using offsets: ', ox, oy, ow, oh);

		this.#finalizeConfig({
			tetris_ui_in_video_xywh: [ox, oy, ow, oh],
		});
	};

	#checkReadyToCalibrate = () => {
		const { device_selector, rom_selector, instructions } = this.#domrefs;

		const all_ready = device_selector.value && rom_selector.value;

		this.#pending_calibration = !!all_ready;

		instructions.classList[this.#pending_calibration ? 'remove' : 'add'](
			'is-hidden'
		);
	};

	async resetDevices() {
		const devicesList = await getConnectedDevices('videoinput');
		this.#updateDeviceList(devicesList);
	}

	#finalizeConfig(...args) {
		try {
			const config = this.#getConfig(...args);

			// TODO guard this for cases where calibration is actually needed
			setTimeout(() => {
				alert(
					'Rough calibration has been completed 🎉!\n\nYou NEED to inspect and fine-tune all the fields (location and size) to make them pixel perfect!'
				);
			}, 100); // sad (and gross) delay

			this.#saveAndDispatchConfig(config);
		} catch (err) {
			alert(
				`Unexpected Error: ${err.message}. Please try again or contact NTC devs.`
			);

			const { device_selector, rom_selector, palette_selector } = this.#domrefs;

			device_selector.disabled = false;
			rom_selector.disabled = false;
			palette_selector.disabled = false;
		}
	}

	#finalizeRetron1HdConfig(retron1hd_rom_id) {
		// 1 parse the rom id
		const m = retron1hd_rom_id.match(
			/^retron1hd_hdmi_(?<aspect>169|43)_(?<rom_id>classic|minimal)$/
		);

		if (!m) {
			throw new Error('Unexpected Retron rom ID');
		}

		const { aspect, rom_id } = m.groups;

		const config = this.#getRetron1HdConfig(aspect, rom_id);

		this.#saveAndDispatchConfig(config);
	}

	#setEdRomStatus(message, toneClass = '') {
		const { ed_rom_status } = this.#domrefs;
		ed_rom_status.textContent = message;
		ed_rom_status.className = `help mb-2 ${toneClass}`.trim();
	}

	#setEdDeployStatus(
		message,
		toneClass = 'is-info',
		{ showRunningActions = false } = {}
	) {
		const {
			ed_deploy_status,
			ed_deploy_status_text,
			ed_running_actions,
			ed_upgrade_instructions,
		} = this.#domrefs;

		ed_upgrade_instructions.classList.add('is-hidden');
		ed_running_actions.classList[showRunningActions ? 'remove' : 'add'](
			'is-hidden'
		);

		if (!message) {
			ed_deploy_status_text.textContent = '';
			ed_deploy_status.classList.add('is-hidden');
			return;
		}
		ed_deploy_status_text.textContent = message;
		ed_deploy_status.className = `notification is-light mb-3 py-2 px-3 ${toneClass}`;
	}

	#updateEdRomButtons(ready) {
		const { ed_select_rom, ed_download_rom, ed_change_rom, ed_push_launch } =
			this.#domrefs;

		ed_select_rom.classList[ready ? 'add' : 'remove']('is-hidden');
		ed_download_rom.classList[ready ? 'remove' : 'add']('is-hidden');
		ed_change_rom.classList[ready ? 'remove' : 'add']('is-hidden');
		ed_push_launch.disabled = !ready || this.#deployingEverdrive;
	}

	async #initEverdriveSetup() {
		this.#setEdDeployStatus('');

		if (this.#patchedEverdriveRom) {
			this.#setEdRomStatus(
				`Ready: saved vanilla Tetris ROM patched live to ${ED2NTC_ROM_FILENAME}.`,
				'has-text-success'
			);
			this.#updateEdRomButtons(true);
			return;
		}

		const storedRom = loadStoredTetrisRom();
		if (!storedRom) {
			this.#setEdRomStatus(
				'Provide a clean NTSC NES Tetris (U) [!].nes ROM. It is saved in this browser, and used with your Everdrive and the Web emulator.'
			);
			this.#updateEdRomButtons(false);
			return;
		}

		this.#setEdRomStatus('Patching saved NES Tetris ROM...');
		this.#updateEdRomButtons(false);

		try {
			this.#patchedEverdriveRom = await fetchAndApplyBpsPatch(
				storedRom,
				ED2NTC_PATCH_URL
			);
			this.#setEdRomStatus(
				`Ready: saved vanilla Tetris ROM patched live to ${ED2NTC_ROM_FILENAME}.`,
				'has-text-success'
			);
			this.#updateEdRomButtons(true);
		} catch (err) {
			if (err.code === 'CRC_MISMATCH') {
				clearStoredTetrisRom();
				this.#setEdRomStatus(
					'Your saved Tetris ROM did not match the expected NTSC Tetris (U) [!] checksum and was cleared. Please upload a clean ROM.',
					'has-text-danger'
				);
			} else {
				this.#setEdRomStatus(
					`Unable to patch saved ROM: ${err.message}`,
					'has-text-danger'
				);
			}
			this.#patchedEverdriveRom = null;
			this.#updateEdRomButtons(false);
		}
	}

	#handleSelectVanillaRom = async () => {
		let picked;
		try {
			picked = await pickRomFile();
		} catch (err) {
			this.#setEdRomStatus(
				`Could not open ROM file: ${err.message}`,
				'has-text-danger'
			);
			return;
		}
		if (!picked) return;

		this.#setEdRomStatus(`Patching ${picked.name}...`);
		this.#updateEdRomButtons(false);

		try {
			const patched = await fetchAndApplyBpsPatch(
				picked.bytes,
				ED2NTC_PATCH_URL
			);
			saveStoredTetrisRom(picked.bytes);
			this.#patchedEverdriveRom = patched;
			this.#setEdRomStatus(
				`Ready: vanilla Tetris ROM (${picked.name}) saved in this browser and patched live to ${ED2NTC_ROM_FILENAME}.`,
				'has-text-success'
			);
			this.#updateEdRomButtons(true);
		} catch (err) {
			this.#patchedEverdriveRom = null;
			this.#updateEdRomButtons(false);
			this.#setEdRomStatus(
				err.code === 'CRC_MISMATCH'
					? err.message
					: `Patch failed: ${err.message}`,
				'has-text-danger'
			);
		}
	};

	#setEverdriveDeployBusy(busy) {
		this.#deployingEverdrive = busy;
		const {
			device_selector,
			ed_select_rom,
			ed_download_rom,
			ed_change_rom,
			ed_push_launch,
			ed_capture_immediately,
			ed_show_upgrade_help,
		} = this.#domrefs;

		device_selector.disabled = busy;
		ed_select_rom.disabled = busy;
		ed_download_rom.disabled = busy;
		ed_change_rom.disabled = busy;
		ed_capture_immediately.disabled = busy;
		ed_show_upgrade_help.disabled = busy;
		ed_push_launch.disabled = busy || !this.#patchedEverdriveRom;
	}

	#handleEverdrivePushAndLaunch = async () => {
		if (!this.#patchedEverdriveRom || this.#deployingEverdrive) return;

		this.#setEverdriveDeployBusy(true);
		let finalized = false;

		try {
			this.#setEdDeployStatus('Selecting EverDrive N8 Pro serial port...');
			let port;
			try {
				port = await getSerialPort('everdrive');
			} catch (err) {
				let msg = `Unexpected error requesting serial port: ${err.message}`;
				if (err.name === 'NotFoundError') {
					msg = 'EverDrive N8 Pro not found, or no serial port was selected.';
				} else if (err.name === 'SecurityError') {
					msg =
						'Security Error: Unable to access EverDrive N8 Pro via Web Serial API.';
				}
				this.#setEdDeployStatus(msg, 'is-danger');
				return;
			}

			this.#setEdDeployStatus('Connecting to EverDrive N8 Pro...');
			const result = await deployRomToEverDrive(
				port,
				this.#patchedEverdriveRom,
				{
					onProgress: progress => {
						if (progress.stage === 'uploading') {
							const pct = progress.total
								? Math.round((progress.written / progress.total) * 100)
								: 0;
							this.#setEdDeployStatus(
								`Uploading ${ED2NTC_ROM_FILENAME} to SD card... ${pct}%`
							);
						} else if (progress.stage === 'installing') {
							this.#setEdDeployStatus('Installing ROM on EverDrive...');
						} else if (progress.stage === 'starting') {
							this.#setEdDeployStatus('Starting ROM on console...');
						}
					},
				}
			);

			if (result.status === 'launched') {
				this.#setEdDeployStatus(
					'ROM launched! Starting capture...',
					'is-success'
				);
				await sleep(300);
				finalized = true;
				this.#saveAndDispatchEverdriveConfig();
			} else if (result.status === 'running_v5_slice') {
				this.#setEdDeployStatus(
					'Warning: Gym with ED2NTC capture is already running, please select your course of action.',
					'is-warning',
					{ showRunningActions: true }
				);
			} else if (result.status === 'running_v1') {
				this.#setEdDeployStatus(
					'Warning: Gym with older V1 ED2NTC capture is already running, please select your course of action.',
					'is-warning',
					{ showRunningActions: true }
				);
			} else if (result.status === 'not_in_menu') {
				if (result.firmwareGen === 'gen1') {
					this.#setEdDeployStatus(
						`USB auto-launch requires EverDrive OS 25.x+ (detected legacy firmware). Click "Download ${ED2NTC_ROM_FILENAME}" above, copy it to your SD card, start the ROM on your console, then click "Connect, Push ROM & Start Capture" again and choose "Capture immediately".`,
						'is-warning'
					);
				} else {
					this.#setEdDeployStatus(
						'Could not detect the EverDrive main menu or a running ED2NTC ROM. Please return to the EverDrive main menu on your console and try again.',
						'is-warning'
					);
				}
			} else {
				this.#setEdDeployStatus(
					'The selected port did not respond as an EverDrive N8 Pro. Check USB connection and console power.',
					'is-danger'
				);
			}
		} catch (err) {
			this.#setEdDeployStatus(
				`EverDrive deploy failed: ${err.message}`,
				'is-danger'
			);
		} finally {
			if (!finalized) {
				this.#setEverdriveDeployBusy(false);
			}
		}
	};

	#saveAndDispatchEverdriveConfig() {
		this.#saveAndDispatchConfig({
			device_id: 'everdrive',
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			save: function () {
				saveConfig(this);
			},
		});
	}

	async #finalizeSerialConfig(device_id) {
		const profile =
			SERIAL_DEVICE_PROFILES[device_id] ?? SERIAL_DEVICE_PROFILES.everdrive;

		try {
			// We get the serial port NOW (i.e. on handling a user gesture)
			// On very first interaction, that will prompt the user to agree to use serial
			// Not doing it now would mean not able to auto-start the capture later on, and in particular on refresh
			await getSerialPort(device_id);
		} catch (err) {
			let msg = `Unexpected error requesting serial port: ${err.message}`;

			if (err.name === 'NotFoundError') {
				msg = `${profile.device} not found, or user did not select a port when prompted`;
			} else if (err.name === 'SecurityError') {
				msg = `Security Error: Unable to access ${profile.device} via Web Serial API`;
			}

			console.error(msg);
			alert(msg);

			return;
		}

		this.#saveAndDispatchConfig({
			device_id,
			game_type: BinaryFrame.GAME_TYPE.CLASSIC,
			save: function () {
				saveConfig(this);
			},
		});
	}

	#saveAndDispatchConfig(config) {
		console.log({ config });

		config.save();

		// 1. Create a custom event to notify parent app
		const event = new CustomEvent('config-ready', {
			bubbles: true, // Allow event to bubble up
			composed: true, // Allow event to cross Shadow DOM boundary
			detail: {
				config,
				stream: this.#domrefs.video.srcObject,
			},
		});

		// 2. Dispatch the event from this custom element instance
		this.dispatchEvent(event);
	}

	#getConfig({ tetris_ui_in_video_xywh }) {
		const { device_selector, palette_selector, rom_selector } = this.#domrefs;
		const device_id = device_selector.value;

		if (!device_id) {
			throw new Error('No device selected');
		}

		const config = {
			device_id,
		};

		if (isSerialDeviceId(device_id)) {
			return config;
		}

		const rom_type = rom_selector.value;

		if (!rom_type) {
			throw new Error('No rom selected');
		}

		config.mode = this.#mode;

		const { video } = this.#domrefs;

		// OCR from video, we need to store capture settings in the config
		const settings = getStreamSettings(video.srcObject);

		config.cap_frame_rate = settings.frameRate;

		if (config.device_id != 'window') {
			config.cap_width = settings.width;
			config.cap_height = settings.height;
		}

		// below here we are in device or window capture
		const game_type = CONFIGS[rom_type].game_type;

		if (this.#mode === 'single') {
			Object.assign(config, getDefaultOcrConfig(), {
				game_type,
				palette: palette_selector.value,
				brightness: device_id === 'window' ? 1 : 1.75,
				tasks: this.#getTasks(rom_type, tetris_ui_in_video_xywh),
			});
		} else if (this.#mode === 'multiviewer') {
			config.players = this.#getMultiviewerOffsets().map(({ x, y }) => {
				const ui_xywh = [...tetris_ui_in_video_xywh];

				// add the offset to derive the placements in each of the 4 quadrants
				ui_xywh[0] += x;
				ui_xywh[1] += y;

				const playerConfig = Object.assign(getDefaultOcrConfig(), {
					game_type,
					palette: palette_selector.value,
					brightness: 1.05,
					contrast: 1.05,
					tasks: this.#getTasks(rom_type, ui_xywh),
				});

				delete playerConfig.use_worker_for_interval;
				delete playerConfig.save;

				return playerConfig;
			});
			config.save = function () {
				saveMultiviewerConfig(this);
			};
		}

		return config;
	}

	#getMultiviewerOffsets() {
		// typically called when input video is 1920x1080
		const { videoWidth, videoHeight } = this.#domrefs.video;

		if (this.#mode !== 'multiviewer') {
			throw new Error(`Invalid multiviewer mode: ${this.#mode}`);
		}

		if (this.#multiViewerGrid === '2x2') {
			return [
				{ x: 0, y: 0 },
				{ x: Math.floor(videoWidth / 2), y: 0 },
				{ x: 0, y: Math.floor(videoHeight / 2) },
				{
					x: Math.floor(videoWidth / 2),
					y: Math.floor(videoHeight / 2),
				},
			];
		} else if (this.#multiViewerGrid === '3x2') {
			return [
				{ x: 0, y: 0 },
				{ x: Math.floor((videoWidth * 1) / 3), y: 0 },
				{ x: Math.floor((videoWidth * 2) / 3), y: 0 },
				{ x: 0, y: Math.floor(videoHeight / 2) },
				{ x: Math.floor((videoWidth * 1) / 3), y: Math.floor(videoHeight / 2) },
				{ x: Math.floor((videoWidth * 2) / 3), y: Math.floor(videoHeight / 2) },
			];
		} else if (this.#multiViewerGrid === '4x2') {
			return [
				{ x: 0, y: 0 },
				{ x: Math.floor((videoWidth * 1) / 4), y: 0 },
				{ x: Math.floor((videoWidth * 2) / 4), y: 0 },
				{ x: Math.floor((videoWidth * 3) / 4), y: 0 },
				{ x: 0, y: Math.floor(videoHeight / 2) },
				{ x: Math.floor((videoWidth * 1) / 4), y: Math.floor(videoHeight / 2) },
				{ x: Math.floor((videoWidth * 2) / 4), y: Math.floor(videoHeight / 2) },
				{ x: Math.floor((videoWidth * 3) / 4), y: Math.floor(videoHeight / 2) },
			];
		}
	}

	#getRetron1HdConfig(aspect, rom_id) {
		const { video, device_selector } = this.#domrefs;
		const device_id = device_selector.value;

		if (!device_id) {
			throw new Error('No device selected');
		}

		if (!/^(classic|minimal)$/.test(rom_id)) {
			throw new Error(`Invalid retron rom ID: ${rom_id}`);
		}

		const config = {
			mode: this.#mode,
			device_id,
		};

		const retron_definitions = RETRON_HD_CONFIG[this.#mode][aspect];
		const game_type = BinaryFrame.GAME_TYPE[rom_id.toUpperCase()];
		const settings = getStreamSettings(video.srcObject);

		config.cap_frame_rate = settings.frameRate;
		config.cap_width = settings.width;
		config.cap_height = settings.height;

		if (this.#mode === 'single') {
			Object.assign(config, getDefaultOcrConfig(), {
				game_type,
				palette: rom_id === 'minimal' ? 'retron1hd' : '',
			});

			CONFIGS[rom_id].fields.forEach(name => {
				config.tasks[name] = Object.assign(
					{},
					REFERENCE_LOCATIONS[name], // all task parameters
					retron_definitions[name] // retron-specific crop values
				);
			});
		} else if (this.#mode === 'multiviewer') {
			config.players = this.#getMultiviewerOffsets().map(({ x, y }) => {
				const playerConfig = Object.assign(getDefaultOcrConfig(), {
					game_type,
					palette: rom_id === 'minimal' ? 'retron1hd' : '',
				});

				delete playerConfig.use_worker_for_interval;
				delete playerConfig.save;

				CONFIGS[rom_id].fields.forEach(name => {
					// 1. get the task definition from constants
					playerConfig.tasks[name] = Object.assign(
						{},
						REFERENCE_LOCATIONS[name], // all task parameters
						retron_definitions[name] // retron-specific task parameters
					);

					// 2. set up a player-specific crop (i.e. deep copy to avoid shared references!)
					playerConfig.tasks[name].crop = { ...playerConfig.tasks[name].crop };

					// 3. adjust crop capture offsets
					playerConfig.tasks[name].crop.x += x;
					playerConfig.tasks[name].crop.y += y;
				});

				return playerConfig;
			});

			config.save = function () {
				saveMultiviewerConfig(this);
			};
		}

		return config;
	}

	#getTasks(rom_type, tetris_ui_in_video_xywh) {
		const tasks = {};

		// compute all tasks crop details in relation to the video size
		const game_fields = CONFIGS[rom_type].fields;
		const [ox, oy, ow, oh] = tetris_ui_in_video_xywh;

		const xscale = ow / REFERENCE_SIZE.w;
		const yscale = oh / REFERENCE_SIZE.h;

		game_fields.forEach(name => {
			tasks[name] = JSON.parse(JSON.stringify(REFERENCE_LOCATIONS[name]));

			const crop = tasks[name].crop;

			console.log(name, 'crop before', crop);

			crop.x = Math.round(ox + crop.x * xscale);
			crop.y = Math.round(oy + crop.y * yscale);
			crop.w = Math.round(crop.w * xscale);
			crop.h = Math.round(crop.h * yscale);

			console.log(name, 'crop after', crop);
		});

		return tasks;
	}

	#updateDeviceList(devices) {
		console.log(Date.now(), 'updateDeviceList()');

		const { device_selector } = this.#domrefs;

		// Make sure we show devices with their IDs
		const mappedDevices = devices.map(camera => {
			const device = { label: camera.label, deviceId: camera.deviceId };

			// Drop the manufacturer:make identifier because it's (typically) not useful
			device.label = device.label.replace(
				/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/,
				''
			);

			// Add a short form for the device id
			if (camera.deviceId?.slice) {
				const id = camera.deviceId;
				const shortId = `${id.slice(0, 4)}..${id.slice(-4)}`;
				device.label += ` [${shortId}]`;
			}

			return device;
		});

		const default_devices = [
			{
				label: '-',
				deviceId: '',
			},
		];

		if (this.#mode == 'single') {
			default_devices.push({
				label: 'Window Capture',
				deviceId: 'window',
			});

			if ('serial' in navigator) {
				const serialDevices = Object.values(SERIAL_DEVICE_PROFILES).map(
					profile => ({
						label: profile.label,
						deviceId: profile.id,
					})
				);
				default_devices.splice(1, 0, ...serialDevices);
			} else {
				device_selector.after('(For EverDrive / GymP2 Capture, use Chrome)');
			}
		}

		device_selector.replaceChildren(
			...[...default_devices, ...mappedDevices].map(camera => {
				const camera_option = document.createElement('option');
				camera_option.text = camera.label;
				camera_option.value = camera.deviceId;

				// if (config && config.device_id === camera.deviceId) {
				// 	camera_option.selected = true;
				// }

				return camera_option;
			})
		);
	}

	connectedCallback() {
		this.resetDevices();
	}

	#stopVideo() {
		const { video } = this.#domrefs;

		if (video.srcObject) {
			// don't stop the video, so the stream can be used by the main page later
			// video.pause();
			// video.srcObject.getVideoTracks()[0].stop();
			video.srcObject = null;
		}
	}

	disconnectedCallback() {
		console.log('wizard.disconnectedCallback()');
		this.#stopVideo();
	}
}

customElements.define('ntc-wizard', NTC_Producer_Wizard);
