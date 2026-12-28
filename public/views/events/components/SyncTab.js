import { html, useState, useEffect } from '/vendor/preact-htm.standalone.mjs';

const APPS_SCRIPT_TEMPLATE = `// Paste into Extensions > Apps Script inside your tournament Google Sheet
// Deploy > New deployment > Web app (Execute as: Me, Access: Anyone)
const SHARED_SECRET = ''; // Optional: must match Event Console

function doPost(e) {
  const data = JSON.parse(e.postData.contents || '{}');
  if (SHARED_SECRET && data.secret !== SHARED_SECRET) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: 'Unauthorized' })).setMimeType(ContentService.MimeType.JSON);
  }
  if (data.action === 'test') {
    return ContentService.createTextOutput(JSON.stringify({ ok: true, test: true })).setMimeType(ContentService.MimeType.JSON);
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  writeTab(ss, 'NTC_Standings', data.standings, ['rank','display_name','country_code','primary_value','kicker','highest_score','valid_games']);
  writeTab(ss, 'NTC_Qual_Log', data.scores, ['datetime','round_name','station_id','display_name','start_level','score','status','source','notes']);
  return ContentService.createTextOutput(JSON.stringify({ ok: true })).setMimeType(ContentService.MimeType.JSON);
}

function writeTab(ss, name, rows, cols) {
  if (!Array.isArray(rows)) return;
  const sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  sheet.clearContents();
  const matrix = [cols, ...rows.map(r => cols.map(c => r[c] ?? ''))];
  sheet.getRange(1, 1, matrix.length, cols.length).setValues(matrix);
}`;

export function SyncTab({ state, api, onNotify, onError }) {
	const event = state.activeEvent;
	const [url, setUrl] = useState(event?.config?.webhook?.url || '');
	const [secret, setSecret] = useState(event?.config?.webhook?.secret || '');
	const [showSecret, setShowSecret] = useState(false);
	const [busy, setBusy] = useState(false);
	const [pushStatus, setPushStatus] = useState(null);
	const [copiedKey, setCopiedKey] = useState('');

	useEffect(() => {
		setUrl(event?.config?.webhook?.url || '');
		setSecret('');
	}, [event?.id, event?.config?.webhook?.url]);

	if (!event) {
		return html`<div class="ntc-panel-card p-5 has-text-grey-light">
			Create or select an event to configure Google Sheets sync and exports.
		</div>`;
	}

	async function saveWebhook() {
		try {
			const webhook = secret ? { url, secret } : { url };
			await api.patch(`/events/api/events/${event.id}`, {
				config: { webhook },
			});
			setSecret('');
			onNotify?.('Webhook settings saved');
		} catch (err) {
			onError?.(err.message || 'Failed to save webhook settings');
		}
	}

	async function pushSheet(test = false) {
		setBusy(true);
		setPushStatus(null);
		try {
			const payload = secret ? { url, secret, test } : { url, test };
			const res = await api.post(
				`/events/api/events/${event.id}/push-sheet`,
				payload
			);
			setPushStatus({
				ok: true,
				text: `${test ? 'Test OK' : 'Pushed'} at ${new Date(res.pushed_at).toLocaleTimeString()} (${res.counts.standings} standings, ${res.counts.scores} scores, ${res.counts.roster} roster) · HTTP ${res.statusCode}`,
			});
		} catch (err) {
			setPushStatus({ ok: false, text: `Push failed: ${err.message}` });
		} finally {
			setBusy(false);
		}
	}

	async function copyTsv(dataset) {
		try {
			const res = await fetch(
				`/events/api/events/${event.id}/export/${dataset}?format=tsv`
			);
			if (!res.ok) {
				throw new Error(`Export failed (${res.status})`);
			}
			const text = await res.text();
			await navigator.clipboard.writeText(text);
			const rowCount = Math.max(0, text.trim().split('\n').length - 1);
			setCopiedKey(`${dataset}:${rowCount}`);
			setTimeout(() => setCopiedKey(''), 2000);
		} catch (err) {
			setPushStatus({ ok: false, text: `Copy failed: ${err.message}` });
		}
	}

	return html`
		<div class="columns">
			<div class="column">
				<div class="ntc-panel-card p-4">
					<h2 class="title is-5 mb-3">Google Sheets Webhook Push</h2>
					<p class="is-size-7 has-text-grey-light mb-3">
						Pushes outbound from your local server to a Google Apps Script Web
						App. Bracket tabs and formulas stay untouched.
					</p>

					<div class="field">
						<label class="label is-small">Apps Script Web App URL</label>
						<input
							class="input is-small ntc-mono"
							type="url"
							placeholder="https://script.google.com/macros/s/.../exec"
							value=${url}
							onInput=${e => setUrl(e.target.value)}
						/>
					</div>

					<div class="field">
						<label class="label is-small">Shared Secret (optional)</label>
						<div class="field has-addons">
							<div class="control is-expanded">
								<input
									class="input is-small ntc-mono"
									type=${showSecret ? 'text' : 'password'}
									placeholder=${event?.config?.webhook?.has_secret ? 'Secret saved (enter to replace)' : 'Optional shared secret'}
									value=${secret}
									onInput=${e => setSecret(e.target.value)}
								/>
							</div>
							<div class="control">
								<button
									type="button"
									class="button is-small is-dark"
									onClick=${() => setShowSecret(!showSecret)}
								>
									${showSecret ? 'Hide' : 'Show'}
								</button>
							</div>
						</div>
					</div>

					<div class="buttons mt-3">
						<button
							type="button"
							class="button is-small is-dark"
							onClick=${saveWebhook}
						>
							Save Config
						</button>
						<button
							type="button"
							class="button is-small is-info is-light"
							disabled=${busy || !url}
							onClick=${() => pushSheet(true)}
						>
							Test Connection
						</button>
						<button
							type="button"
							class=${`button is-small is-primary ${busy ? 'is-loading' : ''}`}
							disabled=${busy || !url}
							onClick=${() => pushSheet(false)}
						>
							Push Now
						</button>
					</div>

					${
						pushStatus &&
						html`<div
							class=${`notification is-small py-2 px-3 ${pushStatus.ok ? 'is-success is-light' : 'is-danger is-light'}`}
						>
							${pushStatus.text}
						</div>`
					}

					<details class="mt-4">
						<summary class="is-size-7 has-text-info" style="cursor: pointer">
							Show copy-paste Apps Script template
						</summary>
						<pre
							class="is-size-7 ntc-mono mt-2 p-2"
							style="background: #0d1117; border-radius: 4px; overflow-x: auto"
						>
${APPS_SCRIPT_TEMPLATE}</pre>
					</details>
				</div>
			</div>

			<div class="column">
				<div class="ntc-panel-card p-4">
					<h2 class="title is-5 mb-3">Offline Export & Clipboard</h2>
					<p class="is-size-7 has-text-grey-light mb-4">
						Works with zero internet connection. Paste TSV directly into Google
						Sheets or Excel.
					</p>

					${['standings', 'scores', 'roster'].map(ds => {
						const label = ds.charAt(0).toUpperCase() + ds.slice(1);
						const isCopied = copiedKey.startsWith(`${ds}:`);
						const count = isCopied ? copiedKey.split(':')[1] : '';
						return html`
							<div
								key=${ds}
								class="is-flex is-align-items-center is-justify-content-space-between py-2"
								style="border-bottom: 1px solid rgba(255,255,255,0.08)"
							>
								<span class="has-text-weight-semibold">${label}</span>
								<div class="buttons mb-0">
									<button
										type="button"
										class="button is-small is-info is-light"
										onClick=${() => copyTsv(ds)}
									>
										${isCopied ? `Copied ${count} rows` : 'Copy TSV'}
									</button>
									<a
										class="button is-small is-dark"
										href=${`/events/api/events/${event.id}/export/${ds}?format=csv`}
									>
										CSV ↓
									</a>
								</div>
							</div>
						`;
					})}

					<div class="mt-4">
						<a
							class="button is-small is-dark is-fullwidth"
							href=${`/events/api/events/${event.id}/export/all?format=json`}
						>
							Download Full Event JSON Backup ↓
						</a>
					</div>
				</div>
			</div>
		</div>
	`;
}
