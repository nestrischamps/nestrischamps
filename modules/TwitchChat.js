import { ChatClient } from '@twurple/chat';
import config from '../modules/config.js';

export function isSpam(msg) {
	if (/bigfollows\s*.\s*com/i.test(msg)) return true;

	return /become famous/i.test(msg) && /buy/i.test(msg);
}

function isTrustedChatter(userInfo) {
	return Boolean(
		userInfo?.isBroadcaster ||
		userInfo?.isMod ||
		userInfo?.isVip ||
		userInfo?.isFounder ||
		userInfo?.isSubscriber
	);
}

function channelToLinear(value) {
	const srgb = value / 255;
	return srgb <= 0.03928 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
}

function relativeLuminance(r, g, b) {
	return (
		0.2126 * channelToLinear(r) +
		0.7152 * channelToLinear(g) +
		0.0722 * channelToLinear(b)
	);
}

function parseHexColor(color) {
	if (typeof color !== 'string') return null;
	const trimmed = color.trim();
	let match = trimmed.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
	if (match) {
		return [
			parseInt(match[1], 16),
			parseInt(match[2], 16),
			parseInt(match[3], 16),
		];
	}
	match = trimmed.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i);
	if (match) {
		return [
			parseInt(match[1] + match[1], 16),
			parseInt(match[2] + match[2], 16),
			parseInt(match[3] + match[3], 16),
		];
	}
	return null;
}

function toHexColor(r, g, b) {
	const hex = n => n.toString(16).padStart(2, '0');
	return `#${hex(r)}${hex(g)}${hex(b)}`;
}

export function normalizeChatColor(color, minLuminance = 0.22) {
	const rgb = parseHexColor(color);
	if (!rgb) return null;

	const [r, g, b] = rgb;
	if (relativeLuminance(r, g, b) >= minLuminance) {
		return color;
	}

	let lo = 0;
	let hi = 1;
	let blended = rgb;

	for (let i = 0; i < 12; i++) {
		const t = (lo + hi) / 2;
		const nr = Math.round(r + (255 - r) * t);
		const ng = Math.round(g + (255 - g) * t);
		const nb = Math.round(b + (255 - b) * t);
		if (relativeLuminance(nr, ng, nb) >= minLuminance) {
			blended = [nr, ng, nb];
			hi = t;
		} else {
			lo = t;
		}
	}

	return toHexColor(blended[0], blended[1], blended[2]);
}

export class TwitchChat {
	constructor() {
		this.channels = new Map();
		this.client = null;
		this.registered = false;
	}

	_createChatClient(channelsFn) {
		return new ChatClient({
			channels: channelsFn,
			logger: {
				minLevel: 'info',
			},
		});
	}

	subscribe(channel, user) {
		if (!config.get('auth.twitch.chat_enabled') || !channel) return;

		const ch = channel.toLowerCase();
		let users = this.channels.get(ch);
		const isNewChannel = !users;

		if (isNewChannel) {
			users = new Set();
			this.channels.set(ch, users);
		}
		users.add(user);

		if (!this.client) {
			this._connect();
		} else if (isNewChannel && this.registered) {
			Promise.resolve(this.client.join(ch)).catch(err => {
				console.warn(`TWITCH: failed to join ${ch}:`, err?.message || err);
			});
		}
	}

	unsubscribe(channel, user) {
		if (!channel) return;

		const ch = channel.toLowerCase();
		const users = this.channels.get(ch);
		if (!users) return;

		users.delete(user);
		if (users.size > 0) return;

		this.channels.delete(ch);

		if (this.client && this.registered) {
			this.client.part(ch);
		}

		if (this.channels.size === 0) {
			this.disconnect();
		}
	}

	disconnect() {
		if (!this.client) return;

		this.client.quit();
		this.client = null;
		this.registered = false;
	}

	_normalizeChannel(channel) {
		return (channel || '').replace(/^#/, '').toLowerCase();
	}

	_broadcast(channel, payload) {
		const users = this.channels.get(this._normalizeChannel(channel));
		if (!users) return;

		const isMessage = payload[0] === 'message';

		for (const user of users) {
			user.private_room.sendToViews(payload);
			if (isMessage && user.producer?.wantsTts()) {
				user.producer.send(payload);
			}
		}
	}

	_broadcastChannelNotice(channel, makeMessage) {
		const ch = this._normalizeChannel(channel);
		const users = this.channels.get(ch);
		if (!users) return;

		for (const user of users) {
			const payload = [
				'message',
				{
					user: ch,
					username: ch,
					display_name: user.display_name || ch,
					message: makeMessage(),
				},
			];
			user.private_room.sendToViews(payload);
			if (user.producer?.wantsTts()) {
				user.producer.send(payload);
			}
		}
	}

	_connect() {
		const client = this._createChatClient(() => [...this.channels.keys()]);
		this.client = client;
		this.registered = false;

		client.onConnect(() => {
			console.log('TWITCH: shared chat client connected');
		});

		client.onAuthenticationSuccess(() => {
			this.registered = true;
		});

		client.onDisconnect((manually, reason) => {
			this.registered = false;
			if (!manually) {
				console.warn(
					'TWITCH: shared chat client disconnected:',
					reason?.message || reason
				);
			}
		});

		client.onJoinFailure((ch, reason) => {
			console.warn(`TWITCH: failed to join ${ch}: ${reason}`);
		});

		client.onMessage((channel, user, message, msg) => {
			if (isSpam(message)) return;

			this._broadcast(channel, [
				'message',
				{
					id: msg?.id || null,
					user,
					username: user,
					display_name: msg?.userInfo?.displayName || user,
					color: normalizeChatColor(msg?.userInfo?.color),
					message: message || '',
					...(isTrustedChatter(msg?.userInfo) ? { trusted: true } : {}),
					...(msg?.isFirst ? { is_first: true } : {}),
				},
			]);
		});

		client.onAction((channel, user, message, msg) => {
			if (isSpam(message)) return;

			this._broadcast(channel, [
				'message',
				{
					id: msg?.id || null,
					user,
					username: user,
					display_name: msg?.userInfo?.displayName || user,
					color: normalizeChatColor(msg?.userInfo?.color),
					message: message || '',
					action: true,
					...(isTrustedChatter(msg?.userInfo) ? { trusted: true } : {}),
					...(msg?.isFirst ? { is_first: true } : {}),
				},
			]);
		});

		client.onSub((channel, user, subInfo) => {
			this._broadcastChannelNotice(
				channel,
				() =>
					`Thanks to ${subInfo?.displayName || user} for subscribing to the channel!`
			);
		});

		client.onResub((channel, user, subInfo) => {
			const months = subInfo?.months || 1;
			const noun = months === 1 ? 'month' : 'months';
			this._broadcastChannelNotice(
				channel,
				() =>
					`Thanks to ${subInfo?.displayName || user} for resubscribing (${months} ${noun})!`
			);
		});

		client.onCommunitySub((channel, _user, subInfo) => {
			const gifter = subInfo?.gifterDisplayName || 'An anonymous gifter';
			const count = subInfo?.count || 1;
			const noun = count === 1 ? 'sub' : 'subs';
			this._broadcastChannelNotice(
				channel,
				() => `${gifter} gifted ${count} ${noun} to the community!`
			);
		});

		client.onRaid((channel, user, raidInfo) => {
			this._broadcast(channel, [
				'message',
				{
					user,
					username: user,
					display_name: raidInfo.displayName,
					message: `Woohoo! ${raidInfo.displayName} is raiding with a party of ${raidInfo.viewerCount}. Thanks for the raid ${raidInfo.displayName}!`,
				},
			]);
		});

		client.onMessageRemove((channel, messageId) => {
			this._broadcast(channel, ['removeMessage', messageId]);
		});

		client.onTimeout((channel, user) => {
			this._broadcast(channel, ['removeUserMessages', user]);
		});

		client.onBan((channel, user) => {
			this._broadcast(channel, ['removeUserMessages', user]);
		});

		client.onChatClear(channel => {
			this._broadcast(channel, ['clearChat']);
		});

		client.connect();
	}
}

export default new TwitchChat();
