let memoryStrings = {};

jest.mock('ioredis', () => {
    return class RedisMock {
        async setex(key, ttl, val) { memoryStrings[key] = val; return 'OK'; }
        async get(key) { return memoryStrings[key] || null; }
        async del(key) { delete memoryStrings[key]; return 1; }
        async quit() { return 'OK'; }
        async flushall() { memoryStrings = {}; return 'OK'; }
        async ttl() { return 3600; }
    };
});

const { getActiveSession, bindSession, unbindSession } = require('../../src/utils/sessionPairing');

jest.mock('../../src/utils/logger', () => ({
    logger: {
        warn: jest.fn(),
        debug: jest.fn(),
        info: jest.fn(),
        error: jest.fn()
    }
}));

describe('Session Pairing', () => {
    beforeEach(() => {
        memoryStrings = {};
        jest.clearAllMocks();
    });

    test('getActiveSession returns null when none exists', async () => {
        const session = await getActiveSession('user100');
        expect(session).toBeNull();
    });

    test('bindSession sets the value correctly', async () => {
        await bindSession('user100', 'session-123-abc');
        const session = await getActiveSession('user100');
        expect(session).toBe('session-123-abc');
    });

    test('unbindSession removes the stored pairing', async () => {
        await bindSession('user100', 'session-123-abc');
        await unbindSession('user100');
        const session = await getActiveSession('user100');
        expect(session).toBeNull();
    });
});
