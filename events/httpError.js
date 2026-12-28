export class HttpError extends Error {
	constructor(status, message, options) {
		super(message, options);
		this.name = 'HttpError';
		this.status = status;
	}
}

export function parsePositiveInt(value, label = 'id') {
	if (typeof value === 'boolean' || value === null || value === undefined) {
		throw new HttpError(400, `Invalid ${label}`);
	}
	const str = String(value).trim();
	if (!/^[1-9]\d*$/.test(str)) {
		throw new HttpError(400, `Invalid ${label}`);
	}
	const num = Number(str);
	if (!Number.isSafeInteger(num)) {
		throw new HttpError(400, `Invalid ${label}`);
	}
	return num;
}

export function parseOptionalInt(value, label = 'value', { min = null } = {}) {
	if (value === undefined) return undefined;
	if (value === null || value === '') return null;
	if (typeof value === 'boolean') {
		throw new HttpError(400, `Invalid ${label}`);
	}
	const str = String(value).trim();
	if (str === '') return null;
	if (!/^-?\d+$/.test(str)) {
		throw new HttpError(400, `Invalid ${label}`);
	}
	const num = Number(str);
	if (!Number.isSafeInteger(num) || (min !== null && num < min)) {
		throw new HttpError(400, `Invalid ${label}`);
	}
	return num;
}

export function parseOptionalFloat(value, label = 'value') {
	if (value === undefined) return undefined;
	if (value === null || value === '') return null;
	if (typeof value === 'boolean') {
		throw new HttpError(400, `Invalid ${label}`);
	}
	const str = String(value).trim();
	if (str === '') return null;
	const num = Number(str);
	if (!Number.isFinite(num)) {
		throw new HttpError(400, `Invalid ${label}`);
	}
	return num;
}

export function getAge(dob) {
	if (!dob) return 9;
	const parsed = dob instanceof Date ? dob : new Date(dob);
	if (Number.isNaN(parsed.getTime())) return 9;
	const now = new Date();
	const today = new Date(now.toISOString().slice(0, 10));
	let age = today.getFullYear() - parsed.getFullYear();
	const m = today.getMonth() - parsed.getMonth();
	if (m < 0 || (m === 0 && today.getDate() < parsed.getDate())) {
		age--;
	}
	return age;
}

export function sanitizeGoogleSheetsCsvUrl(rawUrl) {
	const trimmed = String(rawUrl || '').trim();
	let parsed;
	try {
		parsed = new URL(trimmed);
	} catch (err) {
		throw new HttpError(400, 'Invalid CSV URL', { cause: err });
	}
	if (parsed.protocol !== 'https:' || parsed.hostname !== 'docs.google.com') {
		throw new HttpError(
			400,
			'CSV URL must be an https://docs.google.com Google Sheets URL'
		);
	}
	if (
		trimmed.includes('..') ||
		!/^\/spreadsheets\/d\/[A-Za-z0-9/_-]+$/.test(parsed.pathname)
	) {
		throw new HttpError(
			400,
			'CSV URL must point to a Google Sheets path (/spreadsheets/d/...)'
		);
	}
	const isCsv =
		parsed.searchParams.get('output') === 'csv' ||
		parsed.searchParams.get('format') === 'csv' ||
		/csv/i.test(parsed.searchParams.get('tqx') || '');
	if (!isCsv) {
		throw new HttpError(
			400,
			'Google Sheets URL must export CSV (output=csv or format=csv)'
		);
	}
	const qs = parsed.searchParams.toString();
	return `https://docs.google.com${parsed.pathname}${qs ? `?${qs}` : ''}`;
}

export function sanitizeAppsScriptWebhookUrl(rawUrl) {
	const trimmed = String(rawUrl || '').trim();
	let parsed;
	try {
		parsed = new URL(trimmed);
	} catch (err) {
		throw new HttpError(400, 'Invalid webhook URL', { cause: err });
	}
	if (parsed.protocol !== 'https:' || parsed.hostname !== 'script.google.com') {
		throw new HttpError(
			400,
			'Webhook URL must be an https://script.google.com Apps Script URL'
		);
	}
	if (
		!/^\/macros\/(?:u\/\d+\/)?s\/[A-Za-z0-9_-]+\/exec$/.test(parsed.pathname)
	) {
		throw new HttpError(400, 'Webhook URL must match /macros/s/<id>/exec');
	}
	const qs = parsed.searchParams.toString();
	return `https://script.google.com${parsed.pathname}${qs ? `?${qs}` : ''}`;
}

export function asyncHandler(fn) {
	return (req, res, _next) => {
		Promise.resolve(fn(req, res, _next)).catch(err => {
			let status = err?.status;
			let message = err?.message || 'Internal error';

			if (!status) {
				if (err?.code === '23505') {
					status = 409;
					message = 'A record with that unique value already exists';
				} else if (
					err?.code === '22P02' ||
					err?.code === '22003' ||
					err?.code === '22007' ||
					err?.code === '23503'
				) {
					status = 400;
					message = 'Invalid input format';
				} else {
					status = 500;
				}
			}

			if (status >= 500) {
				console.error('[events]', err);
			}
			if (!res.headersSent) {
				res.status(status).json({ error: message });
			}
		});
	};
}
