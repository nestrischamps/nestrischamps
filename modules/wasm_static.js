import fs from 'node:fs';
import path from 'node:path';

export function createWasmStaticMiddleware(publicDir = path.resolve('public')) {
	const resolvedPublicDir = path.resolve(publicDir);

	return (req, res, next) => {
		if (req.method !== 'GET' && req.method !== 'HEAD') {
			return next();
		}

		let decodedPath;
		try {
			decodedPath = decodeURIComponent(req.path);
		} catch {
			return next();
		}

		const absPath = path.resolve(resolvedPublicDir, '.' + decodedPath);
		if (!absPath.startsWith(resolvedPublicDir + path.sep)) {
			return next();
		}

		const isWasm = decodedPath.endsWith('.wasm');
		const isVersionedAsset =
			isWasm ||
			decodedPath.startsWith('/views/stackrabbit/') ||
			decodedPath.startsWith('/emu/');
		if (!isVersionedAsset || !fs.existsSync(absPath)) {
			return next();
		}

		if (isWasm) {
			const encodings = [
				{ enc: 'br', ext: '.br' },
				{ enc: 'gzip', ext: '.gz' },
			];
			const available = encodings.filter(({ ext }) =>
				fs.existsSync(absPath + ext)
			);

			if (available.length > 0) {
				res.set('Vary', 'Accept-Encoding');
				for (const { enc, ext } of available) {
					if (req.acceptsEncodings(enc)) {
						const [pathname, query] = req.url.split('?');
						req.url = `${pathname}${ext}${query ? '?' + query : ''}`;
						res.set('Content-Encoding', enc);
						res.set('Content-Type', 'application/wasm');
						break;
					}
				}
			}
		}

		if (typeof req.query?.v === 'string' && req.query.v.length > 0) {
			res.set('Cache-Control', 'public, max-age=31536000, immutable');
		}

		next();
	};
}
