FROM node:22-bookworm-slim AS base
RUN npm install --global pnpm@11.29.0
WORKDIR /app

FROM base AS build
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY tsconfig*.json ./
COPY scripts/package-gateway.mjs ./scripts/package-gateway.mjs
COPY resources/ ./resources/
COPY src/ ./src/
RUN pnpm build

FROM base AS runtime
ENV NODE_ENV=production TRADING_GATEWAY_HOST=0.0.0.0 TRADING_API_DATA_DIR=/app/data
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile --ignore-scripts \
    && mkdir /app/data && chown node:node /app/data
COPY --from=build /app/out/gateway/ ./out/gateway/
USER node
EXPOSE 8092
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:8092/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "out/gateway/http/index.js"]
