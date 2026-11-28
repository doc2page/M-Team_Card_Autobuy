FROM node:20-alpine
WORKDIR /app
# better-sqlite3 native 构建依赖（保险，prebuilt 可用时也不影响）
RUN apk add --no-cache python3 make g++
ENV NODE_ENV=production
COPY package*.json ./
# npm 依赖从官方源安装。只有 better-sqlite3 的预编译包走 npmmirror（GitHub 直连不稳）
ENV npm_config_better_sqlite3_binary_host_mirror=https://registry.npmmirror.com/-/binary/better-sqlite3
RUN npm ci
COPY . ./
ENV PORT=3000
ENV HOST=0.0.0.0
ENV TZ=Asia/Shanghai
ENV MTC_AUTOBUY_DB=/app/data/autobuy.db
EXPOSE 3000
VOLUME ["/app/data"]
CMD ["node", "src/index.js"]
