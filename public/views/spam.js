export const DEFAULT_SPAM_THRESHOLD = 40;

const TRUSTED_DOMAINS = [
	'youtube.com',
	'youtu.be',
	'twitch.tv',
	'clips.twitch.tv',
	'discord.com',
	'github.com',
	'wikipedia.org',
	'nestrischamps.io',
];

const BLOCKED_DOMAINS = [
	'bigfollows.com',
	'streamboo.com',
	'twitchmax.com',
	'neoxstream.com',
	'viewerslabs.com',
	'streamrise.com',
];

const SHORTENER_DOMAINS = ['bit.ly', 'tinyurl.com', 't.co', 'is.gd', 'cutt.ly'];

const INVITE_DOMAINS = ['discord.gg', 't.me', 'chat.whatsapp.com'];

const INVISIBLE_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;
const DIACRITICS_RE = /[\u0300-\u036f]/g;
const ZALGO_RE = /[\u0300-\u036f]{3,}/;
const LATIN_CHAR_RE = /[A-Za-z]/;
const CONFUSABLE_SCRIPT_RE = /[\u0400-\u04FF\u0370-\u03FF]/;

const HOMOGLYPHS = {
	'\u0430': 'a',
	'\u0410': 'a',
	'\u0435': 'e',
	'\u0415': 'e',
	'\u043e': 'o',
	'\u041e': 'o',
	'\u0440': 'p',
	'\u0420': 'p',
	'\u0441': 'c',
	'\u0421': 'c',
	'\u0445': 'x',
	'\u0425': 'x',
	'\u0443': 'y',
	'\u0423': 'y',
	'\u0456': 'i',
	'\u0406': 'i',
	'\u0458': 'j',
	'\u0408': 'j',
	'\u0455': 's',
	'\u0405': 's',
	'\u043a': 'k',
	'\u041a': 'k',
	'\u043c': 'm',
	'\u041c': 'm',
	'\u043d': 'h',
	'\u041d': 'h',
	'\u0442': 't',
	'\u0422': 't',
	'\u0432': 'b',
	'\u0412': 'b',
	'\u03bd': 'v',
	'\u03bf': 'o',
	'\u039f': 'o',
	'\u03b1': 'a',
	'\u0391': 'a',
	'\u03b5': 'e',
	'\u0395': 'e',
	'\u03b9': 'i',
	'\u0399': 'i',
	'\u03ba': 'k',
	'\u039a': 'k',
	'\u03c4': 't',
	'\u03a4': 't',
};

const HOMOGLYPH_RE = new RegExp(`[${Object.keys(HOMOGLYPHS).join('')}]`, 'g');

const LEET_MAP = {
	'0': 'o',
	'1': 'i',
	'3': 'e',
	'4': 'a',
	'5': 's',
	'7': 't',
	'8': 'b',
	'@': 'a',
	'$': 's',
};

const LEET_RE = /[0134578@$]/g;

const BROAD_TLDS =
	'com|net|org|io|gg|tv|co|me|ly|xyz|ru|info|biz|app|dev|live|link|shop|site|online|top|club|store|vip|pro|cc|ws|to|fun|win|bid|click|icu|stream';
const BARE_DOT_TLDS =
	'com|net|org|io|gg|tv|xyz|ru|info|biz|app|dev|link|shop|site|online|club|store|vip|cc|ws|icu|stream';
const UNAMBIGUOUS_TLDS = 'com|org|xyz|ru|biz|icu|info';

const DOT_STOP_WORDS = new Set([
	'the',
	'this',
	'that',
	'my',
	'your',
	'our',
	'from',
	'with',
	'into',
	'red',
	'blue',
	'white',
	'black',
	'big',
	'small',
	'one',
	'two',
]);

const UNICODE_DOT_RE = new RegExp(
	`\\b([a-z0-9][a-z0-9-]{1,62})\\s*[\\u2024\\u2027\\u00b7\\u2219]\\s*(${BROAD_TLDS})\\b`,
	'gi'
);

const OBFUSCATED_DOMAIN_PATTERNS = [
	new RegExp(
		`\\b([a-z0-9][a-z0-9-]{1,62})\\s+[.\\u2024\\u2027\\u00b7\\u2219]\\s*(${BROAD_TLDS})\\b`,
		'gi'
	),
	new RegExp(
		`\\b([a-z0-9][a-z0-9-]{1,62})\\s*[(\\[{]\\s*dot\\s*[)\\]}]\\s*(${BROAD_TLDS})\\b`,
		'gi'
	),
	new RegExp(
		`\\b([a-z0-9][a-z0-9-]{1,62})\\.\\s+(${UNAMBIGUOUS_TLDS})\\b`,
		'gi'
	),
];

const BARE_DOT_RE = new RegExp(
	`\\b([a-z0-9][a-z0-9-]{1,62})\\s+dot\\s+(${BARE_DOT_TLDS})\\b`,
	'gi'
);

const NORMAL_DOMAIN_RE = new RegExp(
	`(?:https?:\\/\\/|www\\.)([a-z0-9-]+(?:\\.[a-z0-9-]+)+)|\\b([a-z0-9][a-z0-9-]{1,62}\\.(?:${BROAD_TLDS}))\\b`,
	'gi'
);

const BTC_WALLET_RE = /\bbc1[a-z0-9]{25,59}\b/;
const ETH_WALLET_RE = /\b0x[0-9a-f]{40}\b/;
const DM_PROMO_RE =
	/\b(?:dm|message|msg) me (?:for|to get) (?:promo|promotion|collab|followers)\b/;

function foldHomoglyphs(text) {
	return text.replace(HOMOGLYPH_RE, ch => HOMOGLYPHS[ch]);
}

function toNormalized(text) {
	return foldHomoglyphs(text)
		.normalize('NFKC')
		.normalize('NFD')
		.replace(DIACRITICS_RE, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
}

function toCompact(text) {
	return foldHomoglyphs(text)
		.normalize('NFKC')
		.normalize('NFD')
		.replace(DIACRITICS_RE, '')
		.toLowerCase()
		.replace(LEET_RE, ch => LEET_MAP[ch])
		.replace(/[^a-z]+/g, '')
		.replace(/(.)\1+/g, '$1');
}

function compileCompactPatterns(phrases) {
	const compiled = [];
	for (const phrase of phrases) {
		const c = toCompact(phrase);
		if (c.length >= 8) compiled.push(c);
	}
	return compiled;
}

const KNOWN_BRANDS = [
	'bigfollows',
	'streamboo',
	'twitchmax',
	'neoxstream',
	'viewerslabs',
	'streamrise',
];
const KNOWN_BRANDS_COMPACT = compileCompactPatterns(KNOWN_BRANDS);

const VIEWER_PROMO_PHRASES = [
	'cheapest viewers',
	'cheap viewers',
	'best viewers',
	'buy viewers',
	'get viewers',
	'real viewers',
	'live viewers',
	'free viewers',
	'free followers',
	'cheap followers',
	'buy followers',
	'get followers',
	'free subs',
	'buy primes',
	'buy chatters',
	'buy subs',
	'viewbot',
	'viewbots',
	'followbot',
	'followbots',
	'become famous',
	'boost your channel',
	'boost your stream',
	'promote your channel',
	'promote your stream',
	'stream promotion',
	'channel promotion',
	'grow your channel',
	'grow your stream',
];
const VIEWER_PROMO_COMPACT = compileCompactPatterns(VIEWER_PROMO_PHRASES);

const SCAM_PHRASES = [
	'double your crypto',
	'send btc',
	'send eth',
	'send usdt',
	'giveaway claim now',
	'airdrop claim',
	'connect your wallet',
	'verify your wallet',
	'free nitro',
	'claim your nitro',
	'free robux',
	'free vbucks',
	'verify your account',
	'your account will be suspended',
	'your account will be banned',
	'your account has been flagged',
	'i am twitch staff',
	'i work for twitch',
];

const SELF_PROMO_PHRASES = [
	'check out my channel',
	'check my channel',
	'subscribe to my channel',
	'sub to my channel',
	'come watch my stream',
	'check out my stream',
	'sub4sub',
	'sub 4 sub',
	'follow for follow',
	'follow4follow',
];

const PROMO_SIGNALS = [
	'promo',
	'promo code',
	'discount code',
	'use code',
	'limited offer',
	'special offer',
	'best prices',
	'lowest prices',
];

const ENGAGEMENT_METRICS = [
	'more viewers',
	'more followers',
	'twitch viewers',
	'twitch followers',
	'active viewers',
	'active chatters',
	'live chatters',
	'stream viewers',
	'channel growth',
	'reach affiliate',
	'hit affiliate',
	'get affiliate',
];

const ART_OFFERS = [
	'custom overlays',
	'custom emotes',
	'need overlays',
	'need emotes',
	'twitch overlays',
	'twitch banners',
	'graphic designer',
];

const CONTACT_CTAS = [
	'dm me',
	'add me on discord',
	'check my portfolio',
	'message me on',
	'reach out on discord',
];

function hasMixedScriptWord(text) {
	for (const token of text.split(/[^A-Za-z\u0370-\u03FF\u0400-\u04FF]+/)) {
		if (LATIN_CHAR_RE.test(token) && CONFUSABLE_SCRIPT_RE.test(token)) {
			return true;
		}
	}
	return false;
}

function hasPhrase(paddedNormalized, phrase) {
	return paddedNormalized.includes(` ${phrase} `);
}

function hasAnyPhrase(paddedNormalized, phrases) {
	for (const phrase of phrases) {
		if (hasPhrase(paddedNormalized, phrase)) return true;
	}
	return false;
}

function hasAnyCompact(compact, patterns) {
	for (const pattern of patterns) {
		if (compact.includes(pattern)) return true;
	}
	return false;
}

function matchesDomainList(host, domains) {
	for (const domain of domains) {
		if (host === domain || host.endsWith(`.${domain}`)) return true;
	}
	return false;
}

function extractNormalDomains(nfkcText) {
	const found = new Set();
	NORMAL_DOMAIN_RE.lastIndex = 0;
	let match;
	while ((match = NORMAL_DOMAIN_RE.exec(nfkcText)) !== null) {
		const host = (match[1] || match[2]).toLowerCase();
		found.add(host);
	}
	return [...found];
}

export function extractObfuscatedDomains(text) {
	if (typeof text !== 'string' || !text) return [];

	const stripped = text.replace(INVISIBLE_RE, '');
	const cleaned = stripped.normalize('NFKC');
	const found = new Set();

	// Match Unicode dot lookalikes before NFKC folds them into ASCII dots
	UNICODE_DOT_RE.lastIndex = 0;
	let match;
	while ((match = UNICODE_DOT_RE.exec(stripped)) !== null) {
		found.add(`${match[1]}.${match[2]}`.toLowerCase());
	}

	for (const pattern of OBFUSCATED_DOMAIN_PATTERNS) {
		pattern.lastIndex = 0;
		while ((match = pattern.exec(cleaned)) !== null) {
			found.add(`${match[1]}.${match[2]}`.toLowerCase());
		}
	}

	BARE_DOT_RE.lastIndex = 0;
	while ((match = BARE_DOT_RE.exec(cleaned)) !== null) {
		const label = match[1].toLowerCase();
		if (DOT_STOP_WORDS.has(label)) continue;
		found.add(`${label}.${match[2]}`.toLowerCase());
	}

	return [...found];
}

export function scoreSpam(input, { threshold = DEFAULT_SPAM_THRESHOLD } = {}) {
	const isObject = input !== null && typeof input === 'object';
	if (isObject && input.trusted) {
		return { isSpam: false, score: 0, reasons: [] };
	}

	const text = isObject ? (input.message ?? input.text) : input;
	if (typeof text !== 'string' || !text) {
		return { isSpam: false, score: 0, reasons: [] };
	}

	const isFirst = Boolean(isObject && (input.is_first || input.isFirst));
	const stripped = text.replace(INVISIBLE_RE, '');
	const hasZalgo = ZALGO_RE.test(stripped.normalize('NFD'));
	const hasMixedScript = hasMixedScriptWord(stripped);
	const nfkcText = foldHomoglyphs(stripped).normalize('NFKC');
	const normalized = toNormalized(stripped);
	const padded = ` ${normalized} `;
	const compact = toCompact(stripped);

	let score = 0;
	const reasons = [];

	let flaggedUnknownLink = false;
	for (const host of extractNormalDomains(nfkcText)) {
		if (matchesDomainList(host, TRUSTED_DOMAINS)) continue;

		if (matchesDomainList(host, BLOCKED_DOMAINS)) {
			score += 100;
			reasons.push('link.blocked');
		} else if (matchesDomainList(host, SHORTENER_DOMAINS)) {
			score += 35;
			reasons.push('link.shortener');
		} else if (matchesDomainList(host, INVITE_DOMAINS)) {
			score += 30;
			reasons.push('promo.invite');
		} else if (!flaggedUnknownLink) {
			flaggedUnknownLink = true;
			score += 25;
			reasons.push('link.unknown');
		}
	}

	let flaggedObfuscated = false;
	for (const host of extractObfuscatedDomains(text)) {
		if (matchesDomainList(host, TRUSTED_DOMAINS)) continue;

		if (matchesDomainList(host, BLOCKED_DOMAINS)) {
			score += 100;
			reasons.push('link.blocked_obfuscated');
		} else if (!flaggedObfuscated) {
			flaggedObfuscated = true;
			score += 35;
			reasons.push('link.obfuscated');
		}
	}

	if (
		hasAnyPhrase(padded, KNOWN_BRANDS) ||
		hasAnyCompact(compact, KNOWN_BRANDS_COMPACT)
	) {
		score += 100;
		reasons.push('twitch.known_brands');
	}

	if (
		hasAnyPhrase(padded, VIEWER_PROMO_PHRASES) ||
		hasAnyCompact(compact, VIEWER_PROMO_COMPACT)
	) {
		score += 50;
		reasons.push('twitch.viewer_promo');
	}

	if (hasAnyPhrase(padded, SCAM_PHRASES)) {
		score += 50;
		reasons.push('scam.phrase');
	}

	if (BTC_WALLET_RE.test(normalized) || ETH_WALLET_RE.test(normalized)) {
		score += 40;
		reasons.push('scam.wallet');
	}

	if (hasAnyPhrase(padded, SELF_PROMO_PHRASES)) {
		score += 30;
		reasons.push('promo.self');
	}

	if (DM_PROMO_RE.test(normalized)) {
		score += 25;
		reasons.push('spam.dm_promo');
	}

	if (hasAnyPhrase(padded, PROMO_SIGNALS)) {
		score += 15;
		reasons.push('twitch.promo_signal');
	}

	if (hasAnyPhrase(padded, ENGAGEMENT_METRICS)) {
		score += 20;
		reasons.push('twitch.engagement_metric');
	}

	if (hasAnyPhrase(padded, ART_OFFERS)) {
		score += 20;
		reasons.push('twitch.art_offer');
	}

	if (hasAnyPhrase(padded, CONTACT_CTAS)) {
		score += 20;
		reasons.push('twitch.contact_cta');
	}

	if (hasMixedScript) {
		score += 25;
		reasons.push('anomaly.mixed_script');
	}

	if (hasZalgo) {
		score += 25;
		reasons.push('anomaly.zalgo');
	}

	if (isFirst && score > 0) {
		score += 10;
		reasons.push('twitch.first_message');
	}

	return { isSpam: score >= threshold, score, reasons };
}

export function isSpam(input, options) {
	return scoreSpam(input, options).isSpam;
}
