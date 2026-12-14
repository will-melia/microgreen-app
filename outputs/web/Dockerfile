FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ARG BASE_PATH=/
RUN npm run build && npm prune --omit=dev

FROM node:24-slim
ENV NODE_ENV=production TZ=Europe/London
WORKDIR /app
COPY --from=build /app ./
USER node
EXPOSE 3001
# updates the database, loads the shared crop list, then serves the pages and the API (see DEPLOY.md)
CMD ["sh", "-c", "node server/db/migrate.js && node server/db/seed-crops.js && exec node server/index.js"]
