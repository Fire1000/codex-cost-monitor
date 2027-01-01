const assert = require('assert');
const fs = require('fs');
const Module = require('module');
const os = require('os');
const path = require('path');

const configuration = {};
const vscodeMock = {
    workspace: {
        getConfiguration() {
            return {
                get(key, fallback) {
                    return Object.prototype.hasOwnProperty.call(configuration, key)
                        ? configuration[key]
                        : fallback;
                },
                inspect() {
                    return undefined;
                },
            };
        },
    },
};

const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
    if (request === 'vscode') return vscodeMock;
    return originalLoad.call(this, request, parent, isMain);
};

function event(timestamp, type, payload) {
    return JSON.stringify({ timestamp, type, payload });
}

function tokenCount(timestamp, input, cached, output) {
    return event(timestamp, 'event_msg', {
        type: 'token_count',
        info: {
            last_token_usage: {
                input_tokens: input,
                cached_input_tokens: cached,
                output_tokens: output,
            },
        },
    });
}

async function main() {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-cost-monitor-'));
    const historyDir = path.join(temp, 'global-storage');
    const sessionDir = path.join(temp, 'sessions', '2026', '12', '04');
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
        path.join(temp, 'config.toml'),
        [
            'model_provider = "deepseek"',
            '[model_providers.deepseek]',
            'experimental_bearer_token = "sk-test-abcdefghijklmnopqrstuvwxyz"',
            '',
        ].join('\n'),
        'utf8'
    );

    const base = 'rollout-smoke';
    const sessionFile = path.join(sessionDir, `${base}.jsonl`);
    const lines = [
        event('2026-12-04T01:00:00.000Z', 'event_msg', {
            type: 'task_started',
            turn_id: 'turn-a',
        }),
        event('2026-12-04T01:00:00.100Z', 'event_msg', {
            type: 'user_message',
            message: 'A',
        }),
        tokenCount('2026-12-04T01:00:01.000Z', 10, 4, 2),
        event('2026-12-04T01:01:00.000Z', 'event_msg', {
            type: 'task_started',
            turn_id: 'turn-b',
        }),
        event('2026-12-04T01:01:00.100Z', 'event_msg', {
            type: 'user_message',
            message: 'B',
        }),
        tokenCount('2026-12-04T01:01:01.000Z', 11, 5, 3),
        event('2026-12-04T01:02:00.000Z', 'event_msg', {
            type: 'task_started',
            turn_id: 'turn-c',
        }),
        event('2026-12-04T01:02:00.100Z', 'event_msg', {
            type: 'user_message',
            message: 'C',
        }),
        tokenCount('2026-12-04T01:02:01.000Z', 12, 6, 4),
    ];
    fs.writeFileSync(sessionFile, `${lines.join('\n')}\n`, 'utf8');

    const historyFile = path.join(historyDir, 'runtime-history.jsonl');
    fs.mkdirSync(historyDir, { recursive: true });
    const snapshot = (turnId, startedAt) => JSON.stringify({
        turnId: `${base}:${turnId}`,
        startedAt,
        capturedAt: startedAt,
        apiKeyMasked: 'sk-te************************xyz',
        apiKeyFingerprint: 'sha256:test',
        apiKeySource: 'smoke test',
    });
    fs.writeFileSync(historyFile, [
        snapshot('turn-a', Date.parse('2026-12-04T01:00:00.000Z')),
        snapshot('turn-c', Date.parse('2026-12-04T01:02:00.000Z')),
        '',
    ].join('\n'), 'utf8');

    process.env.CODEX_HOME = temp;

    try {
        const { LogWatcher } = require('../out/logWatcher');
        const updates = [];
        const watcher = new LogWatcher(
            data => updates.push(data),
            historyDir,
            error => {
                throw error;
            }
        );
        await watcher.tick();

        assert.strictEqual(updates.length, 1, 'watcher should publish one snapshot');
        assert.ok(updates[0].currentTurn.id.endsWith(':turn-c'));
        assert.ok(
            updates[0].days.flatMap(day => day.records)
                .find(record => record.id.endsWith(':turn-b'))
                ?.apiKeySnapshot,
            'missing middle API key should be recovered from matching neighbors'
        );

        const before = fs.statSync(sessionFile);
        fs.appendFileSync(sessionFile, `${tokenCount(
            '2026-12-04T01:02:02.000Z',
            7,
            2,
            1
        )}\n`, 'utf8');
        fs.utimesSync(sessionFile, before.atime, before.mtime);
        await watcher.tick();
        assert.strictEqual(updates[1].currentTurn.usage.input, 19);

        fs.appendFileSync(sessionFile, [
            event('2026-12-04T01:03:00.000Z', 'event_msg', {
                type: 'task_started',
                turn_id: 'turn-d',
            }),
            event('2026-12-04T01:03:00.100Z', 'event_msg', {
                type: 'user_message',
                message: 'D',
            }),
            '',
        ].join('\n'), 'utf8');
        await watcher.tick();
        assert.ok(updates[2].currentTurn.id.endsWith(':turn-d'));
        assert.deepStrictEqual(updates[2].currentTurn.usage, {
            input: 0,
            output: 0,
            cached: 0,
        });
        assert.strictEqual(updates[2].currentTurn.segments.length, 1);
        watcher.dispose();

        await testSplitBilling();
        await testChinaPublicHolidays();
        console.log('Smoke tests passed.');
    } finally {
        Module._load = originalLoad;
        delete process.env.CODEX_HOME;
        fs.rmSync(temp, { recursive: true, force: true });
    }
}

async function testSplitBilling() {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-cost-split-'));
    const sessionDir = path.join(temp, 'sessions', '2026', '12', '04');
    fs.mkdirSync(sessionDir, { recursive: true });

    const base = 'rollout-split';
    const turnId = 'turn-split';
    const sessionFile = path.join(sessionDir, `${base}.jsonl`);
    const initialLines = [
        event('2026-12-04T00:58:30.000Z', 'event_msg', {
            type: 'task_started',
            turn_id: turnId,
        }),
        event('2026-12-04T00:58:30.100Z', 'event_msg', {
            type: 'user_message',
            message: '跨时段任务',
        }),
        tokenCount('2026-12-04T00:59:00.000Z', 10, 4, 2),
        '',
    ];
    fs.writeFileSync(sessionFile, `${initialLines.join('\n')}\n`, 'utf8');

    process.env.CODEX_HOME = temp;

    try {
        const { LogWatcher } = require('../out/logWatcher');
        const { buildViewModel } = require('../out/viewModel');
        const updates = [];
        const watcher = new LogWatcher(data => updates.push(data));
        await watcher.tick();

        assert.strictEqual(updates.length, 1, 'split test should publish one snapshot');
        assert.strictEqual(updates[0].currentTurn.segments.length, 1);
        let vm = buildViewModel(updates[0]);
        assert.strictEqual(vm.currentTurn.totalCostText, '0.00001408');
        assert.strictEqual(vm.currentTurn.segments[0].periodLabel, '空闲时段');

        fs.appendFileSync(sessionFile, `${[
            tokenCount('2026-12-04T01:00:30.000Z', 20, 8, 6),
            tokenCount('2026-12-04T01:01:00.000Z', 30, 12, 7),
            '',
        ].join('\n')}\n`, 'utf8');
        await watcher.tick();

        assert.strictEqual(updates.length, 2);
        assert.strictEqual(updates[1].currentTurn.segments.length, 2);
        assert.deepStrictEqual(
            updates[1].currentTurn.segments[0].usage,
            { input: 10, cached: 4, output: 2 },
            'earlier off-peak usage must remain unchanged after entering peak'
        );
        vm = buildViewModel(updates[1]);
        assert.deepStrictEqual(
            vm.currentTurn.segments.map(segment => segment.totalCostText),
            ['0.00001408', '0.0001648']
        );
        assert.strictEqual(vm.currentTurn.totalCostText, '0.00017888');

        fs.appendFileSync(sessionFile, `${[
            tokenCount('2026-12-04T04:00:30.000Z', 40, 15, 9),
            tokenCount('2026-12-04T04:01:00.000Z', 50, 20, 10),
            event('2026-12-04T04:01:05.000Z', 'turn.completed', {}),
            '',
        ].join('\n')}\n`, 'utf8');
        await watcher.tick();

        assert.strictEqual(updates.length, 3);
        const turn = updates[2].currentTurn;
        assert.ok(turn);
        assert.deepStrictEqual(turn.usage, {
            input: 150,
            cached: 59,
            output: 34,
        });
        assert.strictEqual(turn.segments.length, 3);
        assert.deepStrictEqual(
            turn.segments.map(segment => segment.usage),
            [
                { input: 10, cached: 4, output: 2 },
                { input: 50, cached: 20, output: 13 },
                { input: 90, cached: 35, output: 19 },
            ]
        );
        assert.deepStrictEqual(turn.segments.map(segment => segment.index), [0, 1, 2]);
        assert.deepStrictEqual(
            turn.segments.map(segment => segment.startedAt),
            [
                Date.parse('2026-12-04T00:58:30.100Z'),
                Date.parse('2026-12-04T01:00:00.000Z'),
                Date.parse('2026-12-04T04:00:00.000Z'),
            ],
            'later billing segments should start at the actual period boundary'
        );
        assert.ok(turn.segments[0].id.endsWith(`:${turnId}:segment-1`));
        assert.ok(turn.segments[1].id.endsWith(`:${turnId}:segment-2`));
        assert.ok(turn.segments[2].id.endsWith(`:${turnId}:segment-3`));

        const records = updates[2].days.flatMap(day => day.records);
        assert.strictEqual(records.length, 3);
        assert.deepStrictEqual(
            records.sort((a, b) => a.segmentIndex - b.segmentIndex)
                .map(record => record.usage),
            turn.segments.map(segment => segment.usage)
        );

        vm = buildViewModel(updates[2]);
        assert.ok(vm.currentTurn);
        assert.strictEqual(vm.currentTurn.segments.length, 3);
        assert.deepStrictEqual(
            vm.currentTurn.segments.map(segment => segment.periodLabel),
            ['空闲时段', '高峰时段', '空闲时段']
        );
        assert.deepStrictEqual(
            vm.currentTurn.segments.map(segment => segment.totalCostText),
            ['0.00001408', '0.0001648', '0.0001317']
        );
        assert.strictEqual(
            vm.currentTurn.periodLabel,
            '空闲时段 → 高峰时段 → 空闲时段'
        );
        assert.strictEqual(vm.currentTurn.totalCostText, '0.00031058');

        const dayVM = vm.today?.date === '2026-12-04'
            ? vm.today
            : vm.history.find(day => day.date === '2026-12-04');
        assert.ok(dayVM, 'split records should remain available as history');
        assert.strictEqual(dayVM.recordCount, 3);
        assert.strictEqual(dayVM.records.length, 3);
        assert.strictEqual(dayVM.totalCostText, '0.00031058');
        assert.deepStrictEqual(
            dayVM.records.slice().sort((a, b) => a.segmentIndex - b.segmentIndex)
                .map(record => record.periodLabel),
            ['空闲时段', '高峰时段', '空闲时段']
        );

        watcher.dispose();
    } finally {
        delete process.env.CODEX_HOME;
        fs.rmSync(temp, { recursive: true, force: true });
    }
}

async function testChinaPublicHolidays() {
    const { isPeakAt } = require('../out/utils');
    const { estimateUsage } = require('../out/costCalculator');
    const originalPeakHours = configuration.peakHours;
    delete configuration.peakHours;

    try {
        assert.strictEqual(
            isPeakAt(Date.parse('2026-10-05T02:00:00.000Z')),
            false,
            'National Day Monday should be off-peak without custom holiday config'
        );
        assert.strictEqual(
            isPeakAt(Date.parse('2026-10-05T07:00:00.000Z')),
            false,
            'public holidays should remain off-peak during the afternoon peak window'
        );

        const holidayUsage = estimateUsage(
            { input: 1_000_000, cached: 0, output: 0 },
            'deepseek-flash',
            Date.parse('2026-10-05T02:00:00.000Z')
        );
        assert.strictEqual(holidayUsage.isPeak, false);
        assert.strictEqual(holidayUsage.periodLabel, '空闲时段');
        assert.strictEqual(holidayUsage.totalCost, 1);

        const normalWorkdayUsage = estimateUsage(
            { input: 1_000_000, cached: 0, output: 0 },
            'deepseek-flash',
            Date.parse('2026-10-08T02:00:00.000Z')
        );
        assert.strictEqual(normalWorkdayUsage.isPeak, true);
        assert.strictEqual(normalWorkdayUsage.periodLabel, '高峰时段');
        assert.strictEqual(normalWorkdayUsage.totalCost, 2);

        assert.strictEqual(
            isPeakAt(Date.parse('2026-09-24T02:00:00.000Z')),
            true,
            'ordinary weekday before Mid-Autumn Festival should remain peak'
        );
        assert.strictEqual(
            isPeakAt(Date.parse('2026-09-25T02:00:00.000Z')),
            false,
            'Mid-Autumn Festival Friday should be off-peak'
        );
        assert.strictEqual(
            isPeakAt(Date.parse('2026-10-10T02:00:00.000Z')),
            false,
            'adjusted working Saturday should remain off-peak because it is a weekend'
        );
        assert.strictEqual(
            isPeakAt(Date.parse('2027-02-08T02:00:00.000Z')),
            false,
            '2027 Spring Festival weekday should be off-peak'
        );
        assert.strictEqual(
            isPeakAt(Date.parse('2027-02-15T02:00:00.000Z')),
            true,
            'first ordinary weekday after 2027 Spring Festival should be peak'
        );
        assert.strictEqual(
            isPeakAt(Date.parse('2025-01-28T02:00:00.000Z')),
            false,
            '2025 Spring Festival Eve weekday should be off-peak'
        );
        assert.strictEqual(
            isPeakAt(Date.parse('2025-02-05T02:00:00.000Z')),
            true,
            'first ordinary weekday after 2025 Spring Festival should be peak'
        );

        configuration.peakHours = {
            windows: ['09:00-12:00', '14:00-18:00'],
            weekdays: [1, 2, 3, 4, 5],
            holidays: ['2027-03-01'],
        };
        assert.strictEqual(
            isPeakAt(Date.parse('2027-03-01T02:00:00.000Z')),
            false,
            'custom holiday dates should be added to the built-in calendar'
        );
        assert.strictEqual(
            isPeakAt(Date.parse('2027-03-02T02:00:00.000Z')),
            true
        );
        assert.strictEqual(
            isPeakAt(Date.parse('2026-10-05T02:00:00.000Z')),
            false,
            'built-in holidays should still apply when custom holidays are configured'
        );
    } finally {
        if (originalPeakHours === undefined) {
            delete configuration.peakHours;
        } else {
            configuration.peakHours = originalPeakHours;
        }
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
