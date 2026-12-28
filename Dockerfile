# syntax=docker/dockerfile:1

FROM node:24-slim AS base
WORKDIR /app

FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM base AS dev
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY --chown=node:node . .
RUN mkdir -p /app/games && chown node:node /app/games
USER node
EXPOSE 5000
CMD ["node", "--watch", "-r", "dotenv/config", "server.js"]

FROM base AS prod
ENV NODE_ENV=production
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json server.js ./
COPY --chown=node:node daos ./daos
COPY --chown=node:node domains ./domains
COPY --chown=node:node events ./events
COPY --chown=node:node modules ./modules
COPY --chown=node:node public ./public
COPY --chown=node:node routes ./routes
COPY --chown=node:node scripts ./scripts
COPY --chown=node:node views ./views
RUN mkdir -p /app/games && chown node:node /app/games
USER node
EXPOSE 5000
CMD ["node", "-r", "dotenv/config", "server.js"]
