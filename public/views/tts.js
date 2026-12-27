import QueryString from '/js/QueryString.js';
import { isSpam as defaultIsSpam } from '/views/spam.js';
import { shuffle } from '/views/utils.js';

// Browser based TTS, leveraging the SpeechSynthesis API
// https://developer.mozilla.org/en-US/docs/Web/API/SpeechSynthesis

const URL_RE = /\bhttps?:\/\/\S+/g;
const SPEECH_PAUSE = 1000;
const VOICES_DELAY = 50;
const MAX_VOICE_RETRIES = 20;

const _lang = /^[a-z]{2}(-[A-Z]{2})?$/.test(QueryString.get('lang'))
	? QueryString.get('lang')
	: (typeof navigator !== 'undefined' && navigator.languages?.[0]) || 'en-GB';

function noop() {}

function langMatch(targetLang, checkLang) {
	if (!targetLang || !checkLang) return false;
	return targetLang.includes('-')
		? checkLang === targetLang || checkLang === targetLang.replace('-', '_') // omg v.lang on mobile is en_US, while on desktop en-US 🤦
		: checkLang.startsWith(targetLang);
}

export function createTTS({
	synth = typeof window !== 'undefined' ? window.speechSynthesis : null,
	lang = _lang,
	Utterance = globalThis.SpeechSynthesisUtterance,
	isSpam = defaultIsSpam,
} = {}) {
	const voice_map = new Map();
	const speak_queue = [];
	const pending_voice_assignments = [];
	const active_utterances = new Set();
	const active_watchdogs = new Set();

	let all_voices = [];
	let voices = [];
	let acquire_voices_tries = MAX_VOICE_RETRIES;
	let voices_timer = null;
	let pause_timer = null;
	let listening_voices_changed = false;
	let warned_no_voices = false;
	let cur_voice_index = 0;
	let speaking = false;

	function removeVoicesChangedListener() {
		if (!synth || !listening_voices_changed) return;
		listening_voices_changed = false;
		if (typeof synth.removeEventListener === 'function') {
			synth.removeEventListener('voiceschanged', loadVoices);
		} else if (synth.onvoiceschanged === loadVoices) {
			synth.onvoiceschanged = null;
		}
	}

	function addVoicesChangedListener() {
		if (!synth || listening_voices_changed) return;
		listening_voices_changed = true;
		if (typeof synth.addEventListener === 'function') {
			synth.addEventListener('voiceschanged', loadVoices);
		} else {
			synth.onvoiceschanged = loadVoices;
		}
	}

	function getVoice(nameRe, targetLang) {
		const pool = all_voices.length ? all_voices : synth?.getVoices?.() || [];
		if (pool.length === 0) return undefined;

		let voice = pool.find(
			v => nameRe.test(v.name) && langMatch(targetLang, v.lang)
		);

		if (!voice) {
			voice = shuffle(
				pool.filter(v => v.default && langMatch(targetLang, v.lang))
			)[0];
		}

		if (!voice) {
			voice = shuffle(pool.filter(v => langMatch(targetLang, v.lang)))[0];
		}

		if (!voice && targetLang.includes('-')) {
			const baseLang = targetLang.split('-')[0];
			voice = shuffle(
				pool.filter(v => v.default && langMatch(baseLang, v.lang))
			)[0];
			if (!voice) {
				voice = shuffle(pool.filter(v => langMatch(baseLang, v.lang)))[0];
			}
		}

		if (!voice) {
			voice = pool.find(v => v.default) || pool[0];
		}

		console.log(`Voice Selected`, voice);
		return voice;
	}

	function loadVoices() {
		if (!synth || all_voices.length > 0) return;

		const loaded = synth.getVoices?.() || [];

		if (loaded.length <= 0) {
			addVoicesChangedListener();

			if (acquire_voices_tries > 0) {
				acquire_voices_tries--;
				voices_timer = clearTimeout(voices_timer);
				voices_timer = setTimeout(loadVoices, VOICES_DELAY);
			} else if (!warned_no_voices) {
				warned_no_voices = true;
				console.warn('Unable to get voices');
			}

			return;
		}

		voices_timer = clearTimeout(voices_timer);
		removeVoicesChangedListener();
		all_voices = loaded;

		while (pending_voice_assignments.length) {
			const {
				username,
				voiceNameRe,
				lang: targetLang,
			} = pending_voice_assignments.shift();
			const voice = getVoice(voiceNameRe, targetLang);
			console.log(
				`delayed voice assignment for ${username}:`,
				voice,
				voiceNameRe
			);
			if (voice) {
				voice_map.set(username, voice);
			}
		}

		voices = shuffle(all_voices.filter(v => langMatch(lang, v.lang)));

		if (voices.length <= 0 && lang.includes('-')) {
			voices = shuffle(
				all_voices.filter(v => langMatch(lang.split('-')[0], v.lang))
			);
		}

		if (voices.length <= 0) {
			voices = shuffle([...all_voices]);
		}

		// Assign Daniel UK as system voice
		if (!voice_map.has('_system')) {
			const systemVoice = getVoice(/^daniel/i, lang);
			if (systemVoice) {
				voice_map.set('_system', systemVoice);
			}
		}
	}

	function hasVoice(username) {
		return voice_map.has(username);
	}

	function assignUserVoice(
		username,
		{ voice, voiceNameRe, lang: targetLang } = {}
	) {
		const effectiveLang = targetLang || lang;

		if (voice) {
			voice_map.set(username, voice);
		} else if (voiceNameRe) {
			if (all_voices.length <= 0) {
				pending_voice_assignments.push({
					username,
					voiceNameRe,
					lang: effectiveLang,
				});
			} else {
				const selected = getVoice(voiceNameRe, effectiveLang);
				if (selected) {
					voice_map.set(username, selected);
				}
			}
		} else {
			console.warn(
				`assignUserVoice(): called with invalid parameters for user (${username})`
			);
		}
	}

	function getUserVoice(username) {
		let voice = voice_map.get(username);

		if (!voice && voices.length > 0) {
			voice = voices[cur_voice_index];
			cur_voice_index = (cur_voice_index + 1) % voices.length;
			assignUserVoice(username, { voice, lang });
		}

		return voice;
	}

	function speakNow(chatter) {
		if (!synth || !Utterance) {
			setTimeout(chatter.callback, 0);
			return;
		}

		const voice = getUserVoice(chatter.username);
		const text = (chatter.message || '').replace(URL_RE, 'link');
		const utterance = new Utterance(text);

		utterance.rate = chatter.rate ?? 1;

		if (voice) {
			utterance.voice = voice;
			console.log(
				`SpeechSynthesis: ${chatter.username} (as ${voice.name}): ${chatter.message}`
			);
		} else {
			console.log(`SpeechSynthesis: ${chatter.username}: ${chatter.message}`);
		}

		// Retain active utterances until completion so Chromium/WebKit cannot GC them mid-speech
		active_utterances.add(utterance);

		let done = false;
		const timeoutMs = Math.max(
			15000,
			Math.min(60000, text.length * 150 + 5000)
		);
		let watchdog;

		const finish = timedOut => {
			if (done) return;
			done = true;

			clearTimeout(watchdog);
			active_watchdogs.delete(watchdog);

			utterance.onend = null;
			utterance.onerror = null;
			active_utterances.delete(utterance);

			if (timedOut) {
				console.warn(
					`SpeechSynthesis watchdog fired for ${chatter.username}; cancelling stuck utterance`
				);
				try {
					synth.cancel();
				} catch (_err) {}
			}

			chatter.callback();
		};

		utterance.onend = () => finish(false);
		utterance.onerror = () => finish(false);

		watchdog = setTimeout(() => finish(true), timeoutMs);
		active_watchdogs.add(watchdog);

		try {
			synth.speak(utterance);
		} catch (_err) {
			finish(false);
		}
	}

	function speakNext() {
		if (speaking) return;
		if (speak_queue.length <= 0) return;

		speaking = true;

		const chatter = speak_queue.shift();
		const callback = chatter.callback;

		chatter.callback = () => {
			try {
				callback();
			} catch (_err) {}

			pause_timer = clearTimeout(pause_timer);
			pause_timer = setTimeout(() => {
				pause_timer = null;
				speaking = false;
				speakNext();
			}, SPEECH_PAUSE);
		};

		speakNow(chatter);
	}

	function speak(chatter, { now = false, callback = noop } = {}) {
		if (!chatter || !synth || voices.length <= 0) {
			setTimeout(callback, 0);
			return;
		}
		if (chatter.username == 'classictetrisbot') return;
		if (!now && isSpam?.(chatter)) {
			console.log(`SpeechSynthesis: skipping spam from ${chatter.username}`);
			setTimeout(callback, 0);
			return;
		}

		const shouldIntroduce = !now && !hasVoice(chatter.username);
		if (!now) {
			getUserVoice(chatter.username);
		}

		if (shouldIntroduce) {
			const displayName = chatter.display_name || chatter.username;
			speak_queue.push({
				...chatter,
				message: `${displayName} is now chatting with this voice.`,
				callback: noop,
			});
		}

		const augmented_chatter = {
			...chatter,
			callback,
		};

		if (now) {
			speakNow(augmented_chatter);
		} else {
			speak_queue.push(augmented_chatter);
			speakNext();
		}
	}

	function dispose() {
		voices_timer = clearTimeout(voices_timer);
		pause_timer = clearTimeout(pause_timer);
		for (const id of active_watchdogs) {
			clearTimeout(id);
		}
		active_watchdogs.clear();
		active_utterances.clear();
		removeVoicesChangedListener();
	}

	loadVoices();

	return {
		assignUserVoice,
		speak,
		dispose,
	};
}

const defaultTTS = createTTS();

export const assignUserVoice = defaultTTS.assignUserVoice;
export const speak = defaultTTS.speak;

export default speak;
