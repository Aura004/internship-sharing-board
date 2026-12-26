# Stage 1: Build Frontend (React + Vite)
FROM node:20-bookworm-slim AS frontend-builder
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# Stage 2: Backend Runtime + PostgreSQL 18 client for backup restore
FROM node:20-bookworm-slim
WORKDIR /app

# Install postgresql-client-18 to match internship_board_1.backup (PG 18.7)
RUN apt-get update && apt-get install -y --no-install-recommends \
      curl \
      ca-certificates \
      gnupg \
    && install -d /usr/share/postgresql-common/pgdg \
    && curl -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc --fail https://www.postgresql.org/media/keys/ACCC4CF8.asc \
    && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends postgresql-client-18 \
    && rm -rf /var/lib/apt/lists/*

# Backend dependencies
COPY backend/package*.json ./backend/
WORKDIR /app/backend
RUN npm ci --omit=dev

# Backend source
COPY backend/ ./

# Frontend build output
COPY --from=frontend-builder /app/frontend/dist /app/frontend/dist

# Database backup and idempotent migrations
COPY database/internship_board_1.backup /app/database/internship_board_1.backup
COPY database/migrations /app/database/migrations

WORKDIR /app
ENV NODE_ENV=production
EXPOSE 5000

CMD ["node", "backend/start.js"]
