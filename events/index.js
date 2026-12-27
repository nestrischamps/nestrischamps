import UserDAO from '../daos/UserDAO.js';
import { RosterDAO } from './RosterDAO.js';
import { EventBus } from './EventBus.js';
import { createRosterRouter } from './rosterRoutes.js';

let singleton = null;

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

	const router = createRosterRouter({
		rosterDAO,
		rosterBus,
		onPlayersMutated: (players, mutatedPlayerIds) => {
			refreshLiveMatchRooms(players, mutatedPlayerIds);
		},
	});
	app.use(router);

	singleton = { rosterDAO, rosterBus, router };
	return singleton;
}

export function getLocalEvents() {
	return singleton;
}
