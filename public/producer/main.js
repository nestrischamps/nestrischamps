import './components/wizard.js';
import './components/capture.js';
import './components/multiview/index.js';

import QueryString from '/js/QueryString.js';

import { sleep, timer } from './timer.js';
import { hasConfig, loadConfig } from './ConfigUtils.js';

import { CaptureDriver } from './CaptureDriver.js';
import { OcrPlayer } from './OcrPlayer.js';
import EDClient, { isSerialDeviceId } from './EDClient.js'; // is the EDDriver!
import { EverdrivePlayer } from './EverdrivePlayer.js';

function initEverDriveCapture(config) {
	console.log('initEverDriveCapture', config.device_id);

	const capture = document.createElement('ntc-capture');
	document.body.prepend(capture);

	const edClient = new EDClient(config.frame_rate || 60, {
		deviceId: config.device_id,
		autoStart: false,
	});
	const player = new EverdrivePlayer(config, null, { edClient });

	edClient.addEventListener('frame', event => {
		player.processFrame(event.detail.data);
	});
	edClient.addEventListener('reset', () => {
		player.resetCaptureState();
	});

	capture.setDriver(edClient);
	capture.setPlayer(player);

	capture.dropTab('calibration');
	capture.showTab('results');

	edClient.init();
}

async function initMultiViewerCapture(config) {
	const capture = document.createElement('ntc-multiview');

	document.body.prepend(capture);

	const driver = new CaptureDriver(config);

	let playerNum = (value => {
		return /^([1-9]|[123]\d)$/.test(value) ? parseInt(value, 10) : 1;
	})(QueryString.get('first_player'));

	for (const playerConfig of config.players) {
		const player = new OcrPlayer(playerConfig, playerNum++);
		driver.addPlayer(player);
	}

	capture.setDriver(driver);
}

async function initOCRCapture(config, tabToOpen, stream) {
	console.log('initOCRCapture');

	console.log(config);

	const driver = new CaptureDriver(config, stream);
	const player = new OcrPlayer(config);

	driver.addPlayer(player);

	const capture = document.createElement('ntc-capture');
	capture.id = 'capture';
	capture.setDriver(driver);
	capture.setPlayer(player);
	capture.showTab(tabToOpen);

	document.body.prepend(capture);
}

async function initFromConfig(tabToOpen, stream = null) {
	const config = await loadConfig();

	if (isSerialDeviceId(config.device_id)) {
		initEverDriveCapture(config);
	} else if (config.mode === 'multiviewer') {
		initMultiViewerCapture(config);
	} else {
		initOCRCapture(config, tabToOpen, stream);
	}
}

(async function main() {
	console.log('main');

	// unfortunate bootstrap delay, but makes everything else simpler later on
	await timer.init();

	if (hasConfig()) {
		console.log('has config');
		initFromConfig('results');
	} else {
		const wizard = document.createElement('ntc-wizard');
		document.body.prepend(wizard);

		const {
			detail: { stream },
		} = await new Promise(resolve => {
			wizard.addEventListener('config-ready', resolve, { once: true });
		});

		await sleep(0);
		wizard.remove();
		await sleep(0);

		initFromConfig('calibration', stream);
	}
})();
