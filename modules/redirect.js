const DUMMY_ORIGIN = 'https://nestrischamps.invalid';

export function getSafeRedirectPath(url, fallback = '/') {
	if (typeof url !== 'string') return fallback;
	if (!/^\/(?!\/|\\)/.test(url)) return fallback;
	if (/[\t\r\n]/.test(url)) return fallback;

	try {
		const parsed = new URL(url, DUMMY_ORIGIN);
		if (parsed.origin !== DUMMY_ORIGIN) return fallback;

		const safePath = `${parsed.pathname}${parsed.search}${parsed.hash}`;
		if (!/^\/(?!\/|\\)/.test(safePath)) return fallback;

		return safePath;
	} catch {
		return fallback;
	}
}
