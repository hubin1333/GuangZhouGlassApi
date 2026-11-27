# 广州玻璃 ERP API —— Koa + CloudBase Run 云托管镜像
FROM node:18-alpine

# 时区：Sequelize 使用 +08:00，容器内时间需保持一致
RUN apk add --no-cache tzdata \
    && cp /usr/share/zoneinfo/Asia/Shanghai /etc/localtime \
    && echo "Asia/Shanghai" > /etc/timezone

ENV TZ=Asia/Shanghai \
    NODE_ENV=production \
    PORT=80

WORKDIR /app

# 先复制依赖清单，利用镜像层缓存
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --registry=https://registry.npmmirror.com \
    && npm cache clean --force

# 再复制业务代码
COPY . .

EXPOSE 80

CMD ["node", "main.js"]
