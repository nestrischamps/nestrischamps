import UserDAO from '../daos/UserDAO.js';
import MatchRoom from '../domains/MatchRoom.js';
import { setGameRecordedHook } from '../modules/Game.js';
import {
	setAssignableUsersResolver,
	setProfileCardPBResolver,
} from '../routes/routes.js';
import { RosterDAO } from './RosterDAO.js';
import { EventDAO } from './EventDAO.js';
import { EventBus } from './EventBus.js';
import { StationRegistry } from './StationRegistry.js';
import { RANKING_PRESETS } from './RankingEngine.js';
import { createRosterRouter } from './rosterRoutes.js';
import { createQualifierRouter } from './qualifierRoutes.js';

let singleton = null;

function refreshSeedCache(seedMap, players) {
	seedMap.clear();
	for (const p of players) {
		if (p?.id != null && p.seed != null) {
			seedMap.set(String(p.id), p.seed);
		}
	}
}

function refreshStationSlotsInLiveRooms(stationId, participant) {
	for (const user of UserDAO.users_by_id.values()) {
		user?.getHostRoom?.()?.refreshStationSlot?.(stationId, participant);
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
	const eventDAO = new EventDAO();
	const eventBus = new EventBus();
	const seedsByUserId = new Map();
	const registry = new StationRegistry({
		eventDAO,
		rosterDAO,
		eventBus,
		userLookup: id =>
			UserDAO.users_by_id.get(String(id)) ||
			UserDAO.users_by_id.get(Number(id)) ||
			null,
		onStationAssigned: (stationId, participant) => {
			refreshStationSlotsInLiveRooms(stationId, participant);
		},
		onPlayersRefreshed: (players, { fromEventSwitch } = {}) => {
			refreshSeedCache(seedsByUserId, players);
			if (fromEventSwitch) {
				rosterBus.broadcast('players:updated', { players });
				refreshLiveMatchRooms(players);
			}
		},
	});

	let hydrated = false;
	try {
		await registry.init();
		hydrated = true;
	} catch (err) {
		console.warn(
			'[events] Unable to hydrate events from DB (did you run setup/20261227_qualifier_ops.sql?):',
			err.message
		);
	}

	if (hydrated) {
		setGameRecordedHook(payload => registry.handleGameRecorded(payload));
		MatchRoom.setSeedResolver(id => seedsByUserId.get(String(id)) ?? null);
		MatchRoom.setStationResolver(stationId =>
			registry.getAssignedParticipant(stationId)
		);
		setProfileCardPBResolver(user => eventDAO.getEffectivePBs181929(user));
	}

	setAssignableUsersResolver(async () => {
		try {
			const players = await rosterDAO.listPlayers(
				'',
				registry.activeEvent?.id ?? null
			);
			refreshSeedCache(seedsByUserId, players);
			return players;
		} catch (_err) {
			return UserDAO.getAssignableUsers();
		}
	});

	async function onPlayersMutated(players, mutatedPlayerIds) {
		refreshSeedCache(seedsByUserId, players);
		await registry.refreshPlayersCache({
			notifyStations: true,
			playersOverride: players,
		});
		refreshLiveMatchRooms(players, mutatedPlayerIds);
		eventBus.broadcast('players:updated', { players });
		if (registry.activeEvent) {
			registry.invalidateStandings(registry.activeEvent.id);
			const standings = await registry.getStandings(registry.activeEvent.id, {
				force: true,
			});
			eventBus.broadcast('standings:updated', {
				eventId: registry.activeEvent.id,
				standings,
			});
		}
	}

	async function getOrEnsureActiveEventId() {
		if (registry.activeEvent?.id != null) return registry.activeEvent.id;
		const ev = await rosterDAO.ensureDefaultEvent();
		if (ev?.id != null) {
			const fullEvent = await eventDAO.getEventById(ev.id);
			if (fullEvent?.status === 'active') {
				await registry.setActiveEvent(fullEvent);
			}
			return fullEvent?.id ?? ev.id;
		}
		return null;
	}

	async function onExternalImport(eventId, mutatedPlayerIds = []) {
		if (mutatedPlayerIds.length > 0) {
			await rosterDAO.syncUsersByIds(mutatedPlayerIds);
		}
		const activeId = registry.activeEvent?.id ?? null;
		if (activeId == null || String(activeId) === String(eventId)) {
			const players = await rosterDAO.listPlayers('', eventId);
			await onPlayersMutated(players, mutatedPlayerIds);
			rosterBus.broadcast('players:updated', { players });
		}
	}

	const rosterRouter = createRosterRouter({
		rosterDAO,
		rosterBus,
		enableEventRoutes: false,
		getActiveEventId: getOrEnsureActiveEventId,
		renderEventsOptions: () => ({
			enableQualifierOps: true,
			presets: RANKING_PRESETS,
		}),
		onPlayersMutated,
	});
	const qualifierRouter = createQualifierRouter({
		eventDAO,
		rosterDAO,
		eventBus,
		rosterBus,
		registry,
		onSeedsApplied: (players, updatedIds) => {
			refreshSeedCache(seedsByUserId, players);
			refreshLiveMatchRooms(players, updatedIds);
		},
	});

	app.use(rosterRouter);
	app.use(qualifierRouter);

	singleton = {
		rosterDAO,
		rosterBus,
		eventDAO,
		eventBus,
		registry,
		rosterRouter,
		qualifierRouter,
		seedsByUserId,
		onExternalImport,
	};
	return singleton;
}

export function getLocalEvents() {
	return singleton;
}
