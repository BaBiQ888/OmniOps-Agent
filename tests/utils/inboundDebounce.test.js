let memoryStrings = {};
let memoryLists = {};

jest.mock('ioredis', () => {
    return class RedisMock {
        async rpush(key, val) {
            if (!memoryLists[key]) memoryLists[key] = [];
            memoryLists[key].push(val);
            return memoryLists[key].length;
        }
        async expire() { return 1; }
        async setex(key, ttl, val) { memoryStrings[key] = val; return 'OK'; }
        async get(key) { return memoryStrings[key] || null; }
        async lpop(key) { return memoryLists[key] ? memoryLists[key].shift() : null; }
        async lrange(key, s, e) {
            if (!memoryLists[key]) return [];
            return e === -1 ? memoryLists[key].slice(s) : memoryLists[key].slice(s, e + 1);
        }
        async del(key) { delete memoryStrings[key]; delete memoryLists[key]; return 1; }
        async llen(key) { return memoryLists[key] ? memoryLists[key].length : 0; }
        async quit() { return 'OK'; }
        async flushall() { memoryStrings = {}; memoryLists = {}; return 'OK'; }
        async ttl() { return 300; }
    };
});

// Have to require mock first before the actual module is required
const { bufferInboundMessage, flushBuffer, DEBOUNCE_MS } = require('../../src/utils/inboundDebounce');

jest.mock('../../src/utils/logger', () => ({
    logger: {
        warn: jest.fn(),
        debug: jest.fn(),
        info: jest.fn(),
        error: jest.fn()
    }
}));

describe('Inbound Debounce Buffer', () => {
    beforeEach(() => {
        memoryStrings = {};
        memoryLists = {};
        jest.clearAllMocks();
    });

    test('First message should process and buffer', async () => {
        const result = await bufferInboundMessage('user1', 'hello');
        expect(result.shouldProcess).toBe(true);
        expect(result.bufferedText).toBe('hello');

        const inBuffer = memoryLists['debounce:buffer:user1'];
        expect(inBuffer).toEqual(['hello']);
    });

    test('Second message within window should only buffer (not process)', async () => {
        await bufferInboundMessage('user1', 'hello');
        const result2 = await bufferInboundMessage('user1', 'world');

        expect(result2.shouldProcess).toBe(false);
        expect(result2.bufferedText).toBe('');

        const inBuffer = memoryLists['debounce:buffer:user1'];
        expect(inBuffer).toEqual(['hello', 'world']);
    });

    test('flushBuffer should retrieve and clear the buffer', async () => {
        await bufferInboundMessage('user1', 'hello');
        await bufferInboundMessage('user1', 'world');

        const flushed = await flushBuffer('user1');
        expect(flushed).toBe('hello\nworld');

        const afterFlush = memoryLists['debounce:buffer:user1'] ? memoryLists['debounce:buffer:user1'].length : 0;
        expect(afterFlush).toBe(0);
    });

    test('Queue cap drop old messages logic', async () => {
        for (let i = 0; i < 12; i++) {
            await bufferInboundMessage('user2', `msg${i}`);
        }
        const inBuffer = memoryLists['debounce:buffer:user2'];
        expect(inBuffer.length).toBe(10);
        expect(inBuffer[0]).toBe('msg2');
        expect(inBuffer[9]).toBe('msg11');
    });
});
