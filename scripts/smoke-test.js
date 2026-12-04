const assert = require('assert');
const fs = require('fs');
const Module = require('module');
const os = require('os');
const path = require('path');

const vscodeMock = {
    workspace: {
        getConfiguration() {
            return {
                get(_key, fallback) {
                    return fallback;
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
            updates[0].days.flatMap(day => day.turns)
                .find(turn => turn.id.endsWith(':turn-b'))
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
        watcher.dispose();
        console.log('Smoke tests passed.');
    } finally {
        Module._load = originalLoad;
        delete process.env.CODEX_HOME;
        fs.rmSync(temp, { recursive: true, force: true });
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
