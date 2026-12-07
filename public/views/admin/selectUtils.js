/**
 * Builds normalized `<option>` descriptors for a slot's Producer `<select>`.
 * Always includes `- Unassigned -` first and appends an `(Offline)` fallback
 * option if the currently assigned player is missing from `sortedProducers`.
 * @param {Array<{ id: string|number, login?: string }>} sortedProducers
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
		seenIds.add(pId);
		const count = assignedIds.get(pId) ?? assignedIds.get(p.id) ?? 0;
		const assignedElsewhere = count > 0 && (currentId !== pId || count > 1);
		const label = assignedElsewhere ? `${p.login} (Assigned)` : p.login;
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
 * Updates `<option>` nodes in-place inside a `<select>` without blowing away the
 * entire child list, then synchronizes `selectEl.value` to `selectedValue` (or
 * `''` if `selectedValue` is not present in `nextOptions`).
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
	const existing = selectEl.options;
	const sharedLen = Math.min(existing.length, nextOptions.length);

	for (let i = 0; i < sharedLen; i++) {
		const opt = existing[i];
		const next = nextOptions[i];
		if (opt.value !== next.value) {
			opt.value = next.value;
		}
		if (opt.textContent !== next.label) {
			opt.textContent = next.label;
		}
	}

	for (let i = sharedLen; i < nextOptions.length; i++) {
		const next = nextOptions[i];
		selectEl.append(createOption(next.value, next.label));
	}

	while (selectEl.options.length > nextOptions.length) {
		selectEl.options[selectEl.options.length - 1].remove();
	}

	const target = String(selectedValue ?? '');
	const resolved = nextOptions.some(o => o.value === target) ? target : '';
	if (selectEl.value !== resolved) {
		selectEl.value = resolved;
	}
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

	if (pendingProducerId === undefined) {
		return {
			desiredId: serverId,
			nextPendingProducerId: undefined,
			nextPendingProducerAt: 0,
			confirmed: false,
		};
	}

	const pendingId = String(pendingProducerId);

	if (serverId === pendingId) {
		return {
			desiredId: serverId,
			nextPendingProducerId: undefined,
			nextPendingProducerAt: 0,
			confirmed: true,
		};
	}

	if (pendingId !== '' && producersById && !producersById.has(pendingId)) {
		return {
			desiredId: serverId,
			nextPendingProducerId: undefined,
			nextPendingProducerAt: 0,
			confirmed: false,
		};
	}

	if (now - pendingProducerAt >= timeoutMs) {
		return {
			desiredId: serverId,
			nextPendingProducerId: undefined,
			nextPendingProducerAt: 0,
			confirmed: false,
		};
	}

	return {
		desiredId: pendingId,
		nextPendingProducerId: pendingId,
		nextPendingProducerAt: pendingProducerAt,
		confirmed: false,
	};
}
