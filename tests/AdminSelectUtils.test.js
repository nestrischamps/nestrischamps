import {
	buildProducerOptions,
	reconcileSelectOptions,
	resolveDesiredProducerId,
	resolvePendingSelectValue,
	setSelectValue,
} from '../public/views/admin/selectUtils.js';

function createMockSelect() {
	const options = [];
	let selectedIndex = -1;

	const select = {
		get options() {
			return options;
		},
		get selectedIndex() {
			return selectedIndex;
		},
		set selectedIndex(idx) {
			if (!Number.isInteger(idx) || idx < 0 || idx >= options.length) {
				selectedIndex = -1;
			} else {
				selectedIndex = idx;
			}
		},
		append(...nodes) {
			for (const node of nodes) {
				const existingIdx = options.indexOf(node);
				const wasSelected = existingIdx !== -1 && existingIdx === selectedIndex;
				if (existingIdx !== -1) {
					options.splice(existingIdx, 1);
					if (existingIdx < selectedIndex) {
						selectedIndex -= 1;
					}
				}
				options.push(node);
				if (wasSelected) {
					selectedIndex = options.length - 1;
				} else if (options.length === 1 && selectedIndex === -1) {
					selectedIndex = 0;
				}
			}
		},
		insertBefore(node, refNode) {
			if (!refNode) {
				select.append(node);
				return;
			}
			const refIdx = options.indexOf(refNode);
			if (refIdx === -1) {
				select.append(node);
				return;
			}
			const selectedNode =
				selectedIndex >= 0 ? options[selectedIndex] : undefined;
			const existingIdx = options.indexOf(node);
			if (existingIdx !== -1) {
				options.splice(existingIdx, 1);
			}
			const insertIdx = options.indexOf(refNode);
			options.splice(insertIdx, 0, node);
			if (selectedNode) {
				selectedIndex = options.indexOf(selectedNode);
			} else if (options.length === 1) {
				selectedIndex = 0;
			}
		},
		get value() {
			return selectedIndex >= 0 && selectedIndex < options.length
				? options[selectedIndex].value
				: '';
		},
		set value(next) {
			const str = String(next);
			selectedIndex = options.findIndex(o => o.value === str);
		},
	};

	const createOption = (value = '', label = '') => {
		const opt = {
			value: String(value),
			textContent: String(label),
			remove() {
				const idx = options.indexOf(opt);
				if (idx === -1) return;
				const wasSelected = idx === selectedIndex;
				options.splice(idx, 1);
				if (options.length === 0) {
					selectedIndex = -1;
				} else if (wasSelected) {
					selectedIndex = Math.min(idx, options.length - 1);
				} else if (idx < selectedIndex) {
					selectedIndex -= 1;
				}
			},
		};
		return opt;
	};

	return { select, createOption };
}

describe('Admin selectUtils', () => {
	describe('buildProducerOptions', () => {
		it('prepends the unassigned option and marks producers assigned elsewhere', () => {
			const sortedProducers = [
				{ id: 10, login: 'alice' },
				{ id: '20', login: 'bob' },
				{ id: 30, login: 'carol' },
			];
			const assignedIds = new Map([
				['10', 1],
				['20', 2],
			]);

			const options = buildProducerOptions(sortedProducers, assignedIds, {
				id: 10,
				login: 'alice',
			});

			expect(options).toEqual([
				{ value: '', label: '- Unassigned -' },
				{ value: '10', label: 'alice' },
				{ value: '20', label: 'bob (Assigned)' },
				{ value: '30', label: 'carol' },
			]);
		});

		it('marks the current producer as (Assigned) when also assigned to another slot', () => {
			const sortedProducers = [{ id: 20, login: 'bob' }];
			const assignedIds = new Map([['20', 2]]);

			const options = buildProducerOptions(sortedProducers, assignedIds, {
				id: '20',
				login: 'bob',
			});

			expect(options).toEqual([
				{ value: '', label: '- Unassigned -' },
				{ value: '20', label: 'bob (Assigned)' },
			]);
		});

		it('deduplicates producer IDs and falls back when login is missing', () => {
			const sortedProducers = [
				{ id: 10, display_name: 'Alice Display' },
				{ id: '10', login: 'duplicate_alice' },
				{ id: 20 },
			];
			const assignedIds = new Map([['20', 1]]);

			const options = buildProducerOptions(sortedProducers, assignedIds, null);

			expect(options).toEqual([
				{ value: '', label: '- Unassigned -' },
				{ value: '10', label: 'Alice Display' },
				{ value: '20', label: '20 (Assigned)' },
			]);
		});

		it('appends an (Offline) fallback option when currentPlayer is absent from sortedProducers', () => {
			const sortedProducers = [{ id: '10', login: 'alice' }];
			const assignedIds = new Map([['99', 1]]);

			expect(
				buildProducerOptions(sortedProducers, assignedIds, {
					id: 99,
					login: 'ghost_player',
					display_name: 'Ghost',
				})
			).toEqual([
				{ value: '', label: '- Unassigned -' },
				{ value: '10', label: 'alice' },
				{ value: '99', label: 'ghost_player (Offline)' },
			]);

			expect(
				buildProducerOptions(sortedProducers, assignedIds, {
					id: 99,
					display_name: 'Ghost Display',
				})
			).toEqual([
				{ value: '', label: '- Unassigned -' },
				{ value: '10', label: 'alice' },
				{ value: '99', label: 'Ghost Display (Offline)' },
			]);
		});
	});

	describe('reconcileSelectOptions', () => {
		it('reuses existing option nodes keyed by value across alphabetical insertions and removals', () => {
			const { select, createOption } = createMockSelect();
			const opt0 = createOption('', '- Unassigned -');
			const optBob = createOption('20', 'bob');
			const optCarol = createOption('30', 'carol');
			select.append(opt0, optBob, optCarol);
			select.value = '30';

			reconcileSelectOptions(
				select,
				[
					{ value: '', label: '- Unassigned -' },
					{ value: '10', label: 'alice (Assigned)' },
					{ value: '20', label: 'bob' },
					{ value: '30', label: 'carol' },
				],
				'30',
				createOption
			);

			expect(select.options[0]).toBe(opt0);
			expect(select.options[2]).toBe(optBob);
			expect(select.options[3]).toBe(optCarol);
			expect(select.options.map(o => [o.value, o.textContent])).toEqual([
				['', '- Unassigned -'],
				['10', 'alice (Assigned)'],
				['20', 'bob'],
				['30', 'carol'],
			]);
			expect(select.selectedIndex).toBe(3);
			expect(select.value).toBe('30');

			// Removing 'alice' before 'carol' preserves optCarol and its selection
			reconcileSelectOptions(
				select,
				[
					{ value: '', label: '- Unassigned -' },
					{ value: '20', label: 'bob' },
					{ value: '30', label: 'carol' },
				],
				'30',
				createOption
			);

			expect(select.options).toEqual([opt0, optBob, optCarol]);
			expect(select.selectedIndex).toBe(2);
			expect(select.value).toBe('30');
		});

		it('recovers from selectedIndex === -1 back to empty option', () => {
			const { select, createOption } = createMockSelect();
			select.append(
				createOption('', '- Unassigned -'),
				createOption('10', 'alice')
			);
			select.value = 'missing';
			expect(select.selectedIndex).toBe(-1);

			reconcileSelectOptions(
				select,
				[
					{ value: '', label: '- Unassigned -' },
					{ value: '10', label: 'alice' },
				],
				'999',
				createOption
			);

			expect(select.selectedIndex).toBe(0);
			expect(select.value).toBe('');
		});
	});

	describe('setSelectValue', () => {
		it('sets selectedIndex and recovers from selectedIndex === -1 when resetting to empty string', () => {
			const { select, createOption } = createMockSelect();
			select.append(
				createOption('', 'Country'),
				createOption('US', 'United States'),
				createOption('FR', 'France')
			);

			setSelectValue(select, 'FR');
			expect(select.selectedIndex).toBe(2);
			expect(select.value).toBe('FR');

			// Unknown server value falls back to empty option instead of selectedIndex === -1
			setSelectValue(select, 'UK');
			expect(select.selectedIndex).toBe(0);
			expect(select.value).toBe('');

			// Even if corrupted to -1 directly, setting '' recovers to index 0
			select.value = 'UNKNOWN';
			expect(select.selectedIndex).toBe(-1);
			setSelectValue(select, '');
			expect(select.selectedIndex).toBe(0);
			expect(select.value).toBe('');
		});
	});

	describe('resolveDesiredProducerId', () => {
		const producersById = new Map([
			['10', { id: 10, login: 'alice' }],
			['20', { id: 20, login: 'bob' }],
		]);

		it('tracks serverPlayerId directly when there is no pending selection', () => {
			expect(
				resolveDesiredProducerId({
					serverPlayerId: 10,
					pendingProducerId: undefined,
					producersById,
				})
			).toEqual({
				desiredId: '10',
				nextPendingProducerId: undefined,
				nextPendingProducerAt: 0,
				confirmed: false,
			});
		});

		it('confirms and clears pending when server catches up (including unassignment)', () => {
			expect(
				resolveDesiredProducerId({
					serverPlayerId: 20,
					pendingProducerId: '20',
					pendingProducerAt: 1000,
					now: 1200,
					producersById,
				})
			).toEqual({
				desiredId: '20',
				nextPendingProducerId: undefined,
				nextPendingProducerAt: 0,
				confirmed: true,
			});

			expect(
				resolveDesiredProducerId({
					serverPlayerId: '',
					pendingProducerId: '',
					pendingProducerAt: 1000,
					now: 1200,
					producersById,
				})
			).toEqual({
				desiredId: '',
				nextPendingProducerId: undefined,
				nextPendingProducerAt: 0,
				confirmed: true,
			});
		});

		it('preserves pending selection (including unassign) across unrelated updates within timeout', () => {
			expect(
				resolveDesiredProducerId({
					serverPlayerId: '10',
					pendingProducerId: '20',
					pendingProducerAt: 1000,
					now: 2499,
					producersById,
					timeoutMs: 1500,
				})
			).toEqual({
				desiredId: '20',
				nextPendingProducerId: '20',
				nextPendingProducerAt: 1000,
				confirmed: false,
			});

			expect(
				resolveDesiredProducerId({
					serverPlayerId: '10',
					pendingProducerId: '',
					pendingProducerAt: 1000,
					now: 2499,
					producersById,
					timeoutMs: 1500,
				})
			).toEqual({
				desiredId: '',
				nextPendingProducerId: '',
				nextPendingProducerAt: 1000,
				confirmed: false,
			});
		});

		it('immediately clears pending selection if the pending producer disconnects', () => {
			const withoutBob = new Map([['10', { id: 10, login: 'alice' }]]);
			expect(
				resolveDesiredProducerId({
					serverPlayerId: '10',
					pendingProducerId: '20',
					pendingProducerAt: 1000,
					now: 1100,
					producersById: withoutBob,
					timeoutMs: 1500,
				})
			).toEqual({
				desiredId: '10',
				nextPendingProducerId: undefined,
				nextPendingProducerAt: 0,
				confirmed: false,
			});
		});

		it('clears pending selection and reverts to server state at timeoutMs', () => {
			expect(
				resolveDesiredProducerId({
					serverPlayerId: '10',
					pendingProducerId: '20',
					pendingProducerAt: 1000,
					now: 2500,
					producersById,
					timeoutMs: 1500,
				})
			).toEqual({
				desiredId: '10',
				nextPendingProducerId: undefined,
				nextPendingProducerAt: 0,
				confirmed: false,
			});
		});
	});

	describe('resolvePendingSelectValue', () => {
		it('handles idle, in-flight preservation, confirmation, and timeout', () => {
			expect(
				resolvePendingSelectValue({
					serverValue: 'US',
					pendingValue: undefined,
				})
			).toEqual({
				desiredValue: 'US',
				nextPendingValue: undefined,
				nextPendingAt: 0,
				confirmed: false,
			});

			expect(
				resolvePendingSelectValue({
					serverValue: 'US',
					pendingValue: 'FR',
					pendingAt: 1000,
					now: 1300,
					timeoutMs: 1500,
				})
			).toEqual({
				desiredValue: 'FR',
				nextPendingValue: 'FR',
				nextPendingAt: 1000,
				confirmed: false,
			});

			expect(
				resolvePendingSelectValue({
					serverValue: 'FR',
					pendingValue: 'FR',
					pendingAt: 1000,
					now: 1350,
					timeoutMs: 1500,
				})
			).toEqual({
				desiredValue: 'FR',
				nextPendingValue: undefined,
				nextPendingAt: 0,
				confirmed: true,
			});

			expect(
				resolvePendingSelectValue({
					serverValue: 'US',
					pendingValue: 'FR',
					pendingAt: 1000,
					now: 2500,
					timeoutMs: 1500,
				})
			).toEqual({
				desiredValue: 'US',
				nextPendingValue: undefined,
				nextPendingAt: 0,
				confirmed: false,
			});
		});
	});
});
