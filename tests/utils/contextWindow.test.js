const { guardContextWindow, estimateChars, SAFEGUARD_CHAR_LIMIT } = require('../../src/utils/contextWindow');
const llmClient = require('../../src/llm/client');

jest.mock('../../src/llm/client', () => ({
    callLLM: jest.fn()
}));

jest.mock('../../src/utils/logger', () => ({
    logger: {
        child: jest.fn().mockReturnValue({
            warn: jest.fn(),
            info: jest.fn(),
            error: jest.fn()
        })
    }
}));

describe('Context Window Safeguard', () => {
    afterEach(() => {
        jest.clearAllMocks();
    });

    test('estimateChars should correctly compute length', () => {
        const messages = [
            { role: 'user', content: 'hello' }, // 5 + 20 = 25
            { role: 'assistant', content: 'hi' } // 2 + 20 = 22
        ];
        expect(estimateChars(messages)).toBe(47);
    });

    test('guardContextWindow should return messages unmodified if under limit', async () => {
        const messages = [
            { role: 'system', content: 'sys' },
            { role: 'user', content: 'test' }
        ];
        // Total chars < SAFEGUARD_CHAR_LIMIT
        const result = await guardContextWindow(messages, 'test-session');
        expect(result).toEqual(messages);
        expect(llmClient.callLLM).not.toHaveBeenCalled();
    });

    test('guardContextWindow should compress history if exceeding limit', async () => {
        const largeString = 'a'.repeat(SAFEGUARD_CHAR_LIMIT + 100);
        const messages = [
            { role: 'system', content: 'sys prompt' },
            ...Array.from({ length: 8 }, (_, i) => ({ role: 'user', content: `msg ${i}` })),
            { role: 'assistant', content: largeString },
            { role: 'user', content: 'last msg' }
        ];

        llmClient.callLLM.mockResolvedValue({ content: 'summarized content' });

        const result = await guardContextWindow(messages, 'test-session');

        // Should have called LLM for summary
        expect(llmClient.callLLM).toHaveBeenCalled();
        
        // Output should be smaller or at least formatted with summary
        expect(result[0].role).toBe('system');
        expect(result[0].content).toBe('sys prompt');
        expect(result[1].role).toBe('system');
        expect(result[1].content).toContain('[历史摘要（已压缩');
        expect(result[1].content).toContain('summarized content');
    });

    test('guardContextWindow should degrade to hard truncation if LLM fails', async () => {
        const largeString = 'a'.repeat(SAFEGUARD_CHAR_LIMIT + 100);
        const messages = [
            { role: 'system', content: 'sys prompt' },
            ...Array.from({ length: 8 }, (_, i) => ({ role: 'user', content: `msg ${i}` })),
            { role: 'assistant', content: largeString },
            { role: 'user', content: 'last msg' }
        ];

        llmClient.callLLM.mockRejectedValue(new Error('LLM timeout'));

        const result = await guardContextWindow(messages, 'test-session');

        expect(llmClient.callLLM).toHaveBeenCalled();
        // Since LLM failed, no summary generated, but it drops the old exceeding messages
        // Recent kept fallback limits (last 8 msgs initially, then shrinks if still too big)
        expect(result[0].role).toBe('system');
        expect(result[0].content).toBe('sys prompt');
    });
});
