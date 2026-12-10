# syntax=docker/dockerfile:1
# DownloadPunk PWA: static build served by an unprivileged nginx that also proxies /api to the API container.

# ---- Build stage ---------------------------------------------------------------------------------------------
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# The public URL the browser uses to reach the API (with the bundled nginx: the same URL as the website).
ARG VITE_API_BASE_URL
RUN test -n "$VITE_API_BASE_URL" || (echo "Build argument VITE_API_BASE_URL is required" && exit 1)
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL}
RUN npm run build

# ---- Runtime stage -------------------------------------------------------------------------------------------
FROM nginxinc/nginx-unprivileged:1.30-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
