FROM node:22-slim AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3001
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=builder /app/dist ./dist
COPY server ./server
COPY public ./public
COPY .env.example ./.env.example
RUN mkdir -p /app/data
EXPOSE 3001
CMD ["node", "--experimental-strip-types", "server/index.ts"]
