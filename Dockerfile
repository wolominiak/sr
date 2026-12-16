FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production DB_PATH=/app/data/portal.db
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
RUN node -e "new (require('better-sqlite3'))(':memory:').exec('create virtual table t using fts5(a)')"
COPY src ./src
COPY public ./public
RUN mkdir data && chown node:node data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "src/server.js"]
