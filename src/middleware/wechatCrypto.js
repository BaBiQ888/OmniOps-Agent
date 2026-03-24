// src/middleware/wechatCrypto.js
// 企业微信官方 AES 加解密标准算法实现

const crypto = require('crypto');
const { logger } = require('../utils/logger');

function getAESKey(encodingAESKey) {
    if (!encodingAESKey || encodingAESKey.length !== 43) {
        throw new Error('WECHAT_ENCODING_AES_KEY 必须为 43 位合法字符串');
    }
    return Buffer.from(encodingAESKey + '=', 'base64');
}

function PKCS7Decode(buffer) {
    let pad = buffer[buffer.length - 1];
    if (pad < 1 || pad > 32) pad = 0;
    return buffer.slice(0, buffer.length - pad);
}

/**
 * 验证或生成 SHA1 签名
 * 企微要求 token, timestamp, nonce, 密文 (echostr 或 xml中的Encrypt) 四者排序后 SHA1
 */
function getSignature(token, timestamp, nonce, encrypt) {
    const arr = [token, timestamp, nonce, encrypt].sort();
    return crypto.createHash('sha1').update(arr.join('')).digest('hex');
}

/**
 * 解密企微 AES 加密报文
 */
function decryptAES(encryptedBase64, encodingAESKey, targetCorpId) {
    try {
        const key = getAESKey(encodingAESKey);
        const iv = key.slice(0, 16);
        const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
        decipher.setAutoPadding(false);
        
        // Base64 还原并 AES 解密
        let decrypted = Buffer.concat([
            decipher.update(encryptedBase64, 'base64'),
            decipher.final()
        ]);

        // PKCS#7 去填充
        decrypted = PKCS7Decode(decrypted);

        // 丢弃前 16 字节随机字符串
        const content = decrypted.slice(16);
        
        // 接下来的 4 字节为 xml 长度 (网络字节序)
        const xmlLen = content.readUInt32BE(0);
        
        // 提取真正的 XML 报文明文
        const xmlContent = content.slice(4, 4 + xmlLen).toString('utf-8');
        
        // 尾部是 corpId
        const receiveCorpId = content.slice(4 + xmlLen).toString('utf-8');

        // 安全校验
        if (targetCorpId && targetCorpId.trim() !== '' && receiveCorpId !== targetCorpId) {
            logger.warn({ receiveCorpId, targetCorpId }, '[WechatCrypto] CorpId mismatched during decryption');
            throw new Error('CorpId validation failed');
        }

        return xmlContent;

    } catch (err) {
        logger.error({ err: err.message }, '[WechatCrypto] AES 解密失败');
        throw err;
    }
}

module.exports = { getSignature, decryptAES };
