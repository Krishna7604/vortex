# ---- build ----
FROM node:22-alpine AS builder
WORKDIR /app
# node:22-alpine ships an older npm than the one that wrote package-lock.json.
RUN npm install -g npm@11
COPY package*.json ./
RUN npm ci
COPY nest-cli.json tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# ---- production ----
FROM node:22-alpine AS production
WORKDIR /app
ENV NODE_ENV=production
RUN npm install -g npm@11
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY --from=builder /app/dist ./dist
COPY drizzle ./drizzle
USER node
# Apply pending migrations (drizzle-orm migrator, no dev deps), then start.
CMD ["sh", "-c", "node dist/modules/database/migrate.js && node dist/main.js"]
