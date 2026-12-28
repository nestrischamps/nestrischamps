import UserDAO from '../daos/UserDAO.js';
import MatchRoom from '../domains/MatchRoom.js';
import { setAssignableUsersResolver } from '../routes/routes.js';
import { RosterDAO } from './RosterDAO.js';
import { EventBus } from './EventBus.js';
import { createRosterRouter } from './rosterRoutes.js';

let singleton = null;

function refreshSeedCache(seedMap, players) {
	seedMap.clear();
	for (const p of players) {
		if (p?.id != null && p.seed != null) {
			seedMap.set(String(p.id), p.seed);
		}
	}
}

function refreshLiveMatchRooms(players, mutatedPlayerIds = null) {
	const targets =
		Array.isArray(mutatedPlayerIds) && mutatedPlayerIds.length > 0
			? players.filter(p =>
					mutatedPlayerIds.some(id => String(id) === String(p.id))
				)
			: players;
	if (!targets.length) return;

	for (const user of UserDAO.users_by_id.values()) {
		const room = user?.getHostRoom?.();
		if (!room?.refreshParticipantSlots) continue;
		for (const player of targets) {
			room.refreshParticipantSlots(player);
		}
	}
}

export async function mountLocalEvents(app) {
	if (singleton) return singleton;

	const rosterDAO = new RosterDAO();
	const rosterBus = new EventBus();
	const seedsByUserId = new Map();
	let activeEventId = null;

	try {
		const ev = await rosterDAO.ensureDefaultEvent();
		activeEventId = ev?.id ?? null;
		const players = await rosterDAO.listPlayers('', activeEventId);
		refreshSeedCache(seedsByUserId, players);
	} catch (err) {
		console.warn(
			'[events] Unable to hydrate event roster from DB (did you run setup/20261227_event_roster.sql?):',
			err.message
		);
	}

	MatchRoom.setSeedResolver(id => seedsByUserId.get(String(id)) ?? null);
	setAssignableUsersResolver(async () => {
		try {
			const players = await rosterDAO.listPlayers('', activeEventId);
			refreshSeedCache(seedsByUserId, players);
			return players;
		} catch (_err) {
			return UserDAO.getAssignableUsers();
		}
	});

	async function onPlayersMutated(players, mutatedPlayerIds) {
		refreshSeedCache(seedsByUserId, players);
		refreshLiveMatchRooms(players, mutatedPlayerIds);
	}

	async function onExternalImport(eventId, mutatedPlayerIds = []) {
		if (mutatedPlayerIds.length > 0) {
			await rosterDAO.syncUsersByIds(mutatedPlayerIds);
		}
		if (activeEventId == null || String(activeEventId) === String(eventId)) {
			const players = await rosterDAO.listPlayers('', eventId);
			await onPlayersMutated(players, mutatedPlayerIds);
			rosterBus.broadcast('players:updated', { players });
		}
	}

	const router = createRosterRouter({
		rosterDAO,
		rosterBus,
		getActiveEventId: () => activeEventId,
		onActiveEventChanged: async event => {
			activeEventId = event?.id ?? null;
		},
		onPlayersMutated,
	});
	app.use(router);

	singleton = {
		rosterDAO,
		rosterBus,
		router,
		seedsByUserId,
		onExternalImport,
	};
	return singleton;
}

export function getLocalEvents() {
	return singleton;
}
