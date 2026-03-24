// src/gateway/voice.js
// 语音 ASR 处理模块：将企微语音消息转录为文字，再送入 Agent 流程
// 基于 OpenAI Whisper API（兼容 Groq Whisper 等）

const fs = require('fs');
const path = require('path');
const https = require('https');
const { logger } = require('../utils/logger');
require('dotenv').config();

const OpenAI = require('openai');

let whisperClient = null;
function getClient() {
    if (!whisperClient) {
        if (!process.env.OPENAI_API_KEY) {
            throw new Error('未配置 OPENAI_API_KEY，无法调用语音转写功能');
        }
        whisperClient = new OpenAI({
            apiKey: process.env.OPENAI_API_KEY,
            baseURL: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
        });
    }
    return whisperClient;
}

/**
 * 将音频 URL 下载到临时文件，调用 Whisper 转录为文字
 * @param {string} voiceUrl - 企微语音文件 URL（需在企微内网可访问）
 * @param {string} sessionId - 用于日志追踪
 * @returns {Promise<string>} - 转录后的文字内容
 */
async function transcribeVoice(voiceUrl, sessionId) {
    const log = logger.child({ session_id: sessionId });
    const tmpPath = path.join('/tmp', `omniops_voice_${Date.now()}.amr`);

    log.info({ voiceUrl }, '[ASR] 开始下载语音文件');

    // 1. 下载语音文件到本地临时文件
    await new Promise((resolve, reject) => {
        const file = fs.createWriteStream(tmpPath);
        https.get(voiceUrl, (res) => {
            res.pipe(file);
            file.on('finish', () => file.close(resolve));
        }).on('error', (err) => {
            fs.unlink(tmpPath, () => {});
            reject(err);
        });
    });

    log.info({ tmpPath }, '[ASR] 语音下载完成，调用 Whisper 转录');

    // 2. 调用 Whisper API 转录
    try {
        const client = getClient();
        const transcription = await client.audio.transcriptions.create({
            file: fs.createReadStream(tmpPath),
            model: 'whisper-1',
            language: 'zh', // 指定中文，提升识别准确率
            response_format: 'text',
        });

        log.info({ text: transcription }, '[ASR] 语音转录成功');
        return typeof transcription === 'string' ? transcription : transcription.text;

    } finally {
        // 3. 清理临时文件
        fs.unlink(tmpPath, (err) => {
            if (err) log.warn({ err: err.message }, '[ASR] 临时文件清理失败');
        });
    }
}

module.exports = { transcribeVoice };
