import { extractObfuscatedDomains, isSpam, scoreSpam } from './spam.js';

describe('spam', () => {
	it('extracts disguised domains without matching normal prose', () => {
		expect(
			extractObfuscatedDomains(
				'Cheapest viewers twitchmax .Com (CHRISTMAS 20% PROMO)'
			)
		).toEqual(['twitchmax.com']);
		expect(extractObfuscatedDomains('visit bigfollows . com')).toEqual([
			'bigfollows.com',
		]);
		expect(extractObfuscatedDomains('check newsite(dot)com')).toEqual([
			'newsite.com',
		]);
		expect(extractObfuscatedDomains('check newsite dot com')).toEqual([
			'newsite.com',
		]);
		expect(extractObfuscatedDomains('check newsite\u2024com')).toEqual([
			'newsite.com',
		]);
		expect(extractObfuscatedDomains('check newsite. com')).toEqual([
			'newsite.com',
		]);
		expect(extractObfuscatedDomains('Nice. GG! What a comeback')).toEqual([]);
		expect(extractObfuscatedDomains('Wait. Me too, I love DAS')).toEqual([]);
		expect(extractObfuscatedDomains('Good game. Top play!')).toEqual([]);
		expect(extractObfuscatedDomains('Good game. TV is on')).toEqual([]);
		expect(extractObfuscatedDomains('Connect the dot com')).toEqual([]);
	});

	it('flags real twitchmax message and rotating viewer/scam variants', () => {
		const cases = [
			'Cheapest viewers twitchmax .Com (CHRISTMAS 20% PROMO)',
			'Cheapest viewers brandnewsite123 .Com (SUMMER 30% PROMO)',
			'Want more viewers? Check out newsite .com',
			'Want more viewers? Check out newsite(dot)com',
			'Want more viewers? Check out newsite\u2024com',
			'Want more viewers? Check out newsite. com',
			'Wanna become famous? Buy followers, primes and viewers on bigfollows .com',
			'FR33 f.o.l.l.o.w.e.r.s',
			'Ch3ap3st v1ewers',
			'\u0421h\u0435apest vi\u0435wers',
			'\u{1D402}\u{1D421}\u{1D41E}\u{1D41A}\u{1D429}\u{1D41E}\u{1D42C}\u{1D42D} \u{1D42F}\u{1D422}\u{1D41E}\u{1D430}\u{1D41E}\u{1D42B}\u{1D42C}',
			'Hi! I make custom overlays and emotes, add me on discord!',
			'Claim your free nitro now!',
			'Your account will be suspended, verify your account',
			'Check out my channel!',
			'Join discord.gg/abc123',
			'bit.ly/abc123',
		];

		for (const message of cases) {
			expect(isSpam({ message, is_first: true })).toBe(true);
		}
	});

	it('accepts plain string inputs and returns score breakdowns', () => {
		const res = scoreSpam(
			'Cheapest viewers twitchmax .Com (CHRISTMAS 20% PROMO)'
		);
		expect(res.isSpam).toBe(true);
		expect(res.score).toBeGreaterThanOrEqual(40);
		expect(res.reasons).toContain('twitch.viewer_promo');
		expect(isSpam('GG!')).toBe(false);
	});

	it('allows normal Twitch and Classic Tetris chat messages even on first message', () => {
		const cases = [
			'GG!',
			'Boom tetris for yobi!',
			'Nice. GG! What a comeback',
			'Wait. Me too, I love DAS',
			'Good game. Top play!',
			'こんにちは！ナイスプレイ！',
			"Salut ! Super stream aujourd'hui",
			'Hope you get more viewers today!',
			'Love your custom overlays!',
			'Check out https://twitch.tv/classictetris',
			'Check out https://nestrischamps.io',
			'Check out https://example.com/score',
		];

		for (const message of cases) {
			expect(isSpam({ message, is_first: true })).toBe(false);
		}
	});

	it('bypasses filtering for trusted users', () => {
		const message = 'Cheapest viewers twitchmax .Com (CHRISTMAS 20% PROMO)';
		expect(isSpam({ message, trusted: true })).toBe(false);
		expect(scoreSpam({ message, trusted: true })).toEqual({
			isSpam: false,
			score: 0,
			reasons: [],
		});
	});
});
