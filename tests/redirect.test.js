import { describe, it, expect } from '@jest/globals';
import { getSafeRedirectPath } from '../modules/redirect.js';

describe('getSafeRedirectPath', () => {
	it.each([
		['/', '/'],
		['/room/abc', '/room/abc'],
		[
			'/view/stats/01K14?left=1&sound=1#top',
			'/view/stats/01K14?left=1&sound=1#top',
		],
		['/@user', '/@user'],
	])('allows safe relative path %s', (input, expected) => {
		expect(getSafeRedirectPath(input)).toBe(expected);
	});

	it.each([
		'//evil.com',
		'///evil.com',
		'/\\evil.com',
		'/\t/evil.com',
		'/foo\r\nSet-Cookie: a=b',
		'/a/..//evil.com',
		'https://evil.com/path',
		'javascript:alert(1)',
		'relative/path',
		'',
		null,
		undefined,
		123,
	])('rejects unsafe redirect target %p', input => {
		expect(getSafeRedirectPath(input)).toBe('/');
		expect(getSafeRedirectPath(input, null)).toBeNull();
	});
});
