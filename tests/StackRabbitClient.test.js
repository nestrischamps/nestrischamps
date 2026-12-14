import StackRabbit, {
	STACKRABBIT_INPUT_TIMELINES,
	buildMoveParams,
	encodeBoard,
	isValidAggressionLevel,
	isValidInputSpeed,
	normalizeStackRabbitLevel,
	resolveInputConfig,
} from '../public/views/StackRabbit.js';

describe('StackRabbit client helpers', () => {
	it('validates input speeds and aggression levels', () => {
		expect(isValidInputSpeed('12')).toBe(true);
		expect(isValidInputSpeed('13_5')).toBe(true);
		expect(isValidInputSpeed('das')).toBe(true);
		expect(isValidInputSpeed('99')).toBe(false);
		expect(isValidInputSpeed(12)).toBe(false);

		expect(isValidAggressionLevel('safe')).toBe(true);
		expect(isValidAggressionLevel('aggro')).toBe(true);
		expect(isValidAggressionLevel('hyper')).toBe(true);
		expect(isValidAggressionLevel('normal')).toBe(false);
	});

	it('clamps levels below 18 while preserving 19, 29, and higher', () => {
		expect(normalizeStackRabbitLevel(0)).toBe(18);
		expect(normalizeStackRabbitLevel(15)).toBe(18);
		expect(normalizeStackRabbitLevel(18)).toBe(18);
		expect(normalizeStackRabbitLevel(19)).toBe(19);
		expect(normalizeStackRabbitLevel(29)).toBe(29);
		expect(normalizeStackRabbitLevel(35)).toBe(35);
	});

	it('encodes board arrays as 0/1 strings', () => {
		const field = [0, 1, 2, 0, 3];
		expect(encodeBoard(field)).toBe('01101');
	});

	it('resolves numeric and DAS input configs', () => {
		expect(resolveInputConfig('15')).toEqual({
			inputFrameTimeline: STACKRABBIT_INPUT_TIMELINES[15],
			dasCharge: -1,
		});
		expect(resolveInputConfig('invalid')).toEqual({
			inputFrameTimeline: STACKRABBIT_INPUT_TIMELINES[12],
			dasCharge: -1,
		});
		expect(resolveInputConfig('das')).toEqual({
			inputFrameTimeline: STACKRABBIT_INPUT_TIMELINES[6],
			dasCharge: 16,
		});
		expect(resolveInputConfig('das', 11)).toEqual({
			inputFrameTimeline: STACKRABBIT_INPUT_TIMELINES[6],
			dasCharge: 11,
		});
		expect(resolveInputConfig('das', -1)).toEqual({
			inputFrameTimeline: STACKRABBIT_INPUT_TIMELINES[6],
			dasCharge: 16,
		});
	});

	it('builds complete move and rateMove parameters', () => {
		const field = Array(200).fill(0);
		const secondField = Array(200).fill(0);
		secondField[199] = 1;

		const params = buildMoveParams({
			level: 29,
			lines: 230,
			currentPiece: 'I',
			nextPiece: null,
			field,
			secondField,
			inputSpeed: 'das',
			playoutLength: 1,
			aggressionLevel: 'aggro',
			dasCharge: 14,
		});

		expect(params).toEqual({
			level: 29,
			lines: 230,
			currentPiece: 'I',
			nextPiece: null,
			board: '0'.repeat(200),
			secondBoard: '0'.repeat(199) + '1',
			playoutLength: 1,
			aggressionLevel: 'aggro',
			inputFrameTimeline: STACKRABBIT_INPUT_TIMELINES[6],
			dasCharge: 14,
		});
	});
});

describe('StackRabbit RPC client', () => {
	it('waits for worker init before dispatching RPC messages', async () => {
		const posted = [];
		const listeners = [];
		const mockWorker = {
			addEventListener: (type, fn) => {
				if (type === 'message') listeners.push(fn);
			},
			removeEventListener: (type, fn) => {
				const idx = listeners.indexOf(fn);
				if (idx >= 0) listeners.splice(idx, 1);
			},
			postMessage: (data, ports) => {
				posted.push(data);
				ports[0].postMessage({ result: { ok: data[0] } });
				ports[0].close();
			},
		};

		const client = new StackRabbit({ worker: mockWorker });
		const pending = client.rateMove({ test: 1 });

		// Not posted yet before init
		await Promise.resolve();
		expect(posted).toHaveLength(0);

		// Simulate init handshake
		listeners.slice().forEach(fn => fn({ data: { type: 'init' } }));

		const res = await pending;
		expect(res).toEqual({ ok: 'rateMove' });
		expect(posted).toEqual([['rateMove', { test: 1 }]]);
		expect(listeners).toHaveLength(0);
	});
});
