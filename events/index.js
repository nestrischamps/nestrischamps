import UserDAO from '../daos/UserDAO.js';
import MatchRoom from '../domains/MatchRoom.js';
import { setGameRecordedHook } from '../modules/Game.js';
import { setProfileCardPBResolver } from '../routes/routes.js';
import { EventDAO } from './EventDAO.js';
import { EventBus } from './EventBus.js';
import { StationRegistry } from './StationRegistry.js';
import { createLocalEventsRouter } from './routes.js';

let singleton = null;

export async function mountLocalEvents(app) {
	if (singleton) return singleton;

	const eventDAO = new EventDAO();
	const eventBus = new EventBus();
	const registry = new StationRegistry({
		eventDAO,
		eventBus,
		userLookup: id =>
			UserDAO.users_by_id.get(String(id)) ||
			UserDAO.users_by_id.get(Number(id)) ||
			null,
		onStationAssigned: (stationId, participant) => {
			MatchRoom.refreshStationSlots(stationId, participant);
		},
	});

	try {
		await registry.init();
	} catch (err) {
		console.warn(
			'[events] Unable to hydrate events from DB (did you run setup/20261227.sql?):',
			err.message
		);
	}

	setGameRecordedHook(payload => registry.handleGameRecorded(payload));
	MatchRoom.setStationResolver(stationId =>
		registry.getAssignedParticipant(stationId)
	);
	setProfileCardPBResolver(user => eventDAO.getEffectivePBs181929(user));

	const router = createLocalEventsRouter({ eventDAO, eventBus, registry });
	app.use(router);

	singleton = { eventDAO, eventBus, registry, router };
	return singleton;
}

export function getLocalEvents() {
	return singleton;
}
