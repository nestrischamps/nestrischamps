import EventEmitter from 'node:events';
import { jest } from '@jest/globals';

let createTTS;

beforeAll(async () => {
	globalThis.location = new URL('http://localhost/');
	({ createTTS } = await import('./tts.js'));
});

class FakeUtterance {
	constructor(text) {
		this.text = text;
		this.rate = 1;
		this.voice = null;
		this.onend = null;
		this.onerror = null;
	}
}

function createFakeSynth(initialVoices = []) {
	const emitter = new EventEmitter();
	let voices = initialVoices;
	const spoken = [];

	return {
		spoken,
		setVoices(next) {
			voices = next;
		},
		emitVoicesChanged() {
			emitter.emit('voiceschanged');
		},
		getVoices: jest.fn(() => voices),
		addEventListener: jest.fn((evt, fn) => emitter.on(evt, fn)),
		removeEventListener: jest.fn((evt, fn) => emitter.off(evt, fn)),
		speak: jest.fn(u => {
			spoken.push(u);
		}),
		cancel: jest.fn(),
	};
}

describe('tts', () => {
	const instances = [];

	function track(tts) {
		instances.push(tts);
		return tts;
	}

	beforeEach(() => {
		jest.useFakeTimers();
		jest.spyOn(console, 'log').mockImplementation(() => {});
		jest.spyOn(console, 'warn').mockImplementation(() => {});
	});

	afterEach(() => {
		while (instances.length) {
			instances.pop().dispose();
		}
		jest.useRealTimers();
		jest.restoreAllMocks();
	});

	it('does not crash when speechSynthesis is missing and still invokes callback', () => {
		const tts = track(createTTS({ synth: null, lang: 'en-GB' }));
		const cb = jest.fn();

		tts.assignUserVoice('alice', { voiceNameRe: /^daniel/i });
		tts.speak({ username: 'alice', message: 'hello' }, { callback: cb });

		expect(cb).not.toHaveBeenCalled();
		jest.advanceTimersByTime(0);
		expect(cb).toHaveBeenCalledTimes(1);
	});

	it('invokes callback asynchronously when no voices are available', () => {
		const synth = createFakeSynth([]);
		const tts = track(
			createTTS({ synth, lang: 'en-GB', Utterance: FakeUtterance })
		);
		const cb = jest.fn();

		tts.speak(
			{ username: '_system', display_name: 'System', message: 'alert' },
			{ now: true, callback: cb }
		);

		expect(synth.speak).not.toHaveBeenCalled();
		jest.advanceTimersByTime(0);
		expect(cb).toHaveBeenCalledTimes(1);
	});

	it('loads voices from voiceschanged even after the 1s polling window expires', () => {
		const synth = createFakeSynth([]);
		const tts = track(
			createTTS({ synth, lang: 'en-GB', Utterance: FakeUtterance })
		);

		jest.advanceTimersByTime(2000);
		expect(synth.addEventListener).toHaveBeenCalledWith(
			'voiceschanged',
			expect.any(Function)
		);
		expect(console.warn).toHaveBeenCalledWith('Unable to get voices');

		synth.setVoices([{ name: 'Daniel', lang: 'en-GB', default: false }]);
		synth.emitVoicesChanged();

		tts.speak(
			{ username: '_system', display_name: 'System', message: 'ready' },
			{ now: true }
		);

		expect(synth.spoken).toHaveLength(1);
		expect(synth.spoken[0].voice.name).toBe('Daniel');
		expect(synth.removeEventListener).toHaveBeenCalledWith(
			'voiceschanged',
			expect.any(Function)
		);
	});

	it('falls back to non-default matching voices instead of returning undefined', () => {
		const synth = createFakeSynth([
			{ name: 'English UK Male', lang: 'en-GB', default: false },
		]);
		const tts = track(
			createTTS({ synth, lang: 'en-GB', Utterance: FakeUtterance })
		);

		tts.assignUserVoice('bot', { voiceNameRe: /^nonexistent/i, lang: 'en-GB' });
		tts.speak({ username: 'bot', message: 'hi' }, { now: true });

		expect(synth.spoken).toHaveLength(1);
		expect(synth.spoken[0].voice.name).toBe('English UK Male');
	});

	it('enqueues only one voice introduction when a new user sends rapid messages', () => {
		const synth = createFakeSynth([
			{ name: 'Voice A', lang: 'en-GB', default: false },
		]);
		const tts = track(
			createTTS({ synth, lang: 'en-GB', Utterance: FakeUtterance })
		);

		tts.speak({ username: 'alice', display_name: 'Alice', message: 'first' });
		tts.speak({ username: 'alice', display_name: 'Alice', message: 'second' });

		expect(synth.spoken).toHaveLength(1);
		expect(synth.spoken[0].text).toBe('Alice is now chatting with this voice.');

		synth.spoken[0].onend();
		jest.advanceTimersByTime(1000);
		expect(synth.spoken).toHaveLength(2);
		expect(synth.spoken[1].text).toBe('first');

		synth.spoken[1].onend();
		jest.advanceTimersByTime(1000);
		expect(synth.spoken).toHaveLength(3);
		expect(synth.spoken[2].text).toBe('second');
	});

	it('never enqueues a voice introduction for now: true calls', () => {
		const synth = createFakeSynth([
			{ name: 'Voice A', lang: 'en-GB', default: false },
		]);
		const tts = track(
			createTTS({ synth, lang: 'en-GB', Utterance: FakeUtterance })
		);

		tts.speak({ username: '_bot', message: 'immediate' }, { now: true });
		expect(synth.spoken).toHaveLength(1);
		expect(synth.spoken[0].text).toBe('immediate');

		synth.spoken[0].onend();
		jest.advanceTimersByTime(5000);
		expect(synth.spoken).toHaveLength(1);
	});

	it('replaces URLs ending in slashes or query punctuation', () => {
		const synth = createFakeSynth([
			{ name: 'Voice A', lang: 'en-GB', default: false },
		]);
		const tts = track(
			createTTS({ synth, lang: 'en-GB', Utterance: FakeUtterance })
		);

		tts.speak(
			{
				username: 'alice',
				message: 'check https://example.com/ and https://example.org/a?b=1!',
			},
			{ now: true }
		);

		expect(synth.spoken[0].text).toBe('check link and link');
	});

	it('handles prototype-key usernames without colliding', () => {
		const synth = createFakeSynth([
			{ name: 'Voice A', lang: 'en-GB', default: false },
		]);
		const tts = track(
			createTTS({ synth, lang: 'en-GB', Utterance: FakeUtterance })
		);

		tts.speak({
			username: 'constructor',
			display_name: 'constructor',
			message: 'hello',
		});

		expect(synth.spoken).toHaveLength(1);
		expect(synth.spoken[0].text).toBe(
			'constructor is now chatting with this voice.'
		);
		expect(synth.spoken[0].voice.name).toBe('Voice A');
	});

	it('recovers from a hung utterance via watchdog, cancels speech, and advances the queue', () => {
		const synth = createFakeSynth([
			{ name: 'Voice A', lang: 'en-GB', default: false },
		]);
		const tts = track(
			createTTS({ synth, lang: 'en-GB', Utterance: FakeUtterance })
		);

		tts.speak({ username: 'alice', display_name: 'Alice', message: 'next' });
		expect(synth.spoken).toHaveLength(1);

		// Simulate Chromium dropping onend/onerror
		jest.advanceTimersByTime(15000);
		expect(synth.cancel).toHaveBeenCalledTimes(1);
		expect(synth.spoken[0].onend).toBeNull();
		expect(synth.spoken[0].onerror).toBeNull();

		jest.advanceTimersByTime(1000);
		expect(synth.spoken).toHaveLength(2);
		expect(synth.spoken[1].text).toBe('next');
	});

	it('skips spam messages without introducing the sender or speaking, while invoking callback', () => {
		const synth = createFakeSynth([
			{ name: 'Voice A', lang: 'en-GB', default: false },
		]);
		const tts = track(
			createTTS({ synth, lang: 'en-GB', Utterance: FakeUtterance })
		);
		const cb = jest.fn();

		tts.speak(
			{
				username: 'fledglingemeraldv46a',
				display_name: 'fledglingemeraldv46a',
				message: 'Cheapest viewers twitchmax .Com (CHRISTMAS 20% PROMO)',
				is_first: true,
			},
			{ callback: cb }
		);

		expect(synth.speak).not.toHaveBeenCalled();
		jest.advanceTimersByTime(0);
		expect(cb).toHaveBeenCalledTimes(1);
	});

	it('still speaks trusted chatters and now: true calls even if message matches spam patterns', () => {
		const synth = createFakeSynth([
			{ name: 'Voice A', lang: 'en-GB', default: false },
		]);
		const tts = track(
			createTTS({ synth, lang: 'en-GB', Utterance: FakeUtterance })
		);
		const scamText = 'Cheapest viewers twitchmax .Com (CHRISTMAS 20% PROMO)';

		tts.speak(
			{
				username: 'mod_user',
				display_name: 'Mod',
				message: scamText,
				trusted: true,
			},
			{ now: false }
		);
		expect(synth.spoken).toHaveLength(1);
		expect(synth.spoken[0].text).toBe('Mod is now chatting with this voice.');

		tts.speak(
			{ username: '_system', display_name: 'System', message: scamText },
			{ now: true }
		);
		expect(synth.spoken).toHaveLength(2);
		expect(synth.spoken[1].text).toBe(scamText);
	});

	it('supports injecting a custom isSpam hook', () => {
		const synth = createFakeSynth([
			{ name: 'Voice A', lang: 'en-GB', default: false },
		]);
		const customIsSpam = jest.fn(chatter => chatter.message === 'blocked');
		const tts = track(
			createTTS({
				synth,
				lang: 'en-GB',
				Utterance: FakeUtterance,
				isSpam: customIsSpam,
			})
		);

		tts.speak({ username: 'alice', display_name: 'Alice', message: 'blocked' });
		expect(customIsSpam).toHaveBeenCalledTimes(1);
		expect(synth.speak).not.toHaveBeenCalled();

		tts.speak({ username: 'alice', display_name: 'Alice', message: 'ok' });
		expect(customIsSpam).toHaveBeenCalledTimes(2);
		expect(synth.spoken).toHaveLength(1);
	});
});
