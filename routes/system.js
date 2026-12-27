import express from 'express';
import ScoreDAO from '../daos/ScoreDAO.js';
import { hasGameRecordedHook } from '../modules/Game.js';
import { importUsers } from '../modules/LocalUsers.js';
import config from '../modules/config.js';

const router = express.Router();

if (!config.get('server.is_public')) {
	router.get('/import-local-users', async (req, res) => {
		const data = await importUsers({
			allowBlankOverwrite: req.query.allow_blank === '1',
		});

		res.json(data);
	});

	function legacyQualGone(res) {
		res.status(410).json({
			error:
				'Legacy /system/qual routes are replaced by the Event Console at /events',
		});
	}

	// prep a route to set up the global qual mode, which will be used to record qual results
	// TODO: how to set add authentication to the endpoint
	router.get('/qual/:name/start', (req, res) => {
		if (hasGameRecordedHook()) return legacyQualGone(res);
		global.__ntc_event_name = req.params.name;
		res.sendStatus(200);
	});

	router.get('/qual/:name/stop', (req, res) => {
		if (hasGameRecordedHook()) return legacyQualGone(res);
		if (global.__ntc_event_name === req.params.name) {
			global.__ntc_event_name = '';
			delete global.__ntc_event_name;
			res.sendStatus(200);
		} else {
			res.status(404).json({ msg: `Event ${req.params.name} not started` });
		}
	});

	router.get('/qual/:name/results', async (req, res) => {
		if (hasGameRecordedHook()) return legacyQualGone(res);
		// TODO: implement 60s cache for the results
		const max_value = /^[1-9]\d+$/.test(req.query.max_value)
			? parseInt(req.query.max_value, 10)
			: 999999; // standard maxout

		res.json(await ScoreDAO.getQualResults(req.params.name, max_value));
	});
}

export default router;
