// src/middleware/wechatAuth.js
// 企微 Webhook 安全挂载点 (涵盖 GET echostr 解密挑战及 POST 解析拦截)

const { parseStringPromise } = require('xml2js');
const { getSignature, decryptAES } = require('./wechatCrypto');
const { logger } = require('../utils/logger');

const WECHAT_TOKEN = process.env.WECHAT_TOKEN || '';
const WECHAT_AES_KEY = process.env.WECHAT_ENCODING_AES_KEY || '';
const CORP_ID = process.env.WECHAT_CORP_ID || '';

/**
 * Express 中间件：验证与解密企微 Webhook 流量
 * 如果为 POST，负责自动提取解密后的 XML 对象并装载至 req.wechatPayload
 */
async function wechatAuth(req, res, next) {
    try {
        const { msg_signature, timestamp, nonce, echostr } = req.query;

        // -------------------------------------------------------------
        // GET 路由：企微后台 URL 接入验证挑战
        // -------------------------------------------------------------
        if (req.method === 'GET') {
            if (!WECHAT_TOKEN || !WECHAT_AES_KEY) {
                logger.warn('[WeCom] 未配置 Token 或 AES Key，直接放行 Mock GET');
                return res.send(echostr);
            }

            // 1. 签名校验
            const expectedSig = getSignature(WECHAT_TOKEN, timestamp, nonce, echostr);
            if (msg_signature !== expectedSig) {
                logger.warn({ ip: req.ip }, '[WeCom Auth] GET 签名防篡改校验失败');
                return res.status(403).send('Forbidden');
            }

            // 2. 解密明文回包
            const plainText = decryptAES(echostr, WECHAT_AES_KEY, CORP_ID);
            logger.info('[WeCom Auth] 成功处理后台配置 URL 验证');
            return res.send(plainText);
        }

        // -------------------------------------------------------------
        // POST 路由：业务消息回调
        // -------------------------------------------------------------
        if (req.method === 'POST') {
            if (!WECHAT_TOKEN || !WECHAT_AES_KEY) {
                logger.debug('[WeCom] 无密措施，直接把 req.body 作为 JSON 强传（开发模式）');
                req.wechatPayload = req.body;
                return next();
            }

            // 1. 提取收到的加密 XML
            const rawBody = req.body; // 注意：需要在 Express 全局挂载 express.text({ type: '*/*' })
            if (!rawBody || typeof rawBody !== 'string') {
                return res.status(400).send('Expected XML Text Body');
            }

            const parsedOuter = await parseStringPromise(rawBody, { explicitArray: false });
            if (!parsedOuter.xml || !parsedOuter.xml.Encrypt) {
                return res.status(400).send('Invalid WeCom XML Encrypt wrapper');
            }
            
            const encryptStr = parsedOuter.xml.Encrypt;

            // 2. 签名验证
            const expectedSig = getSignature(WECHAT_TOKEN, timestamp, nonce, encryptStr);
            if (msg_signature !== expectedSig) {
                logger.warn({ ip: req.ip }, '[WeCom Auth] POST 数据流签名防伪验证被拦截');
                return res.status(403).send('Forbidden');
            }

            // 3. 解密还原
            const decryptedXml = decryptAES(encryptStr, WECHAT_AES_KEY, CORP_ID);
            const decryptedObj = await parseStringPromise(decryptedXml, { explicitArray: false });
            
            // 将真正的 Payload 挂载在 req 上交给后续 controller
            req.wechatPayload = decryptedObj.xml;
            return next();
        }

        next();
    } catch (err) {
        logger.error({ err: err.message }, '[WeCom Auth] 解析/验证炸毁');
        res.status(500).send('Crypto Internal Error');
    }
}

module.exports = { wechatAuth };
