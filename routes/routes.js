import path from 'path';
import express from 'express';

import middlewares from '../modules/middlewares.js';
import { countries } from '../modules/countries.js';
import layouts from '../modules/layouts.js';
import UserDAO from '../daos/UserDAO.js';
import ScoreDAO from '../daos/ScoreDAO.js';
import config from '../modules/config.js';

const router = express.Router({ caseSensitive: true });

router.get('/debug/session', (req, res) => {
	res.send(JSON.stringify(req.session));
});

router.get('/', (req, res) => {
	res.render('intro');
});

router.get('/privacy', (req, res) => {
	res.render('privacy');
});

router.get('/terms', (req, res) => {
	res.render('terms');
});

let assignableUsersResolver = null;
let profileCardPBResolver = null;

export function setAssignableUsersResolver(fn) {
	assignableUsersResolver = typeof fn === 'function' ? fn : null;
}

export function setProfileCardPBResolver(fn) {
	profileCardPBResolver = typeof fn === 'function' ? fn : null;
}

router.get(
	'/room/admin',
	middlewares.assertSession,
	middlewares.checkToken,
	async (req, res) => {
		const isPublic = config.get('server.is_public');
		const data = { countries, is_public: isPublic };

		if (isPublic) {
			data.users = null;
		} else {
			data.users = assignableUsersResolver
				? await assignableUsersResolver()
				: await UserDAO.getAssignableUsers();

			// Drop seed prefix (if any) - seed does not matter in admin view
			// Being able to search players by name is much more important!
			data.users.forEach(
				u => (u.display_name = u.display_name?.replace(/^\d+\.\s+/, '') || '')
			);
			data.users.sort((u1, u2) => {
				return u1.display_name.toLowerCase() < u2.display_name.toLowerCase()
					? -1
					: 1;
			});
		}

		res.render('admin', data);
	}
);

/*
router.get(
	'/room/u/:login/admin',
	middlewares.assertSession,
	middlewares.checkToken,
	async (req, res) => {
		const target_user = await UserDAO.getUserByLogin(req.params.login);

		if (!target_user) {
			res.status(404).send('Target User Not found');
			return;
		}

		res.render('admin', { countries });
	}
);
/**/

router.get(/^\/remote_calibration/, (req, res) => {
	res.sendFile(
		path.join(path.resolve(), `public/producer/remote_calibration.html`)
	);
});

router.get(
	/^\/room\/(producer1?|emu)/,
	middlewares.assertSession,
	middlewares.checkToken,
	(req, res) => {
		console.log('/room/producer');
		const tplPath = /producer/.test(req.path)
			? '/producer/index.html'
			: '/emu/index.html';

		res.sendFile(path.join(path.resolve(), `public${tplPath}`));
	}
);

// access producer by url secret
// is this route needed? websocket yes, but producer page?
router.get(
	/^\/room\/u\/([^/]+)\/(producer1?|emu)\/([a-zA-Z0-9-]+)/,
	async (req, res) => {
		const host_user = await UserDAO.getUserByLogin(req.params[0]);

		if (!host_user) {
			res.status(404).send('Target User Not found');
			return;
		}

		const player = await UserDAO.getUserBySecret(req.params[2]);

		if (!player) {
			res.status(400).send('Player Not found');
			return;
		}

		const tplPath = /producer/.test(req.path)
			? '/producer/index.html'
			: '/emu/index.html';

		console.log([req.path, tplPath]);

		res.sendFile(path.join(path.resolve(), `public${tplPath}`));
	}
);

router.get(
	/^\/room\/u\/([^/]+)\/(producer1?|emu)/,
	middlewares.assertSession,
	middlewares.checkToken,
	async (req, res) => {
		const target_user = await UserDAO.getUserByLogin(req.params[0]);

		if (!target_user) {
			res.status(404).send('Target User Not found');
			return;
		}

		const tplPath = /producer/.test(req.path)
			? '/producer/index.html'
			: '/emu/index.html';

		res.sendFile(path.join(path.resolve(), `public${tplPath}`));
	}
);

router.get(
	'/room/u/:login/view/:layout',
	middlewares.assertSession,
	middlewares.checkToken,
	async (req, res) => {
		const target_user = await UserDAO.getUserByLogin(req.params.login);

		if (!target_user) {
			res.status(404).send('Target User Not found');
			return;
		}

		const layout = layouts[req.params.layout];

		if (!layout) {
			res.status(404).send('Layout Not found');
			return;
		}

		res.sendFile(
			path.join(
				path.resolve(),
				`public/views/${layout.type}/${layout.file}.html`
			)
		);
	}
);

router.get(
	'/room/view/:layout',
	middlewares.assertSession,
	middlewares.checkToken,
	async (req, res) => {
		const layout = layouts[req.params.layout];

		if (!layout) {
			res.status(404).send('Layout Not found');
			return;
		}

		res.sendFile(
			path.join(
				path.resolve(),
				`public/views/${layout.type}/${layout.file}.html`
			)
		);
	}
);

router.get(
	'/renderers',
	middlewares.assertSession,
	middlewares.checkToken,
	(req, res) => {
		res.render('renderers', {
			secret: req.session.user.secret,
			layouts,
		});
	}
);

function getAge(dob) {
	const now = new Date();
	const today_str = now.toISOString().slice(0, 10);
	const today = new Date(today_str);
	const m = today.getMonth() - dob.getMonth();

	let age = today.getFullYear() - dob.getFullYear();

	if (m < 0 || (m === 0 && today.getDate() < dob.getDate())) {
		age--;
	}

	return age;
}

function mapObject(obj, fn) {
	return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, fn(v)]));
}

const usNumFormatter = new Intl.NumberFormat('en-US', {
	maximumFractionDigits: 0,
});

router.get('/view/profile_card/:login', async (req, res) => {
	const user = await UserDAO.getUserByLogin(req.params.login, true);

	if (!user) {
		res.status(404).send('Not found');
		return;
	}

	const pbs = profileCardPBResolver
		? await profileCardPBResolver(user)
		: await ScoreDAO.getPBs181929(user);

	res.render('profile_card', {
		user,
		age: user.dob ? getAge(user.dob) : 9, // 😅
		pbs: mapObject(pbs, v => (v ? usNumFormatter.format(v) : 0)),
		elo_rating: usNumFormatter.format(Math.floor(user.elo_rating)),
		is_public: config.get('server.is_public'),
	});
});

// TODO: uniformalize the alyout and file names
// TODO: AND uniformalize the way the layout understnd incoming data

// TODO: construct the routes based on available layouts - That will allow express to deal with 404s itself
router.get('/view/:layout/:secret', (req, res) => {
	const layout = layouts[req.params.layout];

	if (!layout) {
		res.status(404).send('Not found');
		return;
	}

	res.sendFile(
		path.join(path.resolve(), `public/views/${layout.type}/${layout.file}.html`)
	);
});

router.get('/replay/:layout/:gamedef', (req, res) => {
	const layout = layouts[req.params.layout];

	if (!layout) {
		res.status(404).send('Not found');
		return;
	}

	res.sendFile(
		path.join(path.resolve(), `public/views/${layout.type}/${layout.file}.html`)
	);
});

export default router;
