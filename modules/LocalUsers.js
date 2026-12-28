// This module provides capability to import user profiles to the NTC Database
import dbPool from './db.js';
import got from 'got';
import crypto from 'node:crypto';
import config from './config.js';
import {
	parseCsvPlayers,
	upsertImportedPlayers,
} from '../events/CsvImporter.js';
import { RosterDAO } from '../events/RosterDAO.js';
import { getLocalEvents } from '../events/index.js';

let lastHash = null;

const _importUsers = async (
	dbClient,
	csvURL,
	{ allowBlankOverwrite = false } = {}
) => {
	const records_csv_content = await got(csvURL).text();

	const hash = crypto
		.createHash('sha1')
		.update(records_csv_content, 'utf8')
		.digest('hex');

	if (lastHash === hash) {
		console.log('No changes detected in CSV - skipping import');
		return { players: [], skipped: true };
	}

	const parsed = parseCsvPlayers(records_csv_content);
	if (parsed.errors.length) {
		console.error('ERROR: Unexpected values found in data sheet');
		console.error(
			parsed.errors
				.map(e => `row ${e.row} (${e.display_name}): ${e.err}`)
				.join('\n')
		);
	}

	// Ensure an active/default event exists and non-destructively upsert into users + event_players.
	const rosterDAO = new RosterDAO(dbClient);
	const defaultEvent = await rosterDAO.ensureDefaultEvent(dbClient);
	const result = await upsertImportedPlayers(dbClient, parsed.players, {
		eventId: defaultEvent.id,
		allowBlankOverwrite,
	});

	lastHash = hash;

	const mutatedIds = [
		...(result.insertedIds || []),
		...(result.updatedIds || []),
	];
	const localEvents = getLocalEvents();
	if (localEvents?.onExternalImport && mutatedIds.length > 0) {
		try {
			await localEvents.onExternalImport(defaultEvent.id, mutatedIds);
		} catch (syncErr) {
			console.warn(
				'Warning: unable to sync caches after local user import:',
				syncErr.message
			);
		}
	}

	console.log(
		`DONE - Upserted local users: ${result.inserted} inserted, ${result.updated} updated, ${result.unchanged} unchanged`
	);

	return {
		players: parsed.players,
		errors: parsed.errors,
		...result,
	};
};

export const importUsers = async (options = {}) => {
	if (!config.get('local_users.allow_import')) return;

	console.log('importUsers() running...');

	const dbURL = new URL(dbPool.options.connectionString);
	if (
		!/^(192\.168(\.\d{1,3}){2}|localhost|127.0.0.1)$|\.local$/.test(
			dbURL.hostname
		)
	) {
		console.error(
			`DB hostname is NOT localhost or LAN IP or local domain: ${dbURL.hostname} - ABORTING`
		);
		throw new Error('Operation importUsers() is not allowed to run');
	}

	const csvURL = config.get('local_users.csv_url');
	if (!csvURL) {
		console.error('User CSV URL is not provided - ABORTING');
		throw new Error('Operation importUsers() cannot find the user CSV URL');
	}

	const dbClient = await dbPool.connect();
	try {
		return await _importUsers(dbClient, csvURL, options);
	} catch (err) {
		console.error('Unable to import local users: ', err);
		throw err;
	} finally {
		dbClient.release();
	}
};

if (
	!config.get('server.is_public') &&
	!config.get('server.in_script') &&
	config.get('local_users.allow_import') &&
	config.get('local_users.refresh_interval') > 0
) {
	console.log(`starting local users import refresh background process...`);
	setInterval(importUsers, config.get('local_users.refresh_interval') * 1000);

	// fetch on startup (non-destructive upsert)
	importUsers();
}
