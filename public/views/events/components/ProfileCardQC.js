import {
	html,
	useState,
	useEffect,
	useRef,
} from '/vendor/preact-htm.standalone.mjs';

export const CARD_PRESETS = {
	ctwc23: { label: 'CTWC 23 (342×682)', width: 342, height: 682 },
	ctwc: { label: 'CTWC Classic (243×483)', width: 243, height: 483 },
	custom: { label: 'Custom', width: 342, height: 682 },
};

export function measureCardOverflow(iframe) {
	try {
		const doc = iframe?.contentDocument;
		if (!doc) return { issues: [], deltaPx: 0 };
		const frame = doc.querySelector('.frame');
		const twitch = doc.querySelector('#twitch');
		const container = doc.querySelector('.container');
		if (!frame) return { issues: [], deltaPx: 0 };

		const issues = [];
		let deltaPx = 0;

		if (frame.scrollHeight > frame.clientHeight + 1) {
			const diff = Math.ceil(frame.scrollHeight - frame.clientHeight);
			deltaPx = Math.max(deltaPx, diff);
			issues.push(`Vertical overflow (+${diff}px)`);
		}

		if (twitch && container) {
			const twitchRect = twitch.getBoundingClientRect();
			const sections = container.querySelectorAll('section');
			const last = sections[sections.length - 1];
			if (last) {
				const lastRect = last.getBoundingClientRect();
				const safeBottom = Math.min(
					twitchRect.top - 6,
					frame.clientHeight - 64
				);
				if (lastRect.bottom > safeBottom) {
					const overlap = Math.ceil(lastRect.bottom - safeBottom);
					deltaPx = Math.max(deltaPx, overlap);
					issues.push(`Collides with Twitch bar (+${overlap}px)`);
				}
			}
		}

		for (const el of doc.querySelectorAll(
			'section h1, section p, section dd'
		)) {
			if (el.scrollWidth > el.clientWidth + 2) {
				issues.push(
					`Horizontal clip: "${(el.textContent || '').trim().slice(0, 24)}"`
				);
				break;
			}
		}

		const loginEl = doc.querySelector('#twitch .login');
		if (loginEl && loginEl.scrollWidth > loginEl.clientWidth + 2) {
			issues.push('Twitch login clips at min font size');
		}

		return { issues, deltaPx };
	} catch (_err) {
		return { issues: [], deltaPx: 0 };
	}
}

export function ProfileCardQC({
	playerId,
	draft,
	presetKey,
	customWidth,
	customHeight,
	onPresetChange,
	onCustomSizeChange,
	onOverflowMeasured,
}) {
	const iframeRef = useRef(null);
	const [preview, setPreview] = useState({
		srcdoc: '',
		seq: 0,
		playerId: null,
	});
	const [showSafeZone, setShowSafeZone] = useState(true);
	const [result, setResult] = useState({ issues: [], deltaPx: 0 });
	const fetchTimerRef = useRef(null);
	const measureTimerRef = useRef(null);
	const abortRef = useRef(null);
	const reqSeqRef = useRef(0);
	const loadedSeqRef = useRef(0);
	const activePlayerIdRef = useRef(playerId);
	activePlayerIdRef.current = playerId;

	const preset = CARD_PRESETS[presetKey] || CARD_PRESETS.ctwc23;
	const width =
		presetKey === 'custom'
			? Math.max(150, Number(customWidth) || 342)
			: preset.width;
	const height =
		presetKey === 'custom'
			? Math.max(200, Number(customHeight) || 682)
			: preset.height;

	function clearMeasureTimer() {
		if (measureTimerRef.current) {
			clearTimeout(measureTimerRef.current);
			measureTimerRef.current = null;
		}
	}

	useEffect(() => {
		return () => {
			if (fetchTimerRef.current) clearTimeout(fetchTimerRef.current);
			clearMeasureTimer();
			abortRef.current?.abort();
		};
	}, []);

	useEffect(() => {
		if (!draft) return;
		if (fetchTimerRef.current) clearTimeout(fetchTimerRef.current);
		clearMeasureTimer();
		abortRef.current?.abort();

		const seq = ++reqSeqRef.current;
		const targetPlayerId = playerId;

		fetchTimerRef.current = setTimeout(async () => {
			const controller = new AbortController();
			abortRef.current = controller;
			try {
				const res = await fetch('/events/api/profile-card/preview', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(draft),
					signal: controller.signal,
				});
				if (!res.ok) return;
				const htmlText = await res.text();
				if (seq !== reqSeqRef.current) return;
				setPreview({ srcdoc: htmlText, seq, playerId: targetPlayerId });
			} catch (_err) {
				// ignore aborted or transient preview requests
			}
		}, 150);

		return () => {
			if (fetchTimerRef.current) clearTimeout(fetchTimerRef.current);
			abortRef.current?.abort();
		};
	}, [draft, playerId]);

	function handleIframeLoad() {
		const iframe = iframeRef.current;
		if (!iframe) return;
		const loadSeq = preview.seq;
		const loadPlayerId = preview.playerId;
		loadedSeqRef.current = loadSeq;
		clearMeasureTimer();

		const runCheck = () => {
			if (loadSeq !== loadedSeqRef.current || loadSeq !== reqSeqRef.current) {
				return;
			}
			if (String(loadPlayerId) !== String(activePlayerIdRef.current)) {
				return;
			}
			const measured = measureCardOverflow(iframe);
			setResult(measured);
			onOverflowMeasured?.(measured, loadPlayerId);
		};

		const fontsReady = iframe.contentDocument?.fonts?.ready;
		if (fontsReady) {
			fontsReady
				.then(() => {
					if (
						loadSeq !== loadedSeqRef.current ||
						loadSeq !== reqSeqRef.current
					) {
						return;
					}
					measureTimerRef.current = setTimeout(runCheck, 160);
				})
				.catch(() => {
					measureTimerRef.current = setTimeout(runCheck, 200);
				});
		} else {
			measureTimerRef.current = setTimeout(runCheck, 200);
		}
	}

	useEffect(() => {
		const iframe = iframeRef.current;
		if (!iframe?.contentDocument?.querySelector('.frame')) return;
		const resizeSeq = reqSeqRef.current;
		const resizePlayerId = preview.playerId;
		if (resizeSeq !== preview.seq) return;
		clearMeasureTimer();
		measureTimerRef.current = setTimeout(() => {
			if (resizeSeq !== reqSeqRef.current) return;
			if (String(resizePlayerId) !== String(activePlayerIdRef.current)) return;
			const measured = measureCardOverflow(iframe);
			setResult(measured);
			onOverflowMeasured?.(measured, resizePlayerId);
		}, 120);
		return clearMeasureTimer;
	}, [width, height]);

	return html`
		<div>
			<div
				class="is-flex is-flex-wrap-wrap is-align-items-center mb-2"
				style="gap: 0.4rem"
			>
				<div class="select is-small">
					<select
						value=${presetKey}
						onChange=${e => onPresetChange(e.target.value)}
					>
						${Object.entries(CARD_PRESETS).map(
							([k, p]) => html`<option key=${k} value=${k}>${p.label}</option>`
						)}
					</select>
				</div>

				${
					presetKey === 'custom' &&
					html`
						<input
							class="input is-small ntc-mono"
							style="width: 68px"
							type="number"
							value=${width}
							onInput=${e => onCustomSizeChange(e.target.value, height)}
						/>
						<span class="is-size-7">×</span>
						<input
							class="input is-small ntc-mono"
							style="width: 68px"
							type="number"
							value=${height}
							onInput=${e => onCustomSizeChange(width, e.target.value)}
						/>
					`
				}

				<label class="checkbox is-size-7 ml-1">
					<input
						type="checkbox"
						class="mr-1"
						checked=${showSafeZone}
						onChange=${e => setShowSafeZone(e.target.checked)}
					/>
					Safe Zone
				</label>

				${
					result.issues.length > 0
						? html`<span class="tag is-danger is-small">
								OVERFLOW ${result.deltaPx ? `+${result.deltaPx}px` : ''}
							</span>`
						: html`<span class="tag is-success is-light is-small">OK</span>`
				}
			</div>

			${
				result.issues.length > 0 &&
				html`<div
					class="notification is-danger is-light is-size-7 py-1 px-2 mb-2"
				>
					${result.issues.join(' · ')}
				</div>`
			}

			<div
				class="ntc-card-preview-frame"
				style=${`width: ${width}px; height: ${height}px; overflow: hidden`}
			>
				<iframe
					ref=${iframeRef}
					title="Profile Card Preview"
					scrolling="no"
					srcdoc=${preview.srcdoc}
					onLoad=${handleIframeLoad}
					style=${`width: ${width}px; height: ${height}px; border: 0; display: block; overflow: hidden`}
				></iframe>
				${showSafeZone && html`<div class="ntc-safe-zone-line"></div>`}
			</div>
		</div>
	`;
}
