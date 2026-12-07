import {
	buildProducerOptions,
	reconcileSelectOptions,
	resolveDesiredProducerId,
} from '../public/views/admin/selectUtils.js';

function createMockSelect() {
	const options = [];
	let currentValue = '';

	const select = {
		get options() {
			return options;
		},
		append(...nodes) {
			for (const node of nodes) {
				options.push(node);
			}
		},
		get value() {
			return currentValue;
		},
		set value(next) {
			const str = String(next);
			currentValue = options.some(o => o.value === str) ? str : '';
		},
	};

	const createOption = (value = '', label = '') => {
		const opt = {
			value: String(value),
			textContent: String(label),
			remove() {
				const idx = options.indexOf(opt);
				if (idx !== -1) {
					options.splice(idx, 1);
					if (currentValue === opt.value) {
						currentValue = options[0]?.value ?? '';
					}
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

		it('appends an (Offline) fallback option when currentPlayer is absent from sortedProducers', () => {
			const sortedProducers = [{ id: '10', login: 'alice' }];
			const assignedIds = new Map([['99', 1]]);

			const options = buildProducerOptions(sortedProducers, assignedIds, {
				id: 99,
				login: 'ghost_player',
				display_name: 'Ghost',
			});

			expect(options).toEqual([
				{ value: '', label: '- Unassigned -' },
				{ value: '10', label: 'alice' },
				{ value: '99', label: 'ghost_player (Offline)' },
			]);
		});
	});

	describe('reconcileSelectOptions', () => {
		it('reuses existing option nodes in-place, appends new ones, removes excess, and syncs value', () => {
			const { select, createOption } = createMockSelect();
			const opt0 = createOption('', '- Unassigned -');
			const opt1 = createOption('10', 'alice');
			const opt2 = createOption('20', 'bob');
			select.append(opt0, opt1, opt2);
			select.value = '10';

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
			expect(select.options[1]).toBe(opt1);
			expect(select.options[2]).toBe(opt2);
			expect(select.options.map(o => [o.value, o.textContent])).toEqual([
				['', '- Unassigned -'],
				['10', 'alice (Assigned)'],
				['20', 'bob'],
				['30', 'carol'],
			]);
			expect(select.value).toBe('30');

			reconcileSelectOptions(
				select,
				[
					{ value: '', label: '- Unassigned -' },
					{ value: '10', label: 'alice' },
				],
				'10',
				createOption
			);

			expect(select.options.length).toBe(2);
			expect(select.options[0]).toBe(opt0);
			expect(select.options[1]).toBe(opt1);
			expect(select.value).toBe('10');
		});

		it('falls back to empty string when selectedValue is not present in nextOptions', () => {
			const { select, createOption } = createMockSelect();
			reconcileSelectOptions(
				select,
				[
					{ value: '', label: '- Unassigned -' },
					{ value: '10', label: 'alice' },
				],
				'999',
				createOption
			);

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

		it('confirms and clears pending when server catches up to pendingProducerId', () => {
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
		});

		it('preserves pending selection across unrelated state updates within timeout', () => {
			expect(
				resolveDesiredProducerId({
					serverPlayerId: '10',
					pendingProducerId: '20',
					pendingProducerAt: 1000,
					now: 1400,
					producersById,
					timeoutMs: 1500,
				})
			).toEqual({
				desiredId: '20',
				nextPendingProducerId: '20',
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

		it('clears pending selection and reverts to server state after timeoutMs', () => {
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
});
