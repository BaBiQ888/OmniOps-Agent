# 选用最新的 LTS Node 镜像
FROM node:20-alpine AS builder

# 设置应用目录
WORKDIR /usr/src/app

# 首先复制依赖文件（利用 docker layer 缓存）
COPY package*.json ./

# 仅安装生产环境依赖
RUN npm ci --only=production

# 复制真正的源码
COPY src/ ./src/
COPY .env.example ./

# 运行阶段
FROM node:20-alpine

WORKDIR /usr/src/app

# 仅复制构建成果，缩小镜像体积
COPY --from=builder /usr/src/app/node_modules ./node_modules
COPY --from=builder /usr/src/app/src ./src
COPY --from=builder /usr/src/app/.env.example ./

# 配置环境变量
ENV NODE_ENV=production
ENV PORT=3000

# 对外暴露 Webhook 端口
EXPOSE 3000

# 以非 root 用户运行
USER node

# 运行真实入口程序
CMD ["node", "src/index.js"]
