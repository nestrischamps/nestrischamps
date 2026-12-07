/**
 * Builds normalized `<option>` descriptors for a slot's Producer `<select>`.
 * Always includes `- Unassigned -` first, deduplicates by producer ID, and
 * appends an `(Offline)` fallback option if the currently assigned player is
 * missing from `sortedProducers`.
 * @param {Array<{ id: string|number, login?: string, display_name?: string }>} sortedProducers
 * @param {Map<string|number, number>} assignedIds
 * @param {{ id?: string|number, login?: string, display_name?: string }|null|undefined} currentPlayer
 * @returns {Array<{ value: string, label: string }>}
 */
export function buildProducerOptions(
	sortedProducers,
	assignedIds,
	currentPlayer
) {
	const options = [{ value: '', label: '- Unassigned -' }];
	const currentId = currentPlayer?.id ? String(currentPlayer.id) : '';
	const seenIds = new Set();

	for (const p of sortedProducers) {
		const pId = String(p.id);
		if (seenIds.has(pId)) continue;
		seenIds.add(pId);
		const baseName = p.login || p.display_name || pId;
		const count = assignedIds.get(pId) ?? assignedIds.get(p.id) ?? 0;
		const assignedElsewhere = count > 0 && (currentId !== pId || count > 1);
		const label = assignedElsewhere ? `${baseName} (Assigned)` : baseName;
		options.push({ value: pId, label });
	}

	if (currentId && !seenIds.has(currentId)) {
		const fallbackName =
			currentPlayer.login || currentPlayer.display_name || currentId;
		options.push({ value: currentId, label: `${fallbackName} (Offline)` });
	}

	return options;
}

function defaultCreateOption(value, label) {
	const opt = document.createElement('option');
	opt.value = value;
	opt.textContent = label;
	return opt;
}

/**
 * Reconciles `<option>` nodes keyed by `value` inside a `<select>`, then syncs
 * `selectedIndex` to `selectedValue` (falling back to `''` or `-1`) so an
 * out-of-sync `selectedIndex === -1` state always recovers cleanly.
 * @param {HTMLSelectElement} selectEl
 * @param {Array<{ value: string, label: string }>} nextOptions
 * @param {string|number|null|undefined} selectedValue
 * @param {(value: string, label: string) => HTMLOptionElement} [createOption]
 */
export function reconcileSelectOptions(
	selectEl,
	nextOptions,
	selectedValue,
	createOption = defaultCreateOption
) {
	const nextValueSet = new Set(nextOptions.map(o => o.value));
	const existingByValue = new Map();

	for (const opt of Array.from(selectEl.options)) {
		if (!nextValueSet.has(opt.value) || existingByValue.has(opt.value)) {
			opt.remove();
		} else {
			existingByValue.set(opt.value, opt);
		}
	}

	for (let i = 0; i < nextOptions.length; i++) {
		const next = nextOptions[i];
		let opt = existingByValue.get(next.value);
		if (opt) {
			if (opt.textContent !== next.label) {
				opt.textContent = next.label;
			}
		} else {
			opt = createOption(next.value, next.label);
			existingByValue.set(next.value, opt);
		}

		const currentAtI = selectEl.options[i] || null;
		if (currentAtI !== opt) {
			if (currentAtI) {
				selectEl.insertBefore(opt, currentAtI);
			} else {
				selectEl.append(opt);
			}
		}
	}

	const target = String(selectedValue ?? '');
	let resolvedIdx = nextOptions.findIndex(o => o.value === target);
	if (resolvedIdx === -1) {
		resolvedIdx = nextOptions.findIndex(o => o.value === '');
	}
	if (selectEl.selectedIndex !== resolvedIdx) {
		selectEl.selectedIndex = resolvedIdx;
	}
}

/**
 * Sets a `<select>`'s `selectedIndex` to the option matching `nextValue`,
 * falling back to the `''` option (if present) or `-1`, ensuring recovery even
 * if the element previously got stuck at `selectedIndex === -1`.
 * @param {HTMLSelectElement|null|undefined} selectEl
 * @param {string|number|null|undefined} nextValue
 */
export function setSelectValue(selectEl, nextValue) {
	if (!selectEl) return;
	const value = String(nextValue ?? '');
	const options = Array.from(selectEl.options);
	let resolvedIdx = options.findIndex(o => o.value === value);
	if (resolvedIdx === -1) {
		resolvedIdx = options.findIndex(o => o.value === '');
	}
	if (selectEl.selectedIndex !== resolvedIdx) {
		selectEl.selectedIndex = resolvedIdx;
	}
}

/**
 * Preserves an in-flight `<select>` user choice across unrelated renders until
 * the server value catches up or `timeoutMs` elapses.
 * @param {object} params
 * @param {string|number|null|undefined} params.serverValue
 * @param {string|number|undefined} params.pendingValue
 * @param {number} [params.pendingAt=0]
 * @param {number} [params.now=Date.now()]
 * @param {number} [params.timeoutMs=1500]
 * @returns {{ desiredValue: string, nextPendingValue: string|undefined, nextPendingAt: number, confirmed: boolean }}
 */
export function resolvePendingSelectValue({
	serverValue,
	pendingValue,
	pendingAt = 0,
	now = Date.now(),
	timeoutMs = 1500,
}) {
	const serverStr = String(serverValue ?? '');

	if (pendingValue === undefined) {
		return {
			desiredValue: serverStr,
			nextPendingValue: undefined,
			nextPendingAt: 0,
			confirmed: false,
		};
	}

	const pendingStr = String(pendingValue);

	if (serverStr === pendingStr) {
		return {
			desiredValue: serverStr,
			nextPendingValue: undefined,
			nextPendingAt: 0,
			confirmed: true,
		};
	}

	if (now - pendingAt >= timeoutMs) {
		return {
			desiredValue: serverStr,
			nextPendingValue: undefined,
			nextPendingAt: 0,
			confirmed: false,
		};
	}

	return {
		desiredValue: pendingStr,
		nextPendingValue: pendingStr,
		nextPendingAt: pendingAt,
		confirmed: false,
	};
}

/**
 * Resolves the producer ID that a Producer `<select>` should currently display,
 * preserving an in-flight user selection until the server echoes it back, the
 * pending producer disconnects, or `timeoutMs` elapses.
 * @param {object} params
 * @param {string|number|null|undefined} params.serverPlayerId
 * @param {string|number|undefined} params.pendingProducerId
 * @param {number} [params.pendingProducerAt=0]
 * @param {number} [params.now=Date.now()]
 * @param {Map<string, unknown>|null|undefined} [params.producersById]
 * @param {number} [params.timeoutMs=1500]
 * @returns {{ desiredId: string, nextPendingProducerId: string|undefined, nextPendingProducerAt: number, confirmed: boolean }}
 */
export function resolveDesiredProducerId({
	serverPlayerId,
	pendingProducerId,
	pendingProducerAt = 0,
	now = Date.now(),
	producersById,
	timeoutMs = 1500,
}) {
	const serverId = serverPlayerId ? String(serverPlayerId) : '';

	if (
		pendingProducerId !== undefined &&
		String(pendingProducerId) !== '' &&
		String(pendingProducerId) !== serverId &&
		producersById &&
		!producersById.has(String(pendingProducerId))
	) {
		return {
			desiredId: serverId,
			nextPendingProducerId: undefined,
			nextPendingProducerAt: 0,
			confirmed: false,
		};
	}

	const res = resolvePendingSelectValue({
		serverValue: serverId,
		pendingValue: pendingProducerId,
		pendingAt: pendingProducerAt,
		now,
		timeoutMs,
	});

	return {
		desiredId: res.desiredValue,
		nextPendingProducerId: res.nextPendingValue,
		nextPendingProducerAt: res.nextPendingAt,
		confirmed: res.confirmed,
	};
}
