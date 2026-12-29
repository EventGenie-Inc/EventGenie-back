# The backend as production builds it (npm ci, prisma generate, tsc, node
# dist/server.js), for the local load test only (EG-80, load-test/README.md).
# Build context: the repo root; what may enter it: Dockerfile.dockerignore.
#
# NODE_ENV is production here on purpose: run on its own with LOAD_TEST=1 this
# image refuses to start. docker-compose.yml sets NODE_ENV=loadtest.
FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
# postinstall builds src, which isn't here yet; the engines' own script is
# what fetches the migration engine.
RUN npm ci --ignore-scripts --no-audit --no-fund && npm rebuild @prisma/engines esbuild
COPY tsconfig.json prisma.config.ts ./
COPY prisma ./prisma
COPY assets ./assets
COPY src ./src
# prisma.config.ts wants a database URL; generate never connects to it.
RUN NODE_ENV=loadtest LOAD_TEST=1 DATABASE_URL_LOAD_TEST=postgresql://none@localhost/none npx prisma generate && npm run build
COPY load-test/backend ./load-test/backend
COPY load-test/seed ./load-test/seed
ENV NODE_ENV=production
CMD ["node", "dist/server.js"]
