const express = require('express');
const request = require('supertest');
const webhookRouter = require('../src/gateway/webhook');

// Mock dependencies
jest.mock('../src/db/sessionStore', () => ({
    getSession: jest.fn(),
    getOrCreateSession: jest.fn(),
    updateSession: jest.fn(),
    saveMessage: jest.fn(),
    getMessages: jest.fn()
}));
jest.mock('../src/queue/producer', () => ({
    enqueueSession: jest.fn()
}));
jest.mock('../src/mcp/client', () => ({
    executeMCPTool: jest.fn()
}));
jest.mock('../src/utils/logger', () => ({
    logger: {
        info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
        child: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() })
    }
}));
jest.mock('../src/middleware/wechatAuth', () => ({
    wechatAuth: (req, res, next) => next()
}));
jest.mock('../src/config/agentProfiles', () => ({
    getAgentProfile: jest.fn(() => ({ name: 'Default', allowedTools: [], systemPrompt: 'Sys' }))
}));
jest.mock('../src/utils/sessionPairing', () => ({
    getActiveSession: jest.fn().mockResolvedValue(null),
    bindSession: jest.fn(),
    unbindSession: jest.fn()
}));
// Using short debounce for tests
jest.mock('../src/utils/inboundDebounce', () => ({
    DEBOUNCE_MS: 10,
    bufferInboundMessage: jest.fn().mockResolvedValue({ shouldProcess: true, bufferedText: 'Hello' }),
    flushBuffer: jest.fn().mockResolvedValue('')
}));

const db = require('../src/db/sessionStore');
const { enqueueSession } = require('../src/queue/producer');
const { executeMCPTool } = require('../src/mcp/client');

describe('Webhook API', () => {
    let app;

    beforeEach(() => {
        app = express();
        app.use(express.json());
        // Middleware to inject wechatPayload for test
        app.use((req, res, next) => {
            if (req.body._mockWechatPayload) {
                req.wechatPayload = req.body._mockWechatPayload;
            }
            next();
        });
        
        app.use('/api', webhookRouter);

        jest.clearAllMocks();
        
        db.getSession.mockResolvedValue({
            session_id: 'mock-session-1',
            status: 'PENDING_APPROVAL',
            pending_tool_call: { id: 'call_1', name: 'restart_pod', arguments: '{"pod":"a"}' },
            blackboard_context: { channel_id: 'test' }
        });
        
        db.getOrCreateSession.mockResolvedValue({
            session_id: 'mock-session-1',
            status: 'RUNNING',
            blackboard_context: {}
        });
    });

    it('should handle XML template_card_event and call executeMCPTool on APPROVE', async () => {
        const res = await request(app)
            .post('/api/wechat_message')
            .send({
                _mockWechatPayload: {
                    FromUserName: 'user123',
                    MsgType: 'event',
                    Event: 'template_card_event',
                    TaskId: 'mock-session-1',
                    EventKey: 'APPROVE'
                }
            });

        expect(res.status).toBe(200);
        expect(res.text).toBe('success');
        
        expect(executeMCPTool).toHaveBeenCalledWith('restart_pod', '{"pod":"a"}');
        expect(db.updateSession).toHaveBeenCalled();
        expect(enqueueSession).toHaveBeenCalledWith('mock-session-1', 'test');
    });

    it('should return error for text message without user_id', async () => {
        const res = await request(app)
            .post('/api/wechat_message')
            .send({});

        expect(res.status).toBe(400); 
    });

    it('should process text message and queue session', async () => {
        const res = await request(app)
            .post('/api/wechat_message')
            .send({
                _mockWechatPayload: {
                    FromUserName: 'user123',
                    MsgType: 'text',
                    Content: 'Hello from WeChat'
                }
            });

        expect(res.status).toBe(200);
        expect(res.text).toBe('success');
        
        // Wait slightly for the async debounce to finish
        await new Promise(r => setTimeout(r, 20));
        
        expect(db.saveMessage).toHaveBeenCalled();
        expect(enqueueSession).toHaveBeenCalled();
    });
});
