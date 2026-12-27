import { html, useState, useRef } from '/vendor/preact-htm.standalone.mjs';
import { formatCountdown, getLiveRemainingSec } from '../store.js';

export function HeaderBar({
	state,
	activeTab,
	onTabChange,
	onSelectEvent,
	onCreateEvent,
	onError,
	hasPin = false,
	onClearPin = null,
	presets,
	nowMs,
}) {
	const dialogRef = useRef(null);
	const [name, setName] = useState('');
	const [durationMin, setDurationMin] = useState(60);
	const [presetKey, setPresetKey] = useState('ctwc_999k');
	const [copied, setCopied] = useState(false);

	const { events, activeEvent, wave, stations, overflowMap, pendingPBs } =
		state;
	const onlineCount = stations.filter(s => s.connected).length;
	const playingCount = stations.filter(s => s.in_game).length;
	const activeStationCount = Math.max(
		8,
		stations.filter(s => s.connected || s.assigned_player).length
	);
	const overflowCount = Object.values(overflowMap).filter(
		r => r && r.issues?.length > 0
	).length;
	const pbCount = pendingPBs.length;

	const waveRemaining = getLiveRemainingSec(null, wave, nowMs);
	let waveTagClass = 'tag is-dark ntc-mono';
	let waveLabel = 'No Active Wave';
	if (wave.status === 'running') {
		if (waveRemaining !== null && waveRemaining <= 0) {
			waveTagClass = 'tag is-danger ntc-mono ntc-wave-overtime';
			waveLabel = `${wave.name || 'WAVE'} · OVERTIME ${formatCountdown(waveRemaining)}`;
		} else if (waveRemaining !== null && waveRemaining < 300) {
			waveTagClass = 'tag is-warning ntc-mono';
			waveLabel = `${wave.name || 'WAVE'} · ${formatCountdown(waveRemaining)}`;
		} else {
			waveTagClass = 'tag is-success ntc-mono';
			waveLabel = `${wave.name || 'WAVE'} · ${formatCountdown(waveRemaining)}`;
		}
	} else if (wave.status === 'paused') {
		waveTagClass = 'tag is-warning is-light ntc-mono';
		waveLabel = `${wave.name || 'WAVE'} · PAUSED ${formatCountdown(waveRemaining)}`;
	} else if (wave.status === 'grace') {
		waveTagClass = 'tag is-info ntc-mono';
		waveLabel = `${wave.name || 'WAVE'} · FINISHING`;
	} else if (wave.status === 'ended') {
		waveTagClass = 'tag is-dark ntc-mono';
		waveLabel = `${wave.name || 'WAVE'} · ENDED`;
	}

	const venueUrl = activeEvent
		? `${window.location.origin}/view/qual/${encodeURIComponent(activeEvent.slug)}`
		: '';

	function copyVenueUrl() {
		if (!venueUrl) return;
		navigator.clipboard?.writeText(venueUrl).then(() => {
			setCopied(true);
			setTimeout(() => setCopied(false), 1800);
		});
	}

	async function submitCreateEvent(e) {
		e.preventDefault();
		const cleanName = name.trim();
		if (!cleanName) return;
		const preset = presets[presetKey] || presets.ctwc_999k;
		const config = {
			wave_duration_sec: Math.max(60, Number(durationMin || 60) * 60),
			mode: preset.mode,
			...(preset.threshold_kicker
				? { threshold_kicker: preset.threshold_kicker }
				: {}),
			...(preset.tiered_points ? { tiered_points: preset.tiered_points } : {}),
			...(preset.top_n ? { top_n: preset.top_n } : {}),
		};
		try {
			await onCreateEvent({ name: cleanName, config });
			setName('');
			dialogRef.current?.close();
		} catch (err) {
			onError?.(err.message || 'Failed to create event');
		}
	}

	return html`
		<header class="ntc-header px-4 py-2">
			<div
				class="is-flex is-flex-wrap-wrap is-align-items-center is-justify-content-space-between"
				style="gap: 0.6rem"
			>
				<div
					class="is-flex is-flex-wrap-wrap is-align-items-center"
					style="gap: 0.5rem"
				>
					<span class="has-text-weight-bold is-size-5 has-text-white"
						>Event Console</span
					>

					${
						(events.length > 0 || activeTab !== 'roster') &&
						html`
							<div class="select is-small">
								<select
									data-testid="event-selector"
									value=${activeEvent ? String(activeEvent.id) : ''}
									onChange=${e => {
										if (e.target.value) onSelectEvent(e.target.value);
									}}
								>
									${
										events.length === 0 &&
										html`<option value="">No events yet</option>`
									}
									${events.map(
										ev =>
											html`<option key=${ev.id} value=${String(ev.id)}>
												${ev.name}${ev.status === 'active' ? ' (active)' : ''}
											</option>`
									)}
								</select>
							</div>

							<button
								type="button"
								class="button is-small is-primary"
								data-testid="new-event-btn"
								onClick=${() => {
									if (dialogRef.current && !dialogRef.current.open) {
										dialogRef.current.showModal();
									}
								}}
							>
								+ New
							</button>
						`
					}
					${
						(Boolean(activeEvent) || activeTab === 'ops') &&
						html`
							<button
								type="button"
								class=${waveTagClass}
								style="border: 0; cursor: pointer"
								data-testid="wave-pill"
								onClick=${() => onTabChange('ops')}
							>
								${waveLabel}
							</button>

							<span class="tag is-dark ntc-mono" data-testid="station-pill">
								${onlineCount}/${activeStationCount} Online · ${playingCount}
								Live
							</span>
						`
					}
				</div>

				<div
					class="is-flex is-flex-wrap-wrap is-align-items-center"
					style="gap: 0.5rem"
				>
					<a href="/room/admin" class="button is-small is-dark">Match Admin</a>
					${
						hasPin &&
						state.pin &&
						html`<button
							type="button"
							class="button is-small is-dark"
							onClick=${() => onClearPin?.()}
						>
							Change PIN
						</button>`
					}
					${
						activeEvent &&
						html`
							<a
								href=${`/view/qual/${encodeURIComponent(activeEvent.slug)}`}
								target="_blank"
								rel="noopener noreferrer"
								class="button is-small is-dark"
								>Venue Board ↗</a
							>
							<button
								type="button"
								class="button is-small is-dark"
								onClick=${copyVenueUrl}
							>
								${copied ? 'Copied!' : 'Copy URL'}
							</button>
						`
					}

					<div class="buttons has-addons mb-0" role="tablist">
						<button
							type="button"
							class=${`button is-small ${activeTab === 'roster' ? 'is-info' : 'is-dark'}`}
							data-testid="tab-roster"
							onClick=${() => onTabChange('roster')}
						>
							Roster
							${
								overflowCount > 0
									? html`<span class="tag is-danger is-rounded ml-1"
											>${overflowCount}</span
										>`
									: pbCount > 0
										? html`<span class="tag is-warning is-rounded ml-1"
												>${pbCount}</span
											>`
										: null
							}
						</button>
						<button
							type="button"
							class=${`button is-small ${activeTab === 'ops' ? 'is-info' : 'is-dark'}`}
							data-testid="tab-ops"
							onClick=${() => onTabChange('ops')}
						>
							Qualifier Ops
						</button>
						<button
							type="button"
							class=${`button is-small ${activeTab === 'standings' ? 'is-info' : 'is-dark'}`}
							data-testid="tab-standings"
							onClick=${() => onTabChange('standings')}
						>
							Standings
						</button>
						<button
							type="button"
							class=${`button is-small ${activeTab === 'sync' ? 'is-info' : 'is-dark'}`}
							data-testid="tab-sync"
							onClick=${() => onTabChange('sync')}
						>
							Sync & Export
						</button>
					</div>
				</div>
			</div>

			<dialog ref=${dialogRef} class="ntc-dialog">
				<form class="p-4" onSubmit=${submitCreateEvent}>
					<h3 class="title is-5 mb-3">Create Event</h3>
					<div class="field">
						<label class="label is-small">Event Name</label>
						<input
							class="input is-small"
							type="text"
							placeholder="CTWC Regional 2026"
							value=${name}
							onInput=${e => setName(e.target.value)}
							required
						/>
					</div>
					<div class="columns is-mobile">
						<div class="column">
							<div class="field">
								<label class="label is-small">Default Wave (min)</label>
								<input
									class="input is-small"
									type="number"
									min="1"
									max="600"
									value=${durationMin}
									onInput=${e => setDurationMin(e.target.value)}
								/>
							</div>
						</div>
						<div class="column">
							<div class="field">
								<label class="label is-small">Qualification Rule</label>
								<div class="select is-small is-fullwidth">
									<select
										value=${presetKey}
										onChange=${e => setPresetKey(e.target.value)}
									>
										${Object.entries(presets).map(
											([k, p]) =>
												html`<option key=${k} value=${k}>${p.label}</option>`
										)}
									</select>
								</div>
							</div>
						</div>
					</div>
					<div
						class="is-flex is-justify-content-flex-end mt-4"
						style="gap: 0.5rem"
					>
						<button
							type="button"
							class="button is-small is-dark"
							onClick=${() => dialogRef.current?.close()}
						>
							Cancel
						</button>
						<button type="submit" class="button is-small is-primary">
							Create & Activate
						</button>
					</div>
				</form>
			</dialog>
		</header>
	`;
}
