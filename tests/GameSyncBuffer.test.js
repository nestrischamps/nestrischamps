import {
	describe,
	it,
	expect,
	jest,
	beforeEach,
	afterEach,
} from '@jest/globals';
import GameSyncBuffer, {
	DEFAULT_SYNC_WINDOW_MS,
} from '../public/views/GameSyncBuffer.js';

function makeFrame(overrides = {}) {
	return {
		gameid: 1,
		ctime: 1000,
		score: 0,
		lines: 0,
		level: 18,
		field: Array(200).fill(0),
		...overrides,
	};
}

describe('GameSyncBuffer', () => {
	const BASE_NOW = 10000;

	beforeEach(() => {
		jest.useFakeTimers();
		jest.setSystemTime(BASE_NOW);
	});

	afterEach(() => {
		jest.useRealTimers();
	});

	it('exports DEFAULT_SYNC_WINDOW_MS as 1000', () => {
		expect(DEFAULT_SYNC_WINDOW_MS).toBe(1000);
	});

	it('synchronizes all players starting within the window and plays back with per-player offsets', () => {
		const delivered = [];
		const events = [];

		const sync = new GameSyncBuffer(
			3,
			(playerIdx, frame) => {
				delivered.push({
					playerIdx,
					score: frame.score,
					ctime: frame.ctime,
					at: Date.now() - BASE_NOW,
				});
				events.push(`frame:${playerIdx}:${frame.score}`);
			},
			{
				on_sync_release: info => {
					events.push('release');
					expect(info.timedOut).toBe(false);
					expect(info.missingPlayers).toEqual([]);
					expect(info.syncedPlayers).toEqual([0, 1, 2]);
					expect(info.offsets).toEqual({ 0: 350, 1: 230, 2: 0 });
				},
			}
		);

		sync.arm();

		// P0 starts at t=0 (ctime base 50000)
		sync.setFrame(0, makeFrame({ gameid: 10, ctime: 50000, score: 1 }));
		jest.advanceTimersByTime(100);
		// P0 sends another frame at t=100 while collecting
		sync.setFrame(0, makeFrame({ gameid: 10, ctime: 50100, score: 2 }));

		// P1 starts at t=120 (ctime base 10000)
		jest.advanceTimersByTime(20);
		sync.setFrame(1, makeFrame({ gameid: 20, ctime: 10000, score: 10 }));

		expect(delivered).toHaveLength(0);

		// P2 starts at t=350 (ctime base 90000) -> triggers immediate release
		jest.advanceTimersByTime(230);
		sync.setFrame(2, makeFrame({ gameid: 30, ctime: 90000, score: 100 }));

		// on_sync_release must fire before the first frames
		expect(events.slice(0, 4)).toEqual([
			'release',
			'frame:0:1',
			'frame:1:10',
			'frame:2:100',
		]);
		expect(delivered).toEqual([
			{ playerIdx: 0, score: 1, ctime: 50000, at: 350 },
			{ playerIdx: 1, score: 10, ctime: 10000, at: 350 },
			{ playerIdx: 2, score: 100, ctime: 90000, at: 350 },
		]);

		// P0's buffered frame (ctime +100ms) must appear at t = 350 + 100 = 450
		jest.advanceTimersByTime(99);
		expect(delivered).toHaveLength(3);
		jest.advanceTimersByTime(1);
		expect(delivered).toHaveLength(4);
		expect(delivered[3]).toEqual({
			playerIdx: 0,
			score: 2,
			ctime: 50100,
			at: 450,
		});

		// Subsequent frames arriving during RUNNING maintain exact offsets:
		// P0 sends frame at ctime+300ms (at wall t=500 -> should play at 350+300=650)
		jest.advanceTimersByTime(50); // t=500
		sync.setFrame(0, makeFrame({ gameid: 10, ctime: 50300, score: 3 }));
		// P1 sends frame at ctime+400ms (at wall t=520 -> should play at 350+400=750)
		jest.advanceTimersByTime(20); // t=520
		sync.setFrame(1, makeFrame({ gameid: 20, ctime: 10400, score: 11 }));
		// P2 sends frame at ctime+170ms (at wall t=520 -> 350+170=520, immediate)
		sync.setFrame(2, makeFrame({ gameid: 30, ctime: 90170, score: 101 }));

		expect(delivered).toHaveLength(5);
		expect(delivered[4]).toEqual({
			playerIdx: 2,
			score: 101,
			ctime: 90170,
			at: 520,
		});

		jest.advanceTimersByTime(129); // t=649
		expect(delivered).toHaveLength(5);
		jest.advanceTimersByTime(1); // t=650
		expect(delivered).toHaveLength(6);
		expect(delivered[5]).toEqual({
			playerIdx: 0,
			score: 3,
			ctime: 50300,
			at: 650,
		});

		jest.advanceTimersByTime(100); // t=750
		expect(delivered).toHaveLength(7);
		expect(delivered[6]).toEqual({
			playerIdx: 1,
			score: 11,
			ctime: 10400,
			at: 750,
		});
	});

	it('releases after 1000ms protection timeout if a player fails to start, and accepts latecomers', () => {
		const delivered = [];
		let releaseInfo = null;

		const sync = new GameSyncBuffer(
			3,
			(playerIdx, frame) => {
				delivered.push({
					playerIdx,
					score: frame.score,
					at: Date.now() - BASE_NOW,
				});
			},
			{
				on_sync_release: info => {
					releaseInfo = info;
				},
			}
		);

		sync.arm();

		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1000, score: 1 }));
		jest.advanceTimersByTime(200);
		sync.setFrame(1, makeFrame({ gameid: 1, ctime: 2000, score: 2 }));

		// Still held at 999ms
		jest.advanceTimersByTime(799);
		expect(delivered).toHaveLength(0);
		expect(releaseInfo).toBeNull();

		// Released at 1000ms
		jest.advanceTimersByTime(1);
		expect(releaseInfo).toMatchObject({
			timedOut: true,
			syncedPlayers: [0, 1],
			missingPlayers: [2],
			offsets: { 0: 1000, 1: 800 },
		});
		expect(delivered).toEqual([
			{ playerIdx: 0, score: 1, at: 1000 },
			{ playerIdx: 1, score: 2, at: 1000 },
		]);

		// Latecomer P2 starts at t=1500 -> delivers immediately with 0ms sync delay
		jest.advanceTimersByTime(500); // t=1500
		sync.setFrame(2, makeFrame({ gameid: 5, ctime: 8000, score: 3 }));
		expect(delivered[2]).toEqual({ playerIdx: 2, score: 3, at: 1500 });

		// P2 subsequent frame plays at 1500 + 200 = 1700
		jest.advanceTimersByTime(200);
		sync.setFrame(2, makeFrame({ gameid: 5, ctime: 8200, score: 4 }));
		expect(delivered[3]).toEqual({ playerIdx: 2, score: 4, at: 1700 });
	});

	it('recomputes offsets across consecutive rounds and filters stale gameids on re-arm', () => {
		const delivered = [];
		const releases = [];

		const sync = new GameSyncBuffer(
			2,
			(playerIdx, frame) => {
				delivered.push({
					playerIdx,
					gameid: frame.gameid,
					at: Date.now() - BASE_NOW,
				});
			},
			{
				on_sync_release: info => releases.push(info),
			}
		);

		// Round 1: P0 starts 200ms before P1
		sync.arm();
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1000 }));
		jest.advanceTimersByTime(200);
		sync.setFrame(1, makeFrame({ gameid: 10, ctime: 2000 }));

		expect(releases[0].offsets).toEqual({ 0: 200, 1: 0 });
		expect(delivered).toHaveLength(2);

		// Re-arm for Round 2
		jest.advanceTimersByTime(1000); // t=1200
		sync.arm();

		// Stale frames from Round 1 must be ignored and must not start collection
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 2200 }));
		sync.setFrame(1, makeFrame({ gameid: 10, ctime: 3000 }));
		expect(sync.state).toBe('ARMED');
		expect(delivered).toHaveLength(2);

		// Round 2: P1 starts 150ms before P0 (reversed order!)
		sync.setFrame(1, makeFrame({ gameid: 11, ctime: 4000 }));
		jest.advanceTimersByTime(150); // t=1350
		sync.setFrame(0, makeFrame({ gameid: 2, ctime: 3000 }));

		expect(releases[1].offsets).toEqual({ 0: 0, 1: 150 });
		expect(delivered.slice(2)).toEqual([
			{ playerIdx: 0, gameid: 2, at: 1350 },
			{ playerIdx: 1, gameid: 11, at: 1350 },
		]);
	});

	it('passes non-game frames (e.g. V5 is_ready) straight through without starting collection', () => {
		const delivered = [];
		const onSyncStart = jest.fn();

		const sync = new GameSyncBuffer(
			2,
			(playerIdx, frame) => {
				delivered.push({ playerIdx, frame });
			},
			{ on_sync_start: onSyncStart }
		);

		sync.arm();

		const readyFrame = {
			version: 5,
			score: null,
			lines: null,
			level: null,
			memory: { is_ready: true },
		};
		sync.setFrame(0, readyFrame);

		expect(sync.state).toBe('ARMED');
		expect(onSyncStart).not.toHaveBeenCalled();
		expect(delivered).toHaveLength(1);
		expect(delivered[0].frame).toBe(readyFrame);

		// Also passes through during COLLECTING without marking player arrived
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1000 }));
		expect(sync.state).toBe('COLLECTING');
		sync.setFrame(1, readyFrame);
		expect(sync.state).toBe('COLLECTING');
		expect(delivered).toHaveLength(2);
	});

	it('respects dynamic get_expected_players and handles resetPlayer() mid-collection', () => {
		const delivered = [];
		let seated = [0, 1, 2];
		const releases = [];

		const sync = new GameSyncBuffer(
			8,
			(playerIdx, frame) => {
				delivered.push({ playerIdx, gameid: frame.gameid });
			},
			{
				get_expected_players: () => seated,
				on_sync_release: info => releases.push(info),
			}
		);

		// Only 3 of 8 players seated -> releases immediately when all 3 arrive
		sync.arm();
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 100 }));
		sync.setFrame(1, makeFrame({ gameid: 1, ctime: 100 }));
		expect(sync.state).toBe('COLLECTING');
		sync.setFrame(2, makeFrame({ gameid: 1, ctime: 100 }));
		expect(sync.state).toBe('RUNNING');
		expect(releases[0].syncedPlayers).toEqual([0, 1, 2]);
		expect(delivered).toHaveLength(3);

		// Removing a pending player during COLLECTING releases immediately
		sync.arm();
		sync.setFrame(0, makeFrame({ gameid: 2, ctime: 200 }));
		sync.setFrame(1, makeFrame({ gameid: 2, ctime: 200 }));
		expect(sync.state).toBe('COLLECTING');
		seated = [0, 1];
		sync.resetPlayer(2);
		expect(sync.state).toBe('RUNNING');
		expect(releases[1].syncedPlayers).toEqual([0, 1]);
		expect(releases[1].timedOut).toBe(false);

		// Removing the only arrived player returns to ARMED and cancels window timer
		seated = [0, 1];
		sync.arm();
		sync.setFrame(0, makeFrame({ gameid: 3, ctime: 300 }));
		expect(sync.state).toBe('COLLECTING');
		sync.resetPlayer(0);
		expect(sync.state).toBe('ARMED');
		jest.advanceTimersByTime(1000);
		expect(sync.state).toBe('ARMED');
		expect(releases).toHaveLength(2);
	});

	it('replaces buffered frames on mid-window restart without extending the 1000ms deadline', () => {
		const delivered = [];
		let releaseInfo = null;

		const sync = new GameSyncBuffer(
			2,
			(playerIdx, frame) => {
				delivered.push({
					playerIdx,
					gameid: frame.gameid,
					score: frame.score,
					at: Date.now() - BASE_NOW,
				});
			},
			{
				on_sync_release: info => {
					releaseInfo = info;
				},
			}
		);

		sync.arm();
		sync.setFrame(0, makeFrame({ gameid: 10, ctime: 1000, score: 1 }));
		jest.advanceTimersByTime(200);
		sync.setFrame(0, makeFrame({ gameid: 10, ctime: 1200, score: 2 }));

		// Player 0 restarts at t=300 with gameid=11
		jest.advanceTimersByTime(100);
		sync.setFrame(0, makeFrame({ gameid: 11, ctime: 2000, score: 99 }));

		// Original 1000ms timer from t=0 still expires at t=1000
		jest.advanceTimersByTime(699);
		expect(delivered).toHaveLength(0);
		jest.advanceTimersByTime(1);
		expect(releaseInfo.timedOut).toBe(true);
		expect(releaseInfo.offsets[0]).toBe(700);
		expect(delivered).toEqual([
			{ playerIdx: 0, gameid: 11, score: 99, at: 1000 },
		]);
	});

	it('rebases only the restarting player on mid-round restart during RUNNING', () => {
		const delivered = [];

		const sync = new GameSyncBuffer(2, (playerIdx, frame) => {
			delivered.push({
				playerIdx,
				gameid: frame.gameid,
				score: frame.score,
				at: Date.now() - BASE_NOW,
			});
		});

		sync.arm();
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1000, score: 1 }));
		jest.advanceTimersByTime(100);
		sync.setFrame(1, makeFrame({ gameid: 1, ctime: 2000, score: 1 }));

		// P0 has 100ms offset, P1 has 0ms offset (both released at t=100)
		// At t=500, P1 restarts with gameid=2; P0 keeps 100ms offset
		jest.advanceTimersByTime(400); // t=500
		sync.setFrame(1, makeFrame({ gameid: 2, ctime: 5000, score: 50 }));
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1500, score: 2 }));

		// P1 restarted frame delivers immediately at t=500; P0 frame plays at 100+500=600
		expect(delivered[2]).toEqual({
			playerIdx: 1,
			gameid: 2,
			score: 50,
			at: 500,
		});
		expect(delivered).toHaveLength(3);

		jest.advanceTimersByTime(100); // t=600
		expect(delivered[3]).toEqual({
			playerIdx: 0,
			gameid: 1,
			score: 2,
			at: 600,
		});
	});

	it('preserves exact offset across sparse heartbeat gaps longer than the offset', () => {
		const delivered = [];

		const sync = new GameSyncBuffer(2, (playerIdx, frame) => {
			delivered.push({
				playerIdx,
				score: frame.score,
				at: Date.now() - BASE_NOW,
			});
		});

		sync.arm();
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1000, score: 1 }));
		jest.advanceTimersByTime(200);
		sync.setFrame(1, makeFrame({ gameid: 1, ctime: 2000, score: 1 }));

		// P0 goes silent for 500ms (buffer drains completely), then sends heartbeat at t=500
		jest.advanceTimersByTime(300); // t=500
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1500, score: 2 }));

		// Must still play at T_sync(200) + 500 = 700 (not immediately at 500!)
		jest.advanceTimersByTime(199);
		expect(delivered).toHaveLength(2);
		jest.advanceTimersByTime(1); // t=700
		expect(delivered[2]).toEqual({ playerIdx: 0, score: 2, at: 700 });
	});

	it('catches up cleanly when Date.now() jumps past queued frames (backgrounded tab)', () => {
		const delivered = [];

		const sync = new GameSyncBuffer(2, (playerIdx, frame) => {
			delivered.push({
				playerIdx,
				score: frame.score,
				at: Date.now() - BASE_NOW,
			});
		});

		sync.arm();
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1000, score: 1 }));
		jest.advanceTimersByTime(100);
		sync.setFrame(1, makeFrame({ gameid: 1, ctime: 2000, score: 1 }));

		// Queue multiple future frames for P0
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1100, score: 2 })); // due at 200
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1200, score: 3 })); // due at 300
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1500, score: 4 })); // due at 600

		// Simulate wall clock jumping directly to t=350 while tab wakes up
		jest.setSystemTime(BASE_NOW + 350);
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1600, score: 5 })); // due at 700

		expect(delivered.slice(2)).toEqual([
			{ playerIdx: 0, score: 2, at: 350 },
			{ playerIdx: 0, score: 3, at: 350 },
		]);

		jest.advanceTimersByTime(250); // t=600
		expect(delivered[4]).toEqual({ playerIdx: 0, score: 4, at: 600 });
		jest.advanceTimersByTime(100); // t=700
		expect(delivered[5]).toEqual({ playerIdx: 0, score: 5, at: 700 });
	});

	it('delays release and first frames by base_buffer_ms while keeping sync', () => {
		const delivered = [];
		const events = [];

		const sync = new GameSyncBuffer(
			2,
			(playerIdx, frame) => {
				delivered.push({
					playerIdx,
					score: frame.score,
					at: Date.now() - BASE_NOW,
				});
				events.push(`frame:${playerIdx}`);
			},
			{
				base_buffer_ms: 250,
				on_sync_release: info => {
					events.push('release');
					expect(info.syncTime - BASE_NOW).toBe(100);
					expect(info.renderTime - BASE_NOW).toBe(350);
				},
			}
		);

		sync.arm();
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1000, score: 1 }));
		jest.advanceTimersByTime(100);
		sync.setFrame(1, makeFrame({ gameid: 1, ctime: 2000, score: 2 }));

		// Additional frame arriving during base_buffer_ms wait
		jest.advanceTimersByTime(50); // t=150
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1100, score: 3 }));

		// Nothing emitted yet at t=349
		jest.advanceTimersByTime(199); // t=349
		expect(delivered).toHaveLength(0);
		expect(events).toEqual([]);

		// Emits at t=350 (100 + 250)
		jest.advanceTimersByTime(1); // t=350
		expect(events).toEqual(['release', 'frame:0', 'frame:1']);
		expect(delivered).toEqual([
			{ playerIdx: 0, score: 1, at: 350 },
			{ playerIdx: 1, score: 2, at: 350 },
		]);

		// Next frame at ctime +100ms plays at 350 + 100 = 450
		jest.advanceTimersByTime(100);
		expect(delivered[2]).toEqual({ playerIdx: 0, score: 3, at: 450 });
	});

	it('bypasses start synchronization when max_window_ms is 0', () => {
		const delivered = [];
		const onSyncStart = jest.fn();

		const sync = new GameSyncBuffer(
			2,
			(playerIdx, _frame) => {
				delivered.push({ playerIdx, at: Date.now() - BASE_NOW });
			},
			{
				max_window_ms: 0,
				on_sync_start: onSyncStart,
			}
		);

		sync.arm();
		expect(sync.state).toBe('IDLE');

		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1000 }));
		jest.advanceTimersByTime(100);
		sync.setFrame(1, makeFrame({ gameid: 1, ctime: 2000 }));

		expect(onSyncStart).not.toHaveBeenCalled();
		expect(delivered).toEqual([
			{ playerIdx: 0, at: 0 },
			{ playerIdx: 1, at: 100 },
		]);
	});

	it('handles 28-bit ctime wraparound and guards against large forward clock jumps', () => {
		const delivered = [];
		const sync = new GameSyncBuffer(2, (playerIdx, frame) => {
			delivered.push({
				playerIdx,
				score: frame.score,
				at: Date.now() - BASE_NOW,
			});
		});

		sync.arm();
		// Near 2^28 (0x10000000 = 268435456)
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 0x0ffffff0, score: 1 }));
		sync.setFrame(1, makeFrame({ gameid: 1, ctime: 1000, score: 1 }));
		expect(delivered).toHaveLength(2);

		// Wraps past 0x10000000 by +84ms (0x0ffffff0 + 84 = 0x10000044 -> 0x44 = 68)
		jest.advanceTimersByTime(20);
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 0x44, score: 2 }));
		expect(delivered).toHaveLength(2);
		jest.advanceTimersByTime(64); // t=84
		expect(delivered[2]).toEqual({ playerIdx: 0, score: 2, at: 84 });

		// Absurd forward clock jump (+10000ms) rebases instead of freezing for 10s
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 10068, score: 3 }));
		expect(delivered[3]).toEqual({ playerIdx: 0, score: 3, at: 84 });
	});

	it('supports auto_arm mode when no other player is in-game and avoids pausing mid-game', () => {
		const delivered = [];
		let inGame = [false, false];

		const sync = new GameSyncBuffer(
			2,
			(playerIdx, frame) => {
				delivered.push({
					playerIdx,
					gameid: frame.gameid,
					at: Date.now() - BASE_NOW,
				});
			},
			{
				auto_arm: true,
				is_player_in_game: idx => inGame[idx],
			}
		);

		// Both idle -> P0 starts gameid=1 -> automatically arms & collects
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1000 }));
		inGame[0] = true;
		expect(sync.state).toBe('COLLECTING');
		expect(delivered).toHaveLength(0);

		jest.advanceTimersByTime(100);
		sync.setFrame(1, makeFrame({ gameid: 1, ctime: 2000 }));
		inGame[1] = true;
		expect(sync.state).toBe('RUNNING');
		expect(delivered).toEqual([
			{ playerIdx: 0, gameid: 1, at: 100 },
			{ playerIdx: 1, gameid: 1, at: 100 },
		]);

		// P0 tops out and starts a new game while P1 is still in-game -> must NOT re-arm/pause
		inGame[0] = false;
		jest.advanceTimersByTime(200);
		sync.setFrame(0, makeFrame({ gameid: 2, ctime: 3000 }));
		inGame[0] = true;
		expect(sync.state).toBe('RUNNING');
		expect(delivered[2]).toEqual({ playerIdx: 0, gameid: 2, at: 300 });

		// Both finish, then P0 starts gameid=3 -> auto-arms again
		inGame = [false, false];
		jest.advanceTimersByTime(200);
		sync.setFrame(0, makeFrame({ gameid: 3, ctime: 4000 }));
		expect(sync.state).toBe('COLLECTING');
	});

	it('is re-entrancy safe when callbacks invoke arm() or resetPlayer()', () => {
		const delivered = [];
		let sync;

		sync = new GameSyncBuffer(2, (playerIdx, frame) => {
			delivered.push({ playerIdx, gameid: frame.gameid });
			if (frame.gameid === 1 && playerIdx === 0) {
				sync.arm();
			}
		});

		sync.arm();
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1000 }));
		sync.setFrame(1, makeFrame({ gameid: 1, ctime: 2000 }));

		// Because callback re-armed during P0's delivery, P1's gameid=1 frame is aborted
		expect(delivered).toEqual([{ playerIdx: 0, gameid: 1 }]);
		expect(sync.state).toBe('ARMED');

		// Next round proceeds cleanly
		sync.setFrame(0, makeFrame({ gameid: 2, ctime: 3000 }));
		sync.setFrame(1, makeFrame({ gameid: 2, ctime: 4000 }));
		expect(delivered).toEqual([
			{ playerIdx: 0, gameid: 1 },
			{ playerIdx: 0, gameid: 2 },
			{ playerIdx: 1, gameid: 2 },
		]);
	});

	it('supports arm({ delay_ms }) STAGING without black-holing early starters or leaking stale frames', () => {
		const delivered = [];
		const releases = [];

		const sync = new GameSyncBuffer(
			2,
			(playerIdx, frame) => {
				delivered.push({
					playerIdx,
					gameid: frame.gameid,
					score: frame.score,
					at: Date.now() - BASE_NOW,
				});
			},
			{
				on_sync_release: info => releases.push(info),
			}
		);

		// Round 1
		sync.arm();
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1000, score: 100 }));
		sync.setFrame(1, makeFrame({ gameid: 10, ctime: 2000, score: 200 }));
		expect(delivered).toHaveLength(2);

		// Start countdown for Round 2 with 4s staging delay (e.g., 5s countdown)
		sync.arm({ delay_ms: 4000 });
		expect(sync.state).toBe('STAGING');

		// Non-game frames (V5 is_ready) pass through immediately during STAGING
		const readyFrame = {
			version: 5,
			score: null,
			lines: null,
			level: null,
			memory: { is_ready: true },
		};
		sync.setFrame(0, readyFrame);
		expect(delivered).toHaveLength(3);
		expect(delivered[2].score).toBeNull();

		// Round 1 leftover frames are dropped during STAGING
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1500, score: 150 }));
		sync.setFrame(1, makeFrame({ gameid: 10, ctime: 2500, score: 250 }));
		expect(sync.state).toBe('STAGING');
		expect(delivered).toHaveLength(3);

		// Accidental start at t=2000 is dropped without triggering sync or updating last_gameid
		jest.advanceTimersByTime(2000); // t=2000
		sync.setFrame(0, makeFrame({ gameid: 2, ctime: 3000, score: 0 }));
		expect(sync.state).toBe('STAGING');
		expect(delivered).toHaveLength(3);

		// Early start at t=3800 (200ms before ARMED) is dropped in STAGING but NOT ignored once ARMED
		jest.advanceTimersByTime(1800); // t=3800
		sync.setFrame(0, makeFrame({ gameid: 3, ctime: 4000, score: 0 }));
		expect(sync.state).toBe('STAGING');

		// At t=4000, transitions STAGING -> ARMED
		jest.advanceTimersByTime(200); // t=4000
		expect(sync.state).toBe('ARMED');

		// Round 1 stale gameid=1 / 10 must STILL be ignored in ARMED
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 5000, score: 999 }));
		sync.setFrame(1, makeFrame({ gameid: 10, ctime: 6000, score: 999 }));
		expect(sync.state).toBe('ARMED');

		// Subsequent frame of P0's early start (gameid=3) IS captured and synced with P1 (gameid=11)
		jest.advanceTimersByTime(50); // t=4050
		sync.setFrame(0, makeFrame({ gameid: 3, ctime: 4250, score: 10 }));
		expect(sync.state).toBe('COLLECTING');
		jest.advanceTimersByTime(150); // t=4200
		sync.setFrame(1, makeFrame({ gameid: 11, ctime: 7000, score: 20 }));

		expect(sync.state).toBe('RUNNING');
		expect(releases[1].offsets).toEqual({ 0: 150, 1: 0 });
		expect(delivered.slice(3)).toEqual([
			{ playerIdx: 0, gameid: 3, score: 10, at: 4200 },
			{ playerIdx: 1, gameid: 11, score: 20, at: 4200 },
		]);

		// Re-arming during STAGING cancels previous timer and keeps Round 2's ignored_gameids;
		// calling reset() during STAGING cancels timer and stays IDLE.
		sync.arm({ delay_ms: 4000 });
		expect(sync.state).toBe('STAGING');
		jest.advanceTimersByTime(2000);
		sync.arm({ delay_ms: 4000 });
		expect(sync.state).toBe('STAGING');
		jest.advanceTimersByTime(2500);
		expect(sync.state).toBe('STAGING');
		sync.reset();
		expect(sync.state).toBe('IDLE');
		jest.advanceTimersByTime(5000);
		expect(sync.state).toBe('IDLE');
	});

	it('does not let unexpected players open or join sync in ARMED or COLLECTING', () => {
		const delivered = [];
		const onSyncStart = jest.fn();
		const releases = [];

		const sync = new GameSyncBuffer(
			4,
			(playerIdx, frame) => {
				delivered.push({
					playerIdx,
					score: frame.score,
					at: Date.now() - BASE_NOW,
				});
			},
			{
				get_expected_players: () => [0, 1],
				on_sync_start: onSyncStart,
				on_sync_release: info => releases.push(info),
			}
		);

		sync.arm();

		// Unexpected player 2 passes through without starting collection
		sync.setFrame(2, makeFrame({ gameid: 1, ctime: 1000, score: 5 }));
		expect(sync.state).toBe('ARMED');
		expect(onSyncStart).not.toHaveBeenCalled();
		expect(delivered).toEqual([{ playerIdx: 2, score: 5, at: 0 }]);

		// Expected player 0 starts collection; unexpected player 2 during COLLECTING does not release
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1000, score: 1 }));
		expect(sync.state).toBe('COLLECTING');
		sync.setFrame(2, makeFrame({ gameid: 1, ctime: 1100, score: 6 }));
		expect(sync.state).toBe('COLLECTING');
		expect(delivered).toEqual([
			{ playerIdx: 2, score: 5, at: 0 },
			{ playerIdx: 2, score: 6, at: 0 },
		]);

		// Expected player 1 arrives -> releases only expected synced players [0, 1]
		jest.advanceTimersByTime(100);
		sync.setFrame(1, makeFrame({ gameid: 1, ctime: 2000, score: 2 }));
		expect(sync.state).toBe('RUNNING');
		expect(releases[0].syncedPlayers).toEqual([0, 1]);
	});

	it('avoids redundant setTimeout/clearTimeout churn when queueing frames behind a scheduled head frame', () => {
		const delivered = [];
		const sync = new GameSyncBuffer(2, (playerIdx, frame) => {
			delivered.push({
				playerIdx,
				score: frame.score,
				at: Date.now() - BASE_NOW,
			});
		});

		sync.arm();
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1000, score: 1 }));
		jest.advanceTimersByTime(200);
		sync.setFrame(1, makeFrame({ gameid: 1, ctime: 2000, score: 1 }));

		// P0 has 200ms offset; send first future frame at ctime+100ms (due at t=300)
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1100, score: 2 }));

		const setSpy = jest.spyOn(globalThis, 'setTimeout');
		const clearSpy = jest.spyOn(globalThis, 'clearTimeout');

		// Queue 4 more frames while head frame (due at t=300) is still pending
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1116, score: 3 }));
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1133, score: 4 }));
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1150, score: 5 }));
		sync.setFrame(0, makeFrame({ gameid: 1, ctime: 1166, score: 6 }));

		expect(setSpy).not.toHaveBeenCalled();
		expect(clearSpy).not.toHaveBeenCalled();

		setSpy.mockRestore();
		clearSpy.mockRestore();

		// All queued frames still deliver at exact scheduled times
		jest.advanceTimersByTime(200); // t=400
		expect(delivered.filter(d => d.playerIdx === 0)).toEqual([
			{ playerIdx: 0, score: 1, at: 200 },
			{ playerIdx: 0, score: 2, at: 300 },
			{ playerIdx: 0, score: 3, at: 316 },
			{ playerIdx: 0, score: 4, at: 333 },
			{ playerIdx: 0, score: 5, at: 350 },
			{ playerIdx: 0, score: 6, at: 366 },
		]);
	});
});
